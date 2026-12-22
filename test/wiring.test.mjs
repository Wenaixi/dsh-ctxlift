import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import plugin, * as entry from '../lib/index.js';
import { clearInstructionFileCache, instructionFileCacheEntries, readInstructionFile } from '../lib/engine/files.js';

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
  // 每次注册的原始参数快照：只数监听器个数无法区分 prepend 与否，
  // 「pre-step 必须注册到洋葱圈最外层」这条关键接线需要一个可失败的断言。
  const registrations = [];
  const effects = [];
  const plugins = [];
  const host = {
    on(name, listener, opts) {
      const prepend = opts === true || (opts && opts.prepend === true);
      registrations.push({ name, prepend });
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
  return { host, listeners, effects, plugins, registrations };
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
    const { host, listeners, plugins, registrations } = fakeHost({ services: {} });
    entry.apply(host, { globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } });

    assert.ok(listeners.has('agent/pre-step'), '必须注册 agent/pre-step');
    assert.ok(listeners.has('loader/volatile-update'), '必须注册 loader/volatile-update');
    assert.ok(listeners.has('tools/result'), '必须注册 tools/result');
    assert.equal(listeners.get('agent/pre-step').length, 1);
    // 数量为 1 在 prepend 与 push 两种写法下都成立，必须单独断言 prepend：
    // 官方在自己的 next() 之后才注入消息，只有 prepend 到最外层才能看到它们。
    assert.equal(
      registrations.find((r) => r.name === 'agent/pre-step').prepend,
      true,
      'pre-step 必须 prepend 到最外层'
    );

    // Remote 服务必须经 ctx.plugin 挂载，且把 getPreference 读器交出去
    assert.equal(plugins.length, 1, '必须 ctx.plugin 挂载 InstructionsGuardService');
    const forwarded = plugins[0].config;
    assert.equal(typeof forwarded.getPreference, 'function');
    assert.equal(forwarded.getPreference(), 'agents', 'getPreference 必须反映当前配置');

    // 真正让事件走一遍：官方消息必须被替换（证明 handlePreStep 确实被接线调用）
    const [, preStep] = listeners.get('agent/pre-step')[0] ? [null, listeners.get('agent/pre-step')[0]] : [];
    const decision = await preStep(
      { agent: { session: { id: 'test-session' } }, messages: [], step: 1 },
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
  // 项目里的指令文件必须真的被读到：0.3.x 的 pre-step payload 没有 cwd 字段，
  // 目录只能来自 workingDirectory 服务；服务缺失时扫描的是运行者自己的仓库，
  // project 夹具从未参与，用例就成了假绿。
  fs.writeFileSync(path.join(project, 'AGENTS.md'), '# 项目接线标记\n', 'utf-8');
  const releaseHome = withIsolatedHome(home);
  try {
    let live = { globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } };
    let getCalls = 0;
    const { host, listeners } = fakeHost({
      services: { workingDirectory: { get: () => { getCalls += 1; return project; } } }
    });
    entry.apply(host, live);

    const volatile = listeners.get('loader/volatile-update')[0];
    const preStep = listeners.get('agent/pre-step')[0];
    const run = async () => {
      const before = getCalls;
      const d = await preStep(
        { agent: { session: { id: 'wire-session' } }, messages: [], step: 1 },
        async () => ({ kind: 'enter', messages: [{ role: 'user', content: 'hi' }, officialMessage('x')] })
      );
      assert.equal(getCalls, before + 1, '每一步都必须经 workingDirectory.get 取会话目录');
      return d.messages.find((m) => m?.source?.kind === 'agent-instructions').content[0].text;
    };

    assert.ok((await run()).includes('项目接线标记'), '项目目录的指令文件必须被扫描到');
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

test('S3-4 volatile-update 对嵌套路径与根路径同样生效', async () => {
  const home = makeHome({ 'AGENTS.md': '# 嵌套规则\n' });
  const project = makeProject();
  const releaseHome = withIsolatedHome(home);
  try {
    const live = { globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } };
    const { host, listeners } = fakeHost({
      services: { workingDirectory: { get: () => project } }
    });
    entry.apply(host, live);
    const volatile = listeners.get('loader/volatile-update')[0];
    const preStep = listeners.get('agent/pre-step')[0];
    const run = async () => {
      const d = await preStep(
        { agent: { session: { id: 'nested-volatile' } }, messages: [], step: 1 },
        async () => ({ kind: 'enter', messages: [{ role: 'user', content: 'hi' }, officialMessage('x')] })
      );
      return d.messages.find((m) => m?.source?.kind === 'agent-instructions').content[0].text;
    };

    assert.ok((await run()).includes('嵌套规则'));

    // 嵌套路径：官方载荷形如 [['globalPolicy','mode']]。String(p) 会得到
    // 'globalPolicy,mode'，永远不命中顶层字段名。
    live.globalPolicy = { mode: 'disabled' };
    volatile([['globalPolicy', 'mode']]);
    assert.ok(!(await run()).includes('嵌套规则'), '嵌套路径必须命中首段字段');

    // 根路径：[[]] 表示整对象替换，必须直接更新。
    live.globalPolicy = { mode: 'unlimited' };
    volatile([[]]);
    assert.ok((await run()).includes('嵌套规则'), '根路径（空数组）视为整对象可能变化');
  } finally {
    releaseHome();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('S3-4 tools/result 使缓存失效：编辑文件后下一步必须看到新内容', async () => {
  const home = makeHome({ 'AGENTS.md': '# 第一版\n' });
  const project = makeProject();
  fs.writeFileSync(path.join(project, 'AGENTS.md'), '# 项目接线标记\n', 'utf-8');
  const globalPath = path.join(home, 'AGENTS.md');
  const releaseHome = withIsolatedHome(home);
  try {
    let getCalls = 0;
    const { host, listeners } = fakeHost({
      services: { workingDirectory: { get: () => { getCalls += 1; return project; } } }
    });
    entry.apply(host, { globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } });
    const preStep = listeners.get('agent/pre-step')[0];
    const toolsResult = listeners.get('tools/result')[0];
    const run = async () => {
      const before = getCalls;
      const d = await preStep(
        { agent: { session: { id: 'wire-session' } }, messages: [], step: 1 },
        async () => ({ kind: 'enter', messages: [{ role: 'user', content: 'hi' }, officialMessage('x')] })
      );
      assert.equal(getCalls, before + 1, '每一步都必须经 workingDirectory.get 取会话目录');
      return d.messages.find((m) => m?.source?.kind === 'agent-instructions').content[0].text;
    };

    assert.ok((await run()).includes('项目接线标记'), '项目目录的指令文件必须被扫描到');
    assert.ok((await run()).includes('第一版'));

    // 等长改写（第一版/第二版字数相同）并把 mtime 还原为写前的整秒值：
    // stat 门用 (mtimeMs, size) 双等判「未变」，两项都没推进时它必然命中旧缓存。
    // 若直接用「写文件 + 把 mtime 推到未来」，stat 门自己就能感知变化，
    // 接线即使断开测试也照样通过（假绿）。整秒时间戳跨平台可精确还原。
    const fixed = new Date(Math.floor((Date.now() - 60000) / 1000) * 1000);
    fs.utimesSync(globalPath, fixed, fixed);
    assert.ok((await run()).includes('第一版'), '前置：整秒 mtime 下首次读取');

    fs.writeFileSync(globalPath, '# 第二版\n', 'utf-8');
    fs.utimesSync(globalPath, fixed, fixed);
    assert.ok(
      (await run()).includes('第一版'),
      '前置：等长改写且 mtime/size 未变时，stat 门必须命中旧缓存（否则下面的断言与接线无关）'
    );

    // 编辑类工具结果必须触发 invalidateCache（这里用真实事件形状：工具名在 exec.name）
    toolsResult({ name: 'write' }, { ok: true });
    assert.ok((await run()).includes('第二版'), 'tools/result 后必须看到新内容');

    // 第三版刻意写成与第二版不同长度：这一段守的是 stat 门（mtime + size 双维度），
    // 不是 tools/result 接线——非编辑类工具不该触发失效（读文件不改变文件）。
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

test('S3-4 插件卸载时清空模块级指令文件缓存，旧内容不被进程继续持有', () => {
  const home = makeHome({});
  const releaseHome = withIsolatedHome(home);
  try {
    const { host, effects } = fakeHost({ services: {} });
    entry.apply(host, { globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } });

    const filePath = path.join(home, 'cache-probe.md');
    // 整秒时间戳：跨平台都能精确还原，保证下面的 stat 门一定命中旧条目
    const fixed = new Date(Math.floor((Date.now() - 60000) / 1000) * 1000);
    fs.writeFileSync(filePath, 'AAAA', 'utf-8');
    fs.utimesSync(filePath, fixed, fixed);
    assert.equal(readInstructionFile(filePath).content, 'AAAA');

    // 同长度新内容 + 还原 mtime：stat 门的 (mtimeMs, size) 双等必然判定「未变」
    fs.writeFileSync(filePath, 'BBBB', 'utf-8');
    fs.utimesSync(filePath, fixed, fixed);
    assert.equal(
      readInstructionFile(filePath).content,
      'AAAA',
      '前置条件：mtime 与 size 都未变时必须命中旧缓存'
    );

    // 模拟插件卸载：apply 登记的清理 disposer 必须把模块级缓存清空
    assert.ok(effects.length >= 1, 'apply 必须为指令文件缓存登记卸载清理');
    for (const dispose of effects) dispose();
    assert.equal(
      readInstructionFile(filePath).content,
      'BBBB',
      '卸载后必须重新读盘，不能继续返回旧工作区的内容'
    );
  } finally {
    releaseHome();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('S3-4 卸载后在途 pre-step 不得重新填充指令文件缓存', async () => {
  const home = makeHome({});
  const project = makeProject();
  fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# 项目指令\n在途步骤不许回填缓存\n', 'utf-8');
  const releaseHome = withIsolatedHome(home);
  try {
    // 模块级缓存跨用例共享：本用例必须从空缓存开始，断言才有意义。
    clearInstructionFileCache();
    const { host, listeners, effects } = fakeHost({
      services: {
        // payload 不带目录字段，真实目录只能来自 workingDirectory 服务；
        // 指到临时项目才能保证读到的是本用例的 CLAUDE.md，而不是测试进程的 cwd。
        workingDirectory: { get: () => project }
      }
    });
    entry.apply(host, { globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } });
    const preStep = listeners.get('agent/pre-step')[0];

    // next 停在挂起的闸门上：pre-step 此刻在途，尚未读取任何指令文件。
    let releaseNext;
    const gate = new Promise((resolve) => {
      releaseNext = resolve;
    });
    const pending = preStep(
      { agent: { session: { id: 'test-session' } }, messages: [], step: 1 },
      async () => {
        await gate;
        return { kind: 'enter', messages: [{ role: 'user', content: 'hi' }, officialMessage('官方原文')] };
      }
    );
    // 让在途步骤真正走到 await next() 的挂起点。
    await new Promise((resolve) => setImmediate(resolve));

    // 模拟插件卸载：执行 apply 登记的全部 effect disposer（置非活性 + 清缓存）。
    assert.ok(effects.length >= 1, 'apply 必须为指令文件缓存登记卸载清理');
    for (const dispose of effects) dispose();
    assert.equal(instructionFileCacheEntries(), 0, '卸载时缓存必须被清空');

    // 放行在途步骤并等它跑完：恢复后的读取必须被活性守卫拦住。
    releaseNext();
    await pending;
    assert.equal(
      instructionFileCacheEntries(),
      0,
      '卸载后在途 pre-step 不得把指令文件重新读进共享缓存'
    );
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

test('S3-4 关闭宿主自动生成的设置页，保留 bundle 插槽的自绘配置卡', () => {
  const home = makeHome({ 'AGENTS.md': '# 全局规则\n' });
  const releaseHome = withIsolatedHome(home);
  try {
    const { host } = fakeHost({ services: {} });
    const outerFiber = { uid: 'outer-fiber' };
    host.fiber = outerFiber;
    const injectedDeps = [];
    const configureCalls = [];
    // 真实 cordis 的 ctx.inject(deps, callback)：依赖就绪后以派生 scope 回调。
    host.inject = (deps, callback) => {
      injectedDeps.push(deps);
      callback({
        settings: {
          configure: (options, owner) => configureCalls.push({ options, owner })
        },
        effect: (runner) => {
          runner();
        }
      });
    };

    entry.apply(host, { globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } });

    assert.deepEqual(injectedDeps, [['settings']], '必须局部引入 settings 服务');
    assert.equal(configureCalls.length, 1, '必须调用 settings.configure 一次');
    assert.deepEqual(configureCalls[0].options, { auto: false }, '必须关闭自动生成的设置页');
    assert.equal(configureCalls[0].owner, outerFiber, '必须挂到外层 ctx 的 fiber 上');

    // settings 服务缺失（或没有 configure）：插件照常激活，不得抛错。
    const second = fakeHost({ services: {} });
    second.host.inject = (deps, callback) => callback({ settings: {}, effect: (runner) => runner() });
    assert.doesNotThrow(() => entry.apply(second.host, { globalPreference: 'agents' }));
  } finally {
    releaseHome();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('A-F01 volatile-update 后官方无消息的下一步收到新策略替换基线', async () => {
  const home = makeHome({ 'AGENTS.md': '# 全局接线规则 v1\n全局正文\n' });
  const project = makeProject();
  fs.writeFileSync(path.join(project, 'AGENTS.md'), '# 项目接线标记 v1\n项目正文\n', 'utf-8');
  const releaseHome = withIsolatedHome(home);
  try {
    const live = {
      globalPreference: 'agents',
      globalPolicy: { mode: 'unlimited' },
      projectAgentsPolicy: { mode: 'unlimited', maxBytes: 65536 }
    };
    const { host, listeners } = fakeHost({
      services: { workingDirectory: { get: () => project } }
    });
    entry.apply(host, live);
    const volatile = listeners.get('loader/volatile-update')[0];
    const preStep = listeners.get('agent/pre-step')[0];
    const payload = { agent: { session: { id: 'wire-volatile-refresh' } }, messages: [], step: 1 };

    // 首步：官方基线（带项目 AGENTS）经插件替换。
    const first = await preStep(payload, async () => ({
      kind: 'enter',
      messages: [{ role: 'user', content: 'hi' }, officialMessage('官方基线原文')]
    }));
    const firstText = first.messages.find((m) => m?.source?.kind === 'agent-instructions').content[0].text;
    assert.ok(firstText.includes('全局接线规则 v1'));
    assert.ok(firstText.includes('项目接线标记 v1'));

    // 面板热更新禁用项目 AGENTS 层：无文件改动、官方下一步也不产消息。
    live.projectAgentsPolicy = { mode: 'disabled', maxBytes: 65536 };
    volatile([['projectAgentsPolicy', 'mode']]);
    const second = await preStep(payload, async () => ({
      kind: 'enter',
      messages: [{ role: 'user', content: 'hi' }]
    }));
    assert.equal(second.messages.length, 2, '官方无消息时下一步必须由插件追加新策略替换基线');
    const own = second.messages[1];
    assert.equal(own.source.kind, 'ctxlift-instructions');
    assert.ok(
      own.content[0].text.includes(
        'This complete workspace instruction baseline replaces all earlier workspace instruction baselines.'
      ),
      '新策略替换基线必须带替换引导语'
    );
    assert.ok(own.content[0].text.includes('全局接线规则 v1'));
    assert.ok(!own.content[0].text.includes('项目接线标记 v1'), '新策略禁用的旧内容不得继续出现');
  } finally {
    releaseHome();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('A-F06 bash 修改指令文件后下一步必须见新内容（等长改写并还原 mtime 仍失效）', async () => {
  const home = makeHome({ 'AGENTS.md': 'AAAA' });
  const project = makeProject();
  const globalPath = path.join(home, 'AGENTS.md');
  const releaseHome = withIsolatedHome(home);
  try {
    const { host, listeners } = fakeHost({
      services: { workingDirectory: { get: () => project } }
    });
    entry.apply(host, { globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } });
    const preStep = listeners.get('agent/pre-step')[0];
    const toolsResult = listeners.get('tools/result')[0];
    const run = async () => {
      const d = await preStep(
        { agent: { session: { id: 'wire-bash-session' } }, messages: [], step: 1 },
        async () => ({
          kind: 'enter',
          messages: [{ role: 'user', content: 'hi' }, officialMessage('官方基线')]
        })
      );
      return d.messages.find((m) => m?.source?.kind === 'agent-instructions').content[0].text;
    };
    const fixed = new Date(Math.floor((Date.now() - 60000) / 1000) * 1000);
    fs.utimesSync(globalPath, fixed, fixed);
    assert.ok((await run()).includes('AAAA'));

    // 等长改写 + 还原整秒 mtime：未显式失效时 stat 门必然命中旧缓存。
    fs.writeFileSync(globalPath, 'BBBB', 'utf-8');
    fs.utimesSync(globalPath, fixed, fixed);
    assert.ok((await run()).includes('AAAA'), '前置：未失效前 stat 门命中旧缓存');

    toolsResult({ name: 'bash' }, { ok: true });
    assert.ok((await run()).includes('BBBB'), 'bash 工具结果必须触发失效，下一步读到新内容');
  } finally {
    releaseHome();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('A-F06 str_replace_editor view 只读不清缓存，写命令仍清缓存', async () => {
  const home = makeHome({ 'AGENTS.md': 'AAAA' });
  const project = makeProject();
  const globalPath = path.join(home, 'AGENTS.md');
  const releaseHome = withIsolatedHome(home);
  try {
    clearInstructionFileCache();
    const { host, listeners } = fakeHost({
      services: { workingDirectory: { get: () => project } }
    });
    entry.apply(host, { globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } });
    const preStep = listeners.get('agent/pre-step')[0];
    const toolsResult = listeners.get('tools/result')[0];
    const run = async () => {
      const d = await preStep(
        { agent: { session: { id: 'wire-view-session' } }, messages: [], step: 1 },
        async () => ({
          kind: 'enter',
          messages: [{ role: 'user', content: 'hi' }, officialMessage('官方基线')]
        })
      );
      return d.messages.find((m) => m?.source?.kind === 'agent-instructions').content[0].text;
    };
    const fixed = new Date(Math.floor((Date.now() - 60000) / 1000) * 1000);
    fs.utimesSync(globalPath, fixed, fixed);
    assert.ok((await run()).includes('AAAA'));
    const entriesBefore = instructionFileCacheEntries();
    assert.ok(entriesBefore > 0, '前置：首步必须把指令文件放入统计门缓存');

    fs.writeFileSync(globalPath, 'BBBB', 'utf-8');
    fs.utimesSync(globalPath, fixed, fixed);
    toolsResult({ name: 'str_replace_editor', arguments: { command: 'view' } }, { ok: true });
    assert.equal(
      instructionFileCacheEntries(),
      entriesBefore,
      '只读 view 不得清空全进程指令文件缓存'
    );
    assert.ok((await run()).includes('AAAA'), '仅 view 后即使盘上是 BBBB 也仍命中旧缓存');

    toolsResult(
      { name: 'str_replace_editor', arguments: { command: 'str_replace' } },
      { ok: true }
    );
    assert.ok((await run()).includes('BBBB'), '写类 str_replace 命令必须失效缓存并读到新内容');
  } finally {
    releaseHome();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});
