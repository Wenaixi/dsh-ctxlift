import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { Context } from '@deepseek-ai/cordis';
import { InstructionsGuardService } from '../lib/remote.js';
import { discoverInstructionFiles, engineInjectedGlobalFilenames } from '../lib/engine/files.js';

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

test('S1-2 份数文案限定 DSH 主目录：~/.agents 共享根不参与 injectedFilenames 计数', (t) => {
  const home = makeHome(['AGENTS.md', 'CLAUDE.md']);
  const agentsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-sync-agents-'));
  fs.writeFileSync(path.join(agentsHome, 'AGENTS.md'), '# 共享根独有内容\n', 'utf-8');
  const project = makeProject();
  t.after(() => {
    for (const dir of [home, agentsHome, project]) fs.rmSync(dir, { recursive: true, force: true });
  });

  // 引擎实际读取三个全局根文件：~/.dsh 下两份可编辑 + ~/.agents 一份共享。
  const globals = discoverInstructionFiles(project, 'both', home, agentsHome)
    .filter((f) => f.category === 'global');
  assert.equal(globals.length, 3, '前提：共享根 AGENTS.md 确实被引擎读取');

  // 编辑器/RPC 的清单只覆盖 ~/.dsh 下可编辑的两份（remote.ts 用它逐页签判定），
  // 语义保持不变；因此界面文案必须限定作用域，不能把 {n} 说成全部全局来源的总数。
  assert.deepEqual(engineInjectedGlobalFilenames('both', home), ['AGENTS.md', 'CLAUDE.md']);

  for (const file of ['locale/zh.json', 'locale/en.json']) {
    const dict = JSON.parse(fs.readFileSync(new URL('../' + file, import.meta.url), 'utf-8'));
    assert.match(dict['editor.engineInjecting'], /DSH/, file + ' 的份数文案必须声明只统计 DSH 主目录');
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

test('S1-3 保存回调同步读取 store 快照（不得用过期闭包或 ref），保存期间 textarea 禁用', () => {
  const clientPath = new URL('../lib/client.js', import.meta.url);
  const text = fs.readFileSync(clientPath, 'utf-8');

  // 旧机制（ref + useEffect）必须移除：then 回调早于 passive effect 执行，
  // infoRef 读到的仍是旧 info，空文件首次写入或清空后保存时提示会与真实状态相反。
  // useRef 本身不禁止：lastAppliedPair 只记录「已应用到 base/draft 的快照指纹」，
  // 不参与保存回调的状态判定；下面单独断言回调里不得出现 .current。
  assert.ok(!text.includes('infoRef'), '不得再用 infoRef 持有最新 info');
  assert.ok(
    text.includes('readGlobal: function () { return globalStore.getSnapshot(); }'),
    '注入面必须暴露 readGlobal，同步读 store 快照'
  );

  // 保存回调这一段：从 saveGlobal 调用到 catch 之间
  const start = text.indexOf('props.saveGlobal(info.activeFilename, draft, baseHash).then(function (outcome) {');
  assert.ok(start !== -1, '保存回调必须存在');
  const end = text.indexOf('}).catch(', start);
  assert.ok(end !== -1, '保存回调必须有 catch');
  const callback = text.slice(start, end);
  assert.ok(callback.includes('latestInfo()'), '保存完成提示必须读取同步快照');
  assert.ok(!callback.includes('activeForEngine === false'), '不得再读闭包里的过期 activeForEngine');
  assert.ok(!callback.includes('.current'), '保存回调不得借 ref 读取 info（then 早于 effect，会读到旧值）');

  // 写盘成功、刷新失败是两个结论，不能合并成「保存失败」
  assert.ok(callback.includes('outcome.refreshed !== true'), '必须区分写盘与刷新结果');
  assert.ok(callback.includes('editor.savedRefreshFailed'), '刷新失败必须用独立文案');
  // C-F01：刷新失败改走统一异步出口 reloadEditor()，该出口内部必须真正调用
  // props.reloadGlobal() 重新拉取，而不是 fire-and-forget 后丢弃结果。
  assert.ok(callback.includes('reloadEditor()'), '刷新失败后必须经统一 reloadEditor() 主动重新拉取');
  const reloadStart = text.indexOf('var reloadEditor = function () {');
  assert.ok(reloadStart !== -1, '必须存在统一异步刷新出口 reloadEditor');
  const reloadEnd = text.indexOf('var saveFile = function () {', reloadStart);
  assert.ok(reloadEnd > reloadStart, 'reloadEditor 必须定义在 saveFile 之前');
  assert.ok(
    text.slice(reloadStart, reloadEnd).includes('props.reloadGlobal()'),
    'reloadEditor 内部必须真正调用 props.reloadGlobal() 执行刷新'
  );

  // textarea 在 busy 期间必须禁用，防止在途草稿被服务端内容覆盖
  const taStart = text.indexOf('e("textarea", {');
  assert.ok(taStart !== -1, 'textarea 必须存在');
  // 不能拿第一个 '})' 当结束标记：placeholder 的 t(..., { file: ... }) 里就含 '})'。
  // 用缩进后的调用收尾 `}),` 作为边界。
  const taEnd = text.indexOf('\n          }),', taStart);
  assert.ok(taEnd !== -1, 'textarea 调用必须有收尾');
  const textarea = text.slice(taStart, taEnd);
  assert.ok(/disabled:\s*busy/.test(textarea), 'busy 期间 textarea 必须 disabled');
});
