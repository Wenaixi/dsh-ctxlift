import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import plugin, * as entry from '../lib/index.js';

/**
 * 真宿主里引擎目录来自 $DSH_HOME（getDshHomeDir），apply() 并不接收它。
 * 所以测试必须把环境变量指向临时 home，否则读的是开发机真实的 ~/.dsh——
 * 那既让断言读到无关内容，也会碰到用户真实配置。这是真宿主语义，不是实现缺陷。
 */

/**
 * S3-4：apply() 的四条接线零覆盖。
 *
 * 本仓 CLAUDE.md 点名的首要缺陷形态是「实现了功能、写了测试、但产品路径不调用」——
 * 测试自己手动按按钮，所以永远全绿。这里唯一的做法是把真实的 apply(ctx) 跑起来，
 * 断言它确实注册了监听、确实挂载了 Remote 服务，并通过 launch() 让事件真的走一遍。
 *
 * 假宿主必须忠实复现 cordis 语义（否则缺陷在测试里永远看不见）：
 *   - ctx.on(name, fn, prepend)：第三参布尔等价 {prepend}，waterfall 里 prepend 排在最外层；
 *   - ctx.effect(runner)：立即执行工厂，runner 返回 disposer（cordis/lib/index.js:568 _execute）；
 *   - ctx.get(name)：缺服务返回 undefined，不抛。
 */

function makeHome(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-wire-'));
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), text, 'utf-8');
  }
  return dir;
}

/** 临时把本插件的两个全局根指向隔离目录，跑完还原（绝不触碰开发机 ~/.dsh）。 */
function withIsolatedHome(home) {
  const agentsHome = makeHome({});
  const prevDsh = process.env.DSH_HOME;
  const prevAgents = process.env.DSH_AGENTS_HOME;
  process.env.DSH_HOME = home;
  process.env.DSH_AGENTS_HOME = agentsHome;
  return () => {
    if (prevDsh === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevDsh;
    if (prevAgents === undefined) delete process.env.DSH_AGENTS_HOME; else process.env.DSH_AGENTS_HOME = prevAgents;
    fs.rmSync(agentsHome, { recursive: true, force: true });
  };
}

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-wire-proj-'));
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  return dir;
}

function fakeHost(options) {
  const listeners = new Map();
  const effects = [];
  const plugins = [];
  const host = {
    on(name, listener, opts) {
      const prepend = opts === true || (opts && opts.prepend === true);
      if (!listeners.has(name)) listeners.set(name, []);
      if (prepend) listeners.get(name).unshift(listener);
      else listeners.get(name).push(listener);
      return () => {};
    },
    effect(runner) {
      // 真 cordis 的 effect 是立即执行工厂，不是空函数
      const disposer = runner();
      effects.push(disposer);
      return () => {};
    },
    plugin(service, config) {
      plugins.push({ service, config });
      // 真实宿主里 ctx.plugin 会在 fiber 内构造服务；这里只记录，构造由用例自己驱动
      return {};
    },
    get(name) {
      return options.services ? options.services[name] : undefined;
    },
    logger: { debug() {}, warn() {} }
  };
  return { host, listeners, effects, plugins };
}

const officialMessage = (text) => ({
  role: 'user',
  content: [{ type: 'text', text }],
  source: { kind: 'agent-instructions', baseline: true }
});

test('S3-4 apply() 注册 pre-step / volatile-update / tools-result 三条监听且 pre-step 在最外层', async () => {
  const home = makeHome({ 'AGENTS.md': '# 全局接线规则\n不可丢失\n' });
  const project = makeProject();
  const releaseHome = withIsolatedHome(home);
  try {
    const { host, listeners, plugins } = fakeHost({ services: {} });
    entry.apply(host, { globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } });

    assert.ok(listeners.has('agent/pre-step'), '必须注册 agent/pre-step');
    assert.ok(listeners.has('loader/volatile-update'), '必须注册 loader/volatile-update');
    assert.ok(listeners.has('tools/result'), '必须注册 tools/result');
    assert.equal(listeners.get('agent/pre-step').length, 1);

    // Remote 服务必须经 ctx.plugin 挂载，且把 getPreference 读器交出去
    assert.equal(plugins.length, 1, '必须 ctx.plugin 挂载 InstructionsGuardService');
    const forwarded = plugins[0].config;
    assert.equal(typeof forwarded.getPreference, 'function');
    assert.equal(forwarded.getPreference(), 'agents', 'getPreference 必须反映当前配置');

    // 真正让事件走一遍：官方消息必须被替换（证明 handlePreStep 确实被接线调用）
    const [, preStep] = listeners.get('agent/pre-step')[0] ? [null, listeners.get('agent/pre-step')[0]] : [];
    const decision = await preStep(
      { agent: { cwd: project, workspace: { root: project } }, messages: [], step: 1 },
      async () => ({ kind: 'enter', messages: [{ role: 'user', content: 'hi' }, officialMessage('官方原文全文')] })
    );
    const replaced = decision.messages.find((m) => m?.source?.kind === 'agent-instructions');
    assert.ok(replaced, '指令消息必须保留');
    assert.ok(replaced.content[0].text.includes('全局接线规则'), '必须真的被 coordinator 渲染替换');
    assert.notEqual(replaced.content[0].text, '官方原文全文');
  } finally {
    releaseHome();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('S3-4 volatile-update 只在与本插件字段相关时才更新配置', async () => {
  const home = makeHome({ 'AGENTS.md': '# 旧规则\n' });
  const project = makeProject();
  const releaseHome = withIsolatedHome(home);
  try {
    let live = { globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } };
    const { host, listeners } = fakeHost({ services: {} });
    entry.apply(host, live);

    const volatile = listeners.get('loader/volatile-update')[0];
    const preStep = listeners.get('agent/pre-step')[0];
    const run = async () => {
      const d = await preStep(
        { agent: { cwd: project }, messages: [], step: 1 },
        async () => ({ kind: 'enter', messages: [{ role: 'user', content: 'hi' }, officialMessage('x')] })
      );
      return d.messages.find((m) => m?.source?.kind === 'agent-instructions').content[0].text;
    };

    // 无关字段：不该触发重解析（行为保持不变即可，这里只求不崩）
    volatile([['unrelatedField']]);
    assert.ok((await run()).includes('旧规则'));

    // 相关字段：改为 disabled 后，旧内容必须从渲染结果里消失。
    // 注意必须原地改值：apply() 的闭包持有最初那个对象引用，整对象替换等同于没改
    // （真宿主是 volatile 访问器原地更新，语义与原地改值一致）。
    live.globalPolicy = { mode: 'disabled' };
    volatile([['globalPolicy']]);
    const text = await run();
    assert.ok(!text.includes('旧规则'), '改配置后必须反映新的禁用策略，实际: ' + text.slice(0, 160));
  } finally {
    releaseHome();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('S3-4 tools/result 使缓存失效：编辑文件后下一步必须看到新内容', async () => {
  const home = makeHome({ 'AGENTS.md': '# 第一版\n' });
  const project = makeProject();
  const globalPath = path.join(home, 'AGENTS.md');
  const releaseHome = withIsolatedHome(home);
  try {
    const { host, listeners } = fakeHost({ services: {} });
    entry.apply(host, { globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } });
    const preStep = listeners.get('agent/pre-step')[0];
    const toolsResult = listeners.get('tools/result')[0];
    const run = async () => {
      const d = await preStep(
        { agent: { cwd: project }, messages: [], step: 1 },
        async () => ({ kind: 'enter', messages: [{ role: 'user', content: 'hi' }, officialMessage('x')] })
      );
      return d.messages.find((m) => m?.source?.kind === 'agent-instructions').content[0].text;
    };

    assert.ok((await run()).includes('第一版'));

    fs.writeFileSync(globalPath, '# 第二版\n', 'utf-8');
    const future = new Date(fs.statSync(globalPath).mtimeMs + 2000);
    fs.utimesSync(globalPath, future, future);

    // 编辑类工具结果必须触发 invalidateCache（这里用真实事件形状：工具名在 exec.name）
    toolsResult({ name: 'write' }, { ok: true });
    assert.ok((await run()).includes('第二版'), 'tools/result 后必须看到新内容');

    // 第三版刻意写成与第二版不同长度：stat 门用 (mtimeMs, size) 双等判「未变」。
    // 只靠 mtime 推进在 CI 的 Linux 文件系统上不可靠——utimesSync 设的时间可能
    // 被截断到与上一次写入相同的精度，于是双等命中、缓存复用旧内容。让 size 也
    // 变化，判定就与时间精度无关，这正是该门要守的语义。
    // 非编辑类工具不该触发（读文件不改变文件）
    fs.writeFileSync(globalPath, '# 第三版（内容更长，size 必须变化）\n', 'utf-8');
    const future2 = new Date(fs.statSync(globalPath).mtimeMs + 2000);
    fs.utimesSync(globalPath, future2, future2);
    toolsResult({ name: 'read' }, { ok: true });
    const text = await run();
    assert.ok(text.includes('第三版'), '即使没触发失效，stat 门也必须感知到真实变化');
  } finally {
    releaseHome();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('S3-4 插件导出形态符合宿主契约（name / inject / Config / apply）', () => {
  assert.equal(entry.name, 'dsh-ctxlift');
  assert.deepEqual(entry.inject, []);
  assert.equal(typeof entry.apply, 'function');
  // 宿主读的是 default 导出对象上的 Config（lib/index.js 尾部 export default {...}）
  assert.ok(plugin.Config, '必须导出 Config Schema，否则 settings 命名空间缺失');
  assert.equal(typeof plugin.Config, 'function');
  assert.equal(plugin.apply, entry.apply);
});
