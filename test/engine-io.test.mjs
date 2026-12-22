import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { InstructionCoordinator } from '../lib/engine/coordinator.js';
import { saveGlobalInstructionFile } from '../lib/engine/files.js';
import { DEFAULT_CONFIG } from '../lib/config.js';

/**
 * S2-1：每个 step 全量重读指令文件。
 *
 * 注意：每 step 校验「文件是否变了」是设计需要——指令文件会被编辑器、其它 agent
 * 或用户自己改动，跳过校验就是 S1 级静默失效。可以省的只是「没变时不必整读全文」：
 * 先 stat 拿 (mtimeMs, size)，两项都没推进才复用上次读到的内容。
 *
 * 因此本测试锁两件事：
 *   1) 文件没变 → 不再整读（计数为 0）；
 *   2) 文件变了（含等长内容改写 + mtime 推进）→ 必须重读且反映新内容。
 */

function makeHome(prefix, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-io-' + prefix + '-'));
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), text, 'utf-8');
  return dir;
}

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-io-proj-'));
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  return dir;
}

/**
 * 包装 readSync 只为计数；不改写行为。
 *
 * 必须包 readSync 而不是 readFileSync：指令文件的读取链是
 * openSync → fstatSync → readSync（files.ts 的 readInstructionFile），
 * 全链没有 readFileSync。包错函数时计数器恒为 0，stat 门被删也不会变红。
 */
function countReads() {
  const original = fs.readSync;
  const state = { count: 0 };
  fs.readSync = function patched(...args) {
    const n = original.apply(fs, args);
    if (n > 0) state.count += 1;
    return n;
  };
  state.restore = () => { fs.readSync = original; };
  return state;
}

/** 等长改写 + 确保 mtime 推进（文件系统时间粒度可能只有 1ms~2s）。 */
function rewriteSameLength(file, text) {
  fs.writeFileSync(file, text, 'utf-8');
  const future = new Date(fs.statSync(file).mtimeMs + 2000);
  fs.utimesSync(file, future, future);
}

test('S2-1 内容未变时不整读，变化时（含等长改写）必须重读', () => {
  const home = makeHome('statgate', '# 版本一\n');
  const project = makeProject();
  const globalPath = path.join(home, 'AGENTS.md');
  try {
    const coordinator = new InstructionCoordinator({ ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } }, home);

    const first = coordinator.getRenderedInstructions(project);
    assert.ok(first.fullPromptText.includes('版本一'), '首次读取必须拿到真实内容');

    const counter = countReads();
    try {
      // 第二次：文件一个字都没动 → 不该整读全文
      const second = coordinator.getRenderedInstructions(project);
      assert.ok(second.fullPromptText.includes('版本一'));
      assert.equal(counter.count, 0, '文件未变时不应重复整读（stat 门应命中）');

      // 等长改写 + mtime 推进 → 必须重读并反映新内容
      rewriteSameLength(globalPath, '# 版本二\n');
      const beforeRewrite = counter.count;
      const third = coordinator.getRenderedInstructions(project);
      assert.ok(third.fullPromptText.includes('版本二'), '外部等长改写必须被感知');
      assert.ok(counter.count > beforeRewrite, '等长改写后必须重新整读（计数必须推进）');
    } finally {
      counter.restore();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('S2-2 workingDirectory 以 get 优先，ensure 只在 get 为空时兜底', async () => {
  const home = makeHome('getfirst', '# 全局\n');
  const project = makeProject();
  try {
    const coordinator = new InstructionCoordinator({ ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } }, home);
    const calls = { get: 0, ensure: 0 };
    const agent = { session: { id: 's1' }, cwd: '/legacy/cwd/should/not/win' };
    const workingDirectory = {
      get(session) {
        calls.get += 1;
        assert.equal(session, agent.session, 'get 必须收到 agent.session');
        return project; // 已就绪：直接命中，不该再 ensure
      },
      async ensure() {
        calls.ensure += 1;
        return project;
      }
    };

    await coordinator.handlePreStep(
      { agent, messages: [{ role: 'user', content: 'hi' }], step: 1 },
      async () => ({ messages: [{ role: 'user', content: [{ type: 'text', text: '官方原文' }], source: { kind: 'agent-instructions' } }] }),
      workingDirectory
    );

    assert.equal(calls.get, 1, '必须先问 get');
    assert.equal(calls.ensure, 0, 'get 已给出目录时不应再 ensure（官方宿主自己每 step 也会 ensure）');

    // get 为空才 ensure 兜底（目录尚未建立的状态）
    const fallbackCalls = { get: 0, ensure: 0 };
    await coordinator.handlePreStep(
      { agent, messages: [{ role: 'user', content: 'hi' }], step: 2 },
      async () => ({ messages: [{ role: 'user', content: [{ type: 'text', text: '官方原文' }], source: { kind: 'agent-instructions' } }] }),
      {
        get() { fallbackCalls.get += 1; return ''; },
        async ensure() { fallbackCalls.ensure += 1; return project; }
      }
    );
    assert.equal(fallbackCalls.ensure, 1, 'get 为空时必须用 ensure 兜底');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('S3-5b 回读校验逐字节比较：等长中段损坏也必须报错，目标文件不被覆盖', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-readback-mid-'));
  const original = fs.writeFileSync;
  const targetPath = path.join(home, 'AGENTS.md');
  const originalContent = '# 用户原有内容，任何失败都不能覆盖它\n';
  fs.writeFileSync(targetPath, originalContent, 'utf-8');

  // 全 ASCII 长内容：字符数等于字节数，中段损坏点稳稳落在首尾 64 字符之外。
  const payload = '# header\n' + 'x'.repeat(300) + '\n';
  try {
    fs.writeFileSync = function patched(file, data, ...rest) {
      if (typeof data === 'string' && data.length > 200) {
        const middle = Math.floor(data.length / 2);
        // 等长改写：总长度、前 64 与后 64 字符全部保持不变。
        data = data.slice(0, middle) + (data[middle] === 'X' ? 'Y' : 'X') + data.slice(middle + 1);
      }
      return original.call(fs, file, data, ...rest);
    };
    await assert.rejects(
      saveGlobalInstructionFile('AGENTS.md', payload, home),
      /verify|mismatch|不一致|回读/i,
      '等长中段损坏必须被逐字节回读校验抓住'
    );
    assert.equal(
      fs.readFileSync(targetPath, 'utf-8'),
      originalContent,
      '校验失败绝不能覆盖目标文件'
    );
  } finally {
    fs.writeFileSync = original;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('S3-5 落盘后必须回读校验：写歪了要报错，不能静默成功', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-readback-'));
  const original = fs.writeFileSync;
  const targetPath = path.join(home, 'AGENTS.md');
  const originalContent = '# 用户原有内容，绝不能被半截写入覆盖\n';
  // 先写目标原内容（此时尚未打补丁），模拟用户已有一份全局指令
  fs.writeFileSync(targetPath, originalContent, 'utf-8');
  try {
    // 模拟「写下去的内容不完整」：只截断临时文件写入，锁 token 写入必须保持完整，
    // 否则会被锁内 token 回读复核正确拦截（那是另一条保护，不是回读校验的测试目标）。
    fs.writeFileSync = function patched(file, data, ...rest) {
      const text =
        typeof file === 'string' && file.includes('.tmp-') && typeof data === 'string'
          ? data.slice(0, Math.max(1, data.length - 3))
          : data;
      return original.call(fs, file, text, ...rest);
    };
    await assert.rejects(
      saveGlobalInstructionFile('AGENTS.md', '完整内容必须逐字节落盘\n', home),
      /verify|mismatch|不一致|回读/i,
      '写入内容与回读不一致时必须抛错'
    );
    // 回读校验发生在 rename 之前：失败时目标文件必须保持原内容，
    // 而不是被半截内容覆盖（原实现先 rename 后校验，这里会读到截断文本）。
    assert.equal(
      fs.readFileSync(targetPath, 'utf-8'),
      originalContent,
      '校验失败绝不能覆盖目标文件'
    );
  } finally {
    fs.writeFileSync = original;
    fs.rmSync(home, { recursive: true, force: true });
  }

  // 正常路径仍然成功，且返回的内容长度等于入参
  const okHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-readback-ok-'));
  try {
    const text = '# 正常写入\n第二行\n';
    const res = await saveGlobalInstructionFile('AGENTS.md', text, okHome);
    assert.equal(res.ok, true);
    assert.equal(res.sizeBytes, Buffer.byteLength(text, 'utf-8'));
    assert.equal(fs.readFileSync(path.join(okHome, 'AGENTS.md'), 'utf-8'), text);
  } finally {
    fs.rmSync(okHome, { recursive: true, force: true });
  }
});
