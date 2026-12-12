import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { Context } from '@deepseek-ai/cordis';
import { InstructionsGuardService } from '../lib/remote.js';
import { discoverInstructionFiles } from '../lib/engine/files.js';

/**
 * S1-1：编辑器按页签反推偏好（remote.ts switchGlobalFilename），引擎按配置走
 * discoverInstructionFiles。两条路径互不知情，于是「点 CLAUDE 页签、写 CLAUDE.md、
 * 界面提示已保存、引擎却只注入 AGENTS.md」可以完全静默地发生。
 *
 * 修复口径：RPC 返回值必须自带
 *   - activeForEngine：当前页签的那份文件，引擎这一步到底加载不加载；
 *   - injectedFilenames：引擎此刻在 ~/.dsh 下实际加载了哪几份全局文件。
 * 判据不是「字段存在」，而是「RPC 的说法与引擎真实的发现结果逐条一致」。
 */

function makeHome(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-sync-'));
  for (const name of files) {
    fs.writeFileSync(path.join(dir, name), '# ' + name + ' 内容\n', 'utf-8');
  }
  return dir;
}

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-sync-proj-'));
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  return dir;
}

function service(home, preference) {
  return new InstructionsGuardService(new Context(), {
    customDshHome: home,
    getPreference: () => preference
  });
}

/** 引擎真实加载了哪几份全局文件（唯一事实来源：discoverInstructionFiles） */
function engineGlobals(home, project, preference) {
  const emptyAgentsHome = makeHome([]);
  const files = discoverInstructionFiles(project, preference, home, emptyAgentsHome);
  fs.rmSync(emptyAgentsHome, { recursive: true, force: true });
  return files
    .filter((f) => f.category === 'global')
    .map((f) => path.basename(f.path));
}

test('S1-1 偏好 agents 时点 CLAUDE 页签：activeForEngine 必须为 false', async () => {
  const home = makeHome(['AGENTS.md', 'CLAUDE.md']);
  const project = makeProject();
  try {
    const svc = service(home, 'agents');
    const res = await svc.switchGlobalFilename({ target: 'CLAUDE.md' });

    assert.equal(res.ok, true);
    assert.equal(res.activeFilename, 'CLAUDE.md', '页签本身仍然切到 CLAUDE.md（可读可写，不能削功能）');
    assert.equal(res.activeForEngine, false, '偏好 agents 时引擎只注入 AGENTS.md，CLAUDE.md 未加载');
    assert.deepEqual(res.injectedFilenames, ['AGENTS.md']);
    assert.deepEqual(res.injectedFilenames, engineGlobals(home, project, 'agents'), 'RPC 与引擎必须同口径');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('S1-1 偏好 claude 时点 CLAUDE 页签：activeForEngine 必须为 true', async () => {
  const home = makeHome(['AGENTS.md', 'CLAUDE.md']);
  const project = makeProject();
  try {
    const svc = service(home, 'claude');
    const res = await svc.switchGlobalFilename({ target: 'CLAUDE.md' });
    assert.equal(res.activeForEngine, true);
    assert.deepEqual(res.injectedFilenames, ['CLAUDE.md']);
    assert.deepEqual(res.injectedFilenames, engineGlobals(home, project, 'claude'));

    const other = await svc.switchGlobalFilename({ target: 'AGENTS.md' });
    assert.equal(other.activeForEngine, false, '偏好 claude 时 AGENTS.md 页签未生效');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('S1-2 偏好 both：引擎注入两份，编辑器必须能被告知「注入 2 份」', async () => {
  const home = makeHome(['AGENTS.md', 'CLAUDE.md']);
  const project = makeProject();
  try {
    const svc = service(home, 'both');
    const info = await svc.getGlobalInfo();
    assert.deepEqual(info.injectedFilenames, ['AGENTS.md', 'CLAUDE.md']);
    assert.deepEqual(info.injectedFilenames, engineGlobals(home, project, 'both'));

    const res = await svc.switchGlobalFilename({ target: 'CLAUDE.md' });
    assert.equal(res.activeForEngine, true, 'both 模式下两份都真实生效，不许把 CLAUDE 页签说成无效');
    assert.equal(res.injectedFilenames.length, 2);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('S1-1 偏好 auto 且两份都在：引擎选 AGENTS.md，CLAUDE 页签未生效', async () => {
  const home = makeHome(['AGENTS.md', 'CLAUDE.md']);
  const project = makeProject();
  try {
    const svc = service(home, 'auto');
    const res = await svc.switchGlobalFilename({ target: 'CLAUDE.md' });
    assert.equal(res.activeForEngine, false);
    assert.deepEqual(res.injectedFilenames, engineGlobals(home, project, 'auto'));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('S1-1 目标文件不存在时不谎报生效（存在性参与判定）', async () => {
  const home = makeHome(['AGENTS.md']);
  const project = makeProject();
  try {
    const svc = service(home, 'both');
    const res = await svc.switchGlobalFilename({ target: 'CLAUDE.md' });
    assert.equal(res.exists, false);
    assert.equal(res.activeForEngine, false, '文件不存在时引擎无从加载，不能算生效');
    assert.deepEqual(res.injectedFilenames, ['AGENTS.md']);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('S1-1 客户端产物必须消费 activeForEngine / injectedFilenames（产物与源码同步）', () => {
  const clientPath = new URL('../lib/client.js', import.meta.url);
  const text = fs.readFileSync(clientPath, 'utf-8');
  assert.ok(text.includes('activeForEngine'), 'lib/client.js 必须使用 activeForEngine 渲染未生效标识');
  assert.ok(text.includes('injectedFilenames'), 'lib/client.js 必须使用 injectedFilenames 显示引擎实际注入份数');
  for (const key of ['editor.notInjected', 'editor.engineInjecting']) {
    assert.ok(text.includes(key), 'lib/client.js 必须携带文案 ' + key);
  }
});
