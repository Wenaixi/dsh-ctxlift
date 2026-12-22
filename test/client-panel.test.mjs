import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VALID_MODES, VALID_PREFERENCES, MIN_MAX_BYTES } from '../lib/config.js';

/**
 * 设置面板的行为门禁。
 *
 * lib/client.js 由 scripts/build-client.mjs 生成，面板是其中的内部组件，不单独导出。
 * 这里把真实产物跑起来：用最小 React hooks 运行时执行 factory，通过 apply() 的
 * slots.register 捕获面板组件与注入面，再像宿主一样把 store 包装成 hook 传进 props。
 * 断言只针对「用户能看到/能操作到什么」，不针对实现细节。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const zhLocale = JSON.parse(fs.readFileSync(path.join(root, 'locale', 'zh.json'), 'utf-8'));

/** 从构建产物取出 factory，并用给定 React 实现执行。 */
function loadClient(React) {
  const code = fs.readFileSync(path.join(root, 'lib', 'client.js'), 'utf-8');
  let factory = null;
  const window = {
    __ModuleLoader__: {
      load(entry) {
        factory = entry.factory;
      }
    }
  };
  new Function('window', code)(window);
  assert.equal(typeof factory, 'function', 'lib/client.js 必须以 __ModuleLoader__.load 形态注册 factory');
  const requireStub = (id) => {
    if (id === 'react') return React;
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Button: 'Button' };
    throw new Error('unexpected require: ' + id);
  };
  return factory(requireStub);
}

/**
 * 最小 React hooks 运行时：只实现本面板用到的 useState / useEffect / useMemo / useRef，
 * 语义对齐 React：setState 异步生效、effect 在提交后执行、依赖相同则跳过。
 */
function createHooksRuntime() {
  const stateSlots = [];
  const effectSlots = [];
  const memoSlots = [];
  const refSlots = [];
  let cursor = 0;
  let pending = false;
  let queuedEffects = [];
  let component = null;
  let props = null;
  let tree = null;

  function depsEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    return a.every((item, index) => Object.is(item, b[index]));
  }

  const React = {
    createElement(type, config) {
      const children = Array.prototype.slice.call(arguments, 2);
      return { type, props: config || {}, children };
    },
    useState(initial) {
      const index = cursor++;
      if (stateSlots[index] === undefined) {
        const slot = { value: typeof initial === 'function' ? initial() : initial };
        slot.set = (next) => {
          const value = typeof next === 'function' ? next(slot.value) : next;
          if (Object.is(value, slot.value)) return;
          slot.value = value;
          pending = true;
        };
        stateSlots[index] = slot;
      }
      return [stateSlots[index].value, stateSlots[index].set];
    },
    useEffect(fn, deps) {
      const index = cursor++;
      const prev = effectSlots[index];
      if (!prev || !depsEqual(prev.deps, deps)) {
        // 与 React 一致：依赖变化时先记下要执行的旧 cleanup，提交阶段再调用。
        effectSlots[index] = { deps, cleanup: prev?.cleanup };
        queuedEffects.push({ index, fn, cleanup: prev?.cleanup });
      }
    },
    useMemo(fn, deps) {
      const index = cursor++;
      const prev = memoSlots[index];
      if (prev && depsEqual(prev.deps, deps)) return prev.value;
      const value = fn();
      memoSlots[index] = { deps, value };
      return value;
    },
    useRef(initial) {
      const index = cursor++;
      if (refSlots[index] === undefined) refSlots[index] = { current: initial };
      return refSlots[index];
    }
  };

  function render() {
    let guard = 0;
    do {
      pending = false;
      cursor = 0;
      queuedEffects = [];
      tree = component(props);
      for (const effect of queuedEffects) {
        // React 在重跑 effect 之前先执行上一次的 cleanup；丢弃返回值会让
        // 订阅/计时器泄漏在测试里永远不可见。
        if (typeof effect.cleanup === 'function') effect.cleanup();
        const cleanup = effect.fn();
        effectSlots[effect.index].cleanup = typeof cleanup === 'function' ? cleanup : undefined;
      }
      guard += 1;
    } while (pending && guard < 100);
    if (guard >= 100) throw new Error('渲染未收敛（疑似无限循环）');
    return tree;
  }

  return {
    React,
    mount(nextComponent, nextProps) {
      component = nextComponent;
      props = nextProps;
      return render();
    },
    flush() {
      if (pending) render();
      return tree;
    },
    getTree() {
      return tree;
    }
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

// ---------------------------------------------------------------------------
// hooks 运行时自检：effect cleanup 语义必须与 React 一致
// ---------------------------------------------------------------------------

test('hooks 运行时：依赖变化前先执行上一次 effect 的 cleanup', () => {
  const runtime = createHooksRuntime();
  const React = runtime.React;
  let cleaned = 0;

  function Probe() {
    const pair = React.useState(0);
    React.useEffect(() => () => {
      cleaned += 1;
    }, [pair[0]]);
    return React.createElement('button', { onClick: () => pair[1]((n) => n + 1) });
  }

  const tree = runtime.mount(Probe, {});
  assert.equal(cleaned, 0, '首次挂载没有旧 cleanup 可跑');
  tree.props.onClick();
  runtime.flush();
  assert.equal(cleaned, 1, '依赖变化一次必须执行一次旧 cleanup');
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function makeGlobalInfo(overrides = {}) {
  return {
    activeFilename: 'AGENTS.md',
    content: 'hello',
    exists: true,
    injectedFilenames: ['AGENTS.md'],
    activeForEngine: true,
    sizeBytes: 5,
    ...overrides
  };
}

/** 遍历元素树（children 里可能有数组、字符串、null）。 */
function walk(node, visit) {
  if (node === null || node === undefined || node === false || node === true) return;
  if (Array.isArray(node)) {
    node.forEach((child) => walk(child, visit));
    return;
  }
  if (typeof node === 'string' || typeof node === 'number') return;
  visit(node);
  node.children.forEach((child) => walk(child, visit));
}

function findAll(tree, predicate) {
  const found = [];
  walk(tree, (node) => {
    if (predicate(node)) found.push(node);
  });
  return found;
}

function textOf(node) {
  const parts = [];
  const visit = (value) => {
    if (value === null || value === undefined || value === false || value === true) return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value === 'string' || typeof value === 'number') {
      parts.push(String(value));
      return;
    }
    value.children.forEach(visit);
  };
  visit(node);
  return parts.join(' ');
}

/**
 * 挂载真实面板：apply() 跑通后从 slots.register 捕获组件与 face，
 * store 经与宿主相同的 hook 形态进入 props。
 */
async function mountPanel(options = {}) {
  const runtime = createHooksRuntime();
  const React = runtime.React;
  const client = loadClient(React);
  const captured = { remote: null, entry: null, component: null };

  let configSnapshot = options.configSnapshot ?? {
    status: 'ready',
    writable: true,
    revision: 1,
    value: { globalPreference: 'auto' }
  };
  const configListeners = new Set();
  const mutateCalls = [];
  const configForm = {
    getSnapshot: () => configSnapshot,
    subscribe: (listener) => {
      configListeners.add(listener);
      return () => { configListeners.delete(listener); };
    },
    mutate: async (ops, revision) => {
      mutateCalls.push({ ops, revision });
      // 用例可以注入真实的保存实现（例如让偏好真的推进），默认按固定结果返回。
      if (typeof options.mutateImpl === 'function') return options.mutateImpl(ops, revision);
      return options.mutateResult ?? true;
    }
  };

  let infoCalls = 0;
  const remote = Object.assign(
    {
      getGlobalInfo: async () => {
        infoCalls += 1;
        return { ok: true, value: makeGlobalInfo(options.initialInfo) };
      },
      saveGlobalContent: async () => ({ ok: true, value: { ok: true } }),
      switchGlobalFilename: async () => ({ ok: true, value: makeGlobalInfo() })
    },
    options.remote
  );

  const ctx = {
    logger: { warn() {} },
    get: (name) => (name === 'remote.dsh-ctxlift' ? remote : undefined),
    locale: {
      register: () => () => {},
      bind: () => (key, params) => {
        if (!params) return key;
        return key + '(' + Object.keys(params).map((name) => name + '=' + params[name]).join(',') + ')';
      }
    },
    configForms: {
      get: () => configForm,
      whileServed: (namespaces, fn) => fn()
    },
    slots: {
      inject: (name, fn) => fn(),
      register: (entry, component) => {
        captured.entry = entry;
        captured.component = component;
        return () => {};
      }
    },
    remote: {
      $mount: async (contribution) => {
        captured.remote = contribution;
        return () => {};
      }
    },
    effect(runner) {
      runner();
      return () => {};
    }
  };

  await client.apply(ctx);
  // 首次 getGlobalInfo 是异步的；loading 场景下它保持未决，面板应停在 loading。
  await tick();
  const face = captured.entry.inject();

  function useStore(store) {
    const [, force] = React.useState(0);
    React.useEffect(() => store.subscribe(() => force((n) => n + 1)), [store]);
    return store.getSnapshot();
  }

  const props = {
    useCtxliftConfig: (selector) => selector(useStore(configForm)),
    useCtxliftGlobal: (selector) => selector(useStore(face.hooks.ctxliftGlobal)),
    mutate: face.mutate,
    saveGlobal: face.saveGlobal,
    switchGlobal: face.switchGlobal,
    readGlobal: face.readGlobal,
    reloadGlobal: face.reloadGlobal
  };

  runtime.mount(captured.component, props);

  return {
    runtime,
    face,
    captured,
    props,
    mutateCalls,
    /** 模拟服务端配置快照推进：替换快照并通知订阅者，触发真实重渲染。 */
    setConfigSnapshot(next) {
      configSnapshot = next;
      for (const listener of [...configListeners]) listener();
    },
    get infoCalls() {
      return infoCalls;
    },
    getTree: () => runtime.flush(),
    async settle() {
      await tick();
      runtime.flush();
      await tick();
      runtime.flush();
    }
  };
}

function findButton(tree, label) {
  return findAll(tree, (node) => node.type === 'button' && textOf(node).startsWith(label))[0];
}

function findPrimaryButton(tree, label) {
  return findAll(tree, (node) => node.type === 'Button' && textOf(node).includes(label))[0];
}

/** 两个常驻 live region（配置区在前、编辑器区在后），按 aria-label 区分。 */
function statusRegions(tree) {
  const all = findAll(tree, (node) => node.props && node.props.role === 'status');
  return {
    all,
    config: all.filter((node) => node.props['aria-label'] === 'config.sectionTitle')[0],
    editor: all.filter((node) => node.props['aria-label'] === 'editor.title')[0]
  };
}

test('#0f 客户端注册的插件配置槽位名称与 key 正确', async () => {
  const panel = await mountPanel({});
  assert.equal(panel.captured.entry.name, 'plugins.bundle.config');
  assert.equal(panel.captured.entry.key, 'dsh-ctxlift');
  assert.equal(panel.captured.entry.locale, 'dsh-ctxlift');
  assert.equal(typeof panel.captured.entry.inject, 'function');
});

// ---------------------------------------------------------------------------
// 发现 #0：可访问名称与异步反馈语义
// ---------------------------------------------------------------------------

test('#0 设置面板控件都有可访问名称，页签 aria-pressed，异步反馈有 status/alert 角色', async () => {
  const panel = await mountPanel({
    configSnapshot: {
      status: 'ready',
      writable: false,
      revision: 1,
      value: {
        globalPreference: 'auto',
        projectAgentsPolicy: { mode: 'truncate', maxBytes: 8192 }
      }
    },
    initialInfo: { injectedFilenames: [], activeForEngine: false }
  });

  const tree = panel.getTree();
  const selects = findAll(tree, (node) => node.type === 'select');
  assert.equal(selects.length, 5, '四层策略 + 全局偏好共 5 个选择器');
  const labels = selects.map((node) => node.props['aria-label']);
  for (const layer of ['globalPolicy', 'projectClaudePolicy', 'projectAgentsPolicy', 'subdirectoriesPolicy']) {
    assert.ok(labels.includes('policy.' + layer + '.title'), layer + ' 选择器必须有可访问名称');
  }
  assert.ok(labels.includes('pref.title'), '全局偏好选择器必须有可访问名称');

  const input = findAll(tree, (node) => node.type === 'input' && node.props.type === 'number')[0];
  assert.equal(
    input.props['aria-label'],
    'policy.projectClaudePolicy.title policy.bytes',
    '字节上限输入的可访问名必须带层标题'
  );

  const textarea = findAll(tree, (node) => node.type === 'textarea')[0];
  assert.equal(textarea.props['aria-label'], 'editor.title AGENTS.md', '文本域可访问名必须带当前文件名');

  const agentsTab = findButton(tree, 'AGENTS.md');
  const claudeTab = findButton(tree, 'CLAUDE.md');
  assert.equal(agentsTab.props['aria-pressed'], true, '当前页签必须 aria-pressed=true');
  assert.equal(claudeTab.props['aria-pressed'], false, '非当前页签必须 aria-pressed=false');

  // 两条告警段落：引擎未加载当前页签 + 配置只读。
  // 只看数量时两条告警互换或其中一条渲染两遍仍会通过，这里逐条核对身份。
  // 测试里的 locale stub 原样回显 key（见 mountPanel 的 bind），因此身份以 key 判定；
  // key 从 locale/zh.json 反查，确保断言的是真实存在的文案而不是拼写错误。
  const alerts = findAll(tree, (node) => node.props && node.props.role === 'alert');
  assert.equal(alerts.length, 2, '两条告警段落都必须是 role=alert');
  const alertKeys = alerts.map((node) => {
    const text = textOf(node);
    const keys = Object.keys(zhLocale).filter((key) => text.includes(key));
    assert.equal(keys.length, 1, `每条告警必须恰好对应一条 locale 文案，实际文本：${text}`);
    return keys[0];
  });
  assert.deepEqual(
    [...alertKeys].sort(),
    ['editor.notActiveForEngine', 'state.readOnly'],
    '告警身份必须一条是「引擎未加载当前页签」、一条是「配置只读」'
  );

  // 保存反馈是异步的：必须有 role=status 才有资格被读屏播报
  textarea.props.onChange({ target: { value: 'changed' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'editor.save').props.onClick();
  await panel.settle();
  assert.ok(statusRegions(panel.getTree()).editor, '保存反馈必须带 role=status');
});

// ---------------------------------------------------------------------------
// 发现 #1：保存回调必须同步读 store 快照
// ---------------------------------------------------------------------------

test('#1 保存后刷新成功时，提示读同步快照而不是过期 info', async () => {
  const refresh = deferred();
  const panel = await mountPanel({
    initialInfo: { injectedFilenames: [], activeForEngine: false },
    remote: {
      switchGlobalFilename: () => refresh.promise
    }
  });

  const textarea = findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  textarea.props.onChange({ target: { value: 'new content' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'editor.save').props.onClick();
  await panel.settle();

  // RPC 还没返回，此时 live region 已常驻但不得有结论性文案
  const pendingStatus = statusRegions(panel.getTree());
  assert.ok(pendingStatus.editor, 'live region 必须常驻');
  assert.equal(textOf(pendingStatus.editor), '', 'RPC 未返回时不得有结论性提示');

  refresh.resolve({
    ok: true,
    value: makeGlobalInfo({ injectedFilenames: ['AGENTS.md'], activeForEngine: true })
  });
  await panel.settle();

  const status = statusRegions(panel.getTree()).editor;
  assert.ok(status, '保存完成后必须有状态提示');
  assert.equal(textOf(status), 'editor.saved', '刷新后引擎已加载，提示不能是「未加载」');
});

// ---------------------------------------------------------------------------
// 发现 #2：loading / unavailable 不得按可用态渲染
// ---------------------------------------------------------------------------

test('#2 Remote loading 时显示占位、不谎报未加载、控件禁用', async () => {
  const never = deferred();
  const panel = await mountPanel({ remote: { getGlobalInfo: () => never.promise } });
  const tree = panel.getTree();
  const text = textOf(tree);
  assert.ok(text.includes('state.loading'), 'loading 时必须渲染加载占位');
  assert.ok(!text.includes('editor.notInjected'), 'loading 时不得谎报「引擎当前未加载」');

  const textarea = findAll(tree, (node) => node.type === 'textarea')[0];
  assert.equal(textarea.props.disabled, true, 'loading 时文本域必须禁用');
  for (const button of findAll(tree, (node) => node.type === 'button')) {
    assert.equal(button.props.disabled, true, 'loading 时页签必须禁用');
  }
  // 状态未知时 activeFilename 只是回退值，不能据此向读屏播报「已按下」。
  assert.equal(findButton(tree, 'AGENTS.md').props['aria-pressed'], false, 'loading 时 AGENTS.md 页签不得谎报已按下');
  assert.equal(findButton(tree, 'CLAUDE.md').props['aria-pressed'], false, 'loading 时 CLAUDE.md 页签不得谎报已按下');
  assert.equal(findPrimaryButton(tree, 'editor.save').props.disabled, true, 'loading 时保存按钮必须禁用');
  const loadingRegions = statusRegions(tree);
  assert.equal(loadingRegions.all.length, 2, '加载期间仍是配置区与编辑器区两个常驻 live region');
  assert.equal(textOf(loadingRegions.editor), 'state.loading', '加载文案必须进入编辑器常驻 live region');
  assert.equal(textOf(loadingRegions.config), '', '加载文案不得混入配置区 live region');
  assert.equal(tree.props['aria-busy'], true, 'loading 时面板根必须标记 aria-busy=true');
});

test('#2 Remote unavailable 时显示明确错误并禁用编辑器', async () => {
  const panel = await mountPanel({ remote: { getGlobalInfo: async () => ({ ok: false }) } });
  const tree = panel.getTree();
  const text = textOf(tree);
  assert.ok(text.includes('state.unavailable'), 'unavailable 时必须渲染明确错误文案');
  assert.ok(!text.includes('editor.notInjected'), 'unavailable 时不得谎报「引擎当前未加载」');

  const textarea = findAll(tree, (node) => node.type === 'textarea')[0];
  assert.equal(textarea.props.disabled, true, 'unavailable 时文本域必须禁用');
  for (const button of findAll(tree, (node) => node.type === 'button')) {
    assert.equal(button.props.disabled, true, 'unavailable 时页签必须禁用');
  }
  assert.equal(findButton(tree, 'AGENTS.md').props['aria-pressed'], false, 'unavailable 时 AGENTS.md 页签不得谎报已按下');
  assert.equal(findButton(tree, 'CLAUDE.md').props['aria-pressed'], false, 'unavailable 时 CLAUDE.md 页签不得谎报已按下');
  assert.equal(findPrimaryButton(tree, 'editor.save').props.disabled, true, 'unavailable 时保存按钮必须禁用');
});

// ---------------------------------------------------------------------------
// 发现 #3：maxBytes 受控输入必须允许中间值
// ---------------------------------------------------------------------------

test('#3 maxBytes 输入可编辑中间值，只有合法值写回配置', async () => {
  const panel = await mountPanel({
    configSnapshot: {
      status: 'ready',
      writable: true,
      revision: 7,
      value: {
        globalPreference: 'auto',
        globalPolicy: { mode: 'unlimited', maxBytes: 131072 },
        projectClaudePolicy: { mode: 'unlimited', maxBytes: 65536 },
        projectAgentsPolicy: { mode: 'truncate', maxBytes: 8192 },
        subdirectoriesPolicy: { mode: 'unlimited', maxBytes: 32768 }
      }
    }
  });

  const readInput = () =>
    findAll(panel.getTree(), (node) => node.type === 'input' && node.props.type === 'number')[0];
  assert.equal(readInput().props.value, '8192');

  readInput().props.onChange({ target: { value: '2' } });
  panel.runtime.flush();
  assert.equal(readInput().props.value, '2', '输入 "2" 不得被弹回旧值');

  readInput().props.onChange({ target: { value: '25' } });
  panel.runtime.flush();
  assert.equal(readInput().props.value, '25', '输入 "25" 不得被弹回旧值');

  readInput().props.onChange({ target: { value: '256' } });
  panel.runtime.flush();
  assert.equal(readInput().props.value, '256');

  findPrimaryButton(panel.getTree(), 'config.save').props.onClick();
  await panel.settle();
  assert.equal(panel.mutateCalls.length, 1, '保存配置必须提交一次');
  const policyOps = panel.mutateCalls[0].ops.filter((op) => op.path[0] === 'projectAgentsPolicy');
  assert.equal(policyOps.length, 1);
  assert.deepEqual(policyOps[0].value, { mode: 'truncate', maxBytes: 256 }, '只有合法值 256 被写回');
});

test('#3d 模式往返后 maxBytes 输入框回到配置值，不保留过期中间值', async () => {
  const panel = await mountPanel({
    configSnapshot: {
      status: 'ready',
      writable: true,
      revision: 3,
      value: {
        globalPreference: 'auto',
        projectAgentsPolicy: { mode: 'truncate', maxBytes: 8192 }
      }
    }
  });

  const inputOf = () =>
    findAll(
      panel.getTree(),
      (node) => node.type === 'input' && node.props['aria-label'] === 'policy.projectAgentsPolicy.title policy.bytes'
    )[0];
  const modeOf = () =>
    findAll(
      panel.getTree(),
      (node) => node.type === 'select' && node.props['aria-label'] === 'policy.projectAgentsPolicy.title'
    )[0];

  assert.equal(inputOf().props.value, '8192');
  // 输入不合法的中间值：不写回配置，只留在本地稿里。
  inputOf().props.onChange({ target: { value: '2' } });
  panel.runtime.flush();
  assert.equal(inputOf().props.value, '2');

  // truncate → unlimited：输入框卸载。
  modeOf().props.onChange({ target: { value: 'unlimited' } });
  panel.runtime.flush();
  assert.equal(inputOf(), undefined, 'unlimited 下不渲染字节输入框');

  // unlimited → truncate：maxBytes 始终是 8192，但输入框必须回到 8192 而不是 "2"。
  modeOf().props.onChange({ target: { value: 'truncate' } });
  panel.runtime.flush();
  assert.equal(inputOf().props.value, '8192', '模式往返后不得显示过期中间值');
});

// ---------------------------------------------------------------------------
// 发现 #1：面板归一化必须与宿主引擎 resolveConfig 同口径
// ---------------------------------------------------------------------------

test('#1 非法 mode/maxBytes/偏好按引擎口径回退，而不是当成生效值展示', async () => {
  const panel = await mountPanel({
    configSnapshot: {
      status: 'ready',
      writable: true,
      revision: 1,
      value: {
        globalPreference: 'nonsense',
        globalPolicy: { mode: 'Truncate', maxBytes: 25 },
        projectClaudePolicy: { mode: 'truncate', maxBytes: 25 },
        projectAgentsPolicy: { mode: 'truncate', maxBytes: 65536.9 },
        subdirectoriesPolicy: { mode: 'disabled', maxBytes: Infinity }
      }
    }
  });

  const selectOf = (layer) =>
    findAll(panel.getTree(), (node) => node.type === 'select' && node.props['aria-label'] === 'policy.' + layer + '.title')[0];
  const inputOf = (layer) =>
    findAll(
      panel.getTree(),
      (node) => node.type === 'input' && node.props['aria-label'] === 'policy.' + layer + '.title policy.bytes'
    )[0];

  const pref = findAll(panel.getTree(), (node) => node.type === 'select' && node.props['aria-label'] === 'pref.title')[0];
  assert.equal(pref.props.value, 'auto', '非法偏好必须回退默认值');

  assert.equal(selectOf('globalPolicy').props.value, 'unlimited', '非法 mode 必须回退该层默认');
  assert.equal(inputOf('globalPolicy'), undefined, '回退成 unlimited 后不应再显示字节输入框');

  // 把模式改成 truncate 后，字节框显示的必须是归一后的值：
  // globalPolicy 的 25 与 subdirectoriesPolicy 的 Infinity 都应回退该层默认。
  selectOf('globalPolicy').props.onChange({ target: { value: 'truncate' } });
  panel.runtime.flush();
  assert.equal(inputOf('globalPolicy').props.value, '131072', '低于下限的 maxBytes 必须回退默认');

  selectOf('subdirectoriesPolicy').props.onChange({ target: { value: 'truncate' } });
  panel.runtime.flush();
  assert.equal(inputOf('subdirectoriesPolicy').props.value, '32768', '非有限 maxBytes 必须回退默认');

  assert.equal(inputOf('projectClaudePolicy').props.value, '65536', '低于下限的 maxBytes 必须回退默认');
  assert.equal(inputOf('projectAgentsPolicy').props.value, '65536', 'maxBytes 必须取整');
});

test('#1b lib/client.js 内嵌的白名单常量与 lib/config.js 导出一致（防止两侧漂移）', () => {
  const text = fs.readFileSync(path.join(root, 'lib', 'client.js'), 'utf-8');
  const readVar = (name) => {
    const match = text.match(new RegExp('var ' + name + ' = ([^;]+);'));
    assert.ok(match, 'lib/client.js 缺少内嵌常量 ' + name);
    return JSON.parse(match[1]);
  };
  assert.deepEqual(readVar('VALID_MODES'), [...VALID_MODES]);
  assert.deepEqual(readVar('VALID_PREFERENCES'), [...VALID_PREFERENCES]);
  assert.equal(readVar('MIN_MAX_BYTES'), MIN_MAX_BYTES);
});

// ---------------------------------------------------------------------------
// 发现 #4：写盘成功但刷新失败，不能报成保存失败
// ---------------------------------------------------------------------------

test('#4 写盘成功但 switchTo 失败：提示刷新失败并主动重拉当前页签', async () => {
  let switchCalls = 0;
  const panel = await mountPanel({
    remote: {
      switchGlobalFilename: async () => {
        switchCalls += 1;
        return { ok: false };
      }
    }
  });

  const textarea = findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  textarea.props.onChange({ target: { value: 'new content' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'editor.save').props.onClick();
  await panel.settle();

  const status = statusRegions(panel.getTree()).editor;
  assert.ok(status, '必须有状态提示');
  assert.equal(textOf(status), 'editor.savedRefreshFailed', '不得报成保存失败');
  // 保存内部的 switchTo 一次（失败），reloadGlobal 再重拉当前页签一次
  assert.equal(switchCalls, 2, '刷新失败后必须重新拉取当前页签');
});

test('#4c 刷新连续失败后保存锁定；重新加载成功后才恢复', async () => {
  let switchCalls = 0;
  let switchFails = true;
  const panel = await mountPanel({
    initialInfo: { content: 'old content', contentHash: 'hash-1' },
    remote: {
      switchGlobalFilename: async (payload) => {
        switchCalls += 1;
        if (switchFails) return { ok: false };
        return {
          ok: true,
          value: makeGlobalInfo({ activeFilename: payload.target, content: 'new content', contentHash: 'hash-2' })
        };
      }
    }
  });

  const textarea = () => findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  textarea().props.onChange({ target: { value: 'new content' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'editor.save').props.onClick();
  await panel.settle();

  // 保存内部的 switchTo 一次 + reloadGlobal 一次，两次都失败。
  assert.equal(switchCalls, 2);
  assert.equal(
    findPrimaryButton(panel.getTree(), 'editor.save').props.disabled,
    true,
    '基准未刷新前保存必须锁定，否则再保存会被误判成冲突'
  );
  const reload = findButton(panel.getTree(), 'editor.reload');
  assert.ok(reload, '刷新失败必须提供重新加载入口');

  switchFails = false;
  reload.props.onClick();
  await panel.settle();

  assert.equal(textarea().props.value, 'new content', '重新加载成功后显示磁盘新内容');
  assert.equal(findButton(panel.getTree(), 'editor.reload'), undefined, '恢复后重新加载入口必须消失');
  assert.equal(
    findPrimaryButton(panel.getTree(), 'editor.save').props.disabled,
    true,
    '基准已同步且无未保存修改，保存保持禁用'
  );
});

test('#4d 重载失败显示服务端原因并保留恢复入口，成功后清除', async () => {
  let switchCalls = 0;
  const panel = await mountPanel({
    initialInfo: { content: 'base content', contentHash: 'hash-1' },
    remote: {
      switchGlobalFilename: async () => {
        switchCalls += 1;
        if (switchCalls <= 3) return { ok: false, error: 'disk locked' };
        return {
          ok: true,
          value: makeGlobalInfo({ activeFilename: 'AGENTS.md', content: 'new content', contentHash: 'hash-2' })
        };
      }
    }
  });
  const textarea = () => findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  const editorStatus = () => textOf(statusRegions(panel.getTree()).editor);
  textarea().props.onChange({ target: { value: 'new content' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'editor.save').props.onClick();
  await panel.settle();

  assert.equal(switchCalls, 2, '保存内部刷新 + 自动重试各调用一次');
  assert.ok(findButton(panel.getTree(), 'editor.reload'), '自动重试也失败后必须保留重新加载入口');
  assert.equal(findPrimaryButton(panel.getTree(), 'editor.save').props.disabled, true, '刷新失败期间保存保持锁定');
  assert.ok(editorStatus().includes('disk locked'), '自动重试失败必须显示服务端具体原因');

  findButton(panel.getTree(), 'editor.reload').props.onClick();
  await panel.settle();
  assert.equal(switchCalls, 3);
  assert.ok(editorStatus().includes('disk locked'), '手动重载失败必须显示服务端具体原因并保留恢复入口');
  assert.ok(findButton(panel.getTree(), 'editor.reload'), '失败后重新加载按钮仍在');
  assert.equal(findPrimaryButton(panel.getTree(), 'editor.save').props.disabled, true, '失败后保存仍锁定');

  findButton(panel.getTree(), 'editor.reload').props.onClick();
  await panel.settle();
  assert.equal(switchCalls, 4);
  assert.equal(textarea().props.value, 'new content', '重载成功后显示磁盘新内容');
  assert.equal(findButton(panel.getTree(), 'editor.reload'), undefined, '成功后恢复入口消失');
  assert.ok(!editorStatus().includes('disk locked'), '成功后不得残留旧失败原因');
});

test('#4e 自动重试成功不残留刷新失败提示', async () => {
  let switchCalls = 0;
  const panel = await mountPanel({
    initialInfo: { content: 'base content', contentHash: 'hash-1' },
    remote: {
      switchGlobalFilename: async () => {
        switchCalls += 1;
        if (switchCalls === 1) return { ok: false, error: 'transient' };
        return {
          ok: true,
          value: makeGlobalInfo({ activeFilename: 'AGENTS.md', content: 'new content', contentHash: 'hash-2' })
        };
      }
    }
  });
  const textarea = () => findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  textarea().props.onChange({ target: { value: 'new content' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'editor.save').props.onClick();
  await panel.settle();

  assert.equal(switchCalls, 2, '首次刷新失败后自动重试一次');
  assert.equal(textarea().props.value, 'new content', '自动重试成功后显示刷新内容');
  assert.equal(findButton(panel.getTree(), 'editor.reload'), undefined, '重试成功后重载入口消失');
  assert.equal(findPrimaryButton(panel.getTree(), 'editor.save').props.disabled, true, '无脏且已同步时保存禁用');
  const status = textOf(statusRegions(panel.getTree()).editor);
  assert.ok(
    !status.includes('editor.savedRefreshFailed'),
    `自动重试成功不得残留刷新失败提示，实际: ${JSON.stringify(status)}`
  );
});

test('#4f 配置保存成功但自动刷新失败：配置区保留已保存，编辑器区展示原因', async () => {
  const panel = await mountPanel({
    remote: {
      switchGlobalFilename: async () => ({ ok: false, error: 'rpc down' })
    }
  });
  const prefSelect = findAll(
    panel.getTree(),
    (node) => node.type === 'select' && node.props['aria-label'] === 'pref.title'
  )[0];
  prefSelect.props.onChange({ target: { value: 'claude' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'config.save').props.onClick();
  await panel.settle();

  const regions = statusRegions(panel.getTree());
  assert.ok(textOf(regions.config).includes('toast.saved'), '配置区必须保留配置已保存反馈');
  assert.ok(textOf(regions.editor).includes('rpc down'), '自动刷新失败必须把具体原因写入编辑器区提示');
  assert.ok(textOf(panel.getTree()).includes('rpc down'), '页面必须展示自动刷新失败原因');
});

// ---------------------------------------------------------------------------
// 发现 #3：刷新停在当前页签且并发切换有序
// ---------------------------------------------------------------------------

test('#3b reloadGlobal 停在当前页签：走 switchTo(activeFilename) 而非 getGlobalInfo', async () => {
  const switchCalls = [];
  let infoCalls = 0;
  const panel = await mountPanel({
    remote: {
      getGlobalInfo: async () => {
        infoCalls += 1;
        return { ok: true, value: makeGlobalInfo() };
      },
      switchGlobalFilename: async (payload) => {
        switchCalls.push(payload.target);
        return {
          ok: true,
          value: makeGlobalInfo({ activeFilename: payload.target, content: payload.target + ' content' })
        };
      }
    }
  });
  const originalConfirm = globalThis.confirm;
  globalThis.confirm = () => true;
  try {
    findButton(panel.getTree(), 'CLAUDE.md').props.onClick();
    await panel.settle();
    assert.equal(
      findAll(panel.getTree(), (node) => node.type === 'textarea')[0].props.value,
      'CLAUDE.md content',
      '切换后应显示 CLAUDE.md 的内容'
    );

    const before = infoCalls;
    await panel.face.reloadGlobal();
    await panel.settle();

    assert.equal(infoCalls, before, '刷新不得调用 getGlobalInfo（它按偏好解析，会把页签跳回偏好文件）');
    assert.deepEqual(switchCalls, ['CLAUDE.md', 'CLAUDE.md'], '刷新必须重拉当前页签');
    assert.equal(findButton(panel.getTree(), 'CLAUDE.md').props['aria-pressed'], true, '页签必须仍在 CLAUDE.md');
  } finally {
    globalThis.confirm = originalConfirm;
  }
});

test('#3c 两个切换并发，迟到的旧响应不得覆盖最后发起的页签', async () => {
  const pending = new Map();
  const panel = await mountPanel({
    remote: {
      switchGlobalFilename: (payload) =>
        new Promise((resolve) => {
          pending.set(payload.target, resolve);
        })
    }
  });

  const first = panel.face.switchGlobal('CLAUDE.md');
  const second = panel.face.switchGlobal('AGENTS.md');

  // 后发起的先返回，先发起的迟到：没有序号守卫时旧响应会最后写回 store。
  pending.get('AGENTS.md')({ ok: true, value: makeGlobalInfo({ activeFilename: 'AGENTS.md', content: 'agents content' }) });
  await second;
  pending.get('CLAUDE.md')({ ok: true, value: makeGlobalInfo({ activeFilename: 'CLAUDE.md', content: 'claude content' }) });
  await first;
  await panel.settle();

  assert.equal(panel.face.readGlobal().value.activeFilename, 'AGENTS.md', '最终必须显示最后发起的页签');
  assert.equal(
    findAll(panel.getTree(), (node) => node.type === 'textarea')[0].props.value,
    'agents content',
    '界面不得被迟到响应改回旧文件'
  );
});

// ---------------------------------------------------------------------------
// 发现 #4：加载失败原因必须保留，并给出重试入口
// ---------------------------------------------------------------------------

test('#4b 加载失败显示服务端原因；重试成功后回到可用态', async () => {
  let calls = 0;
  const panel = await mountPanel({
    remote: {
      getGlobalInfo: async () => {
        calls += 1;
        if (calls === 1) return { ok: false, error: 'disk unavailable' };
        return { ok: true, value: makeGlobalInfo() };
      }
    }
  });

  let tree = panel.getTree();
  assert.ok(textOf(tree).includes('state.unavailable'), '失败时必须显示不可用提示');
  assert.ok(textOf(tree).includes('disk unavailable'), '必须显示服务端给出的具体原因');

  const retry = findButton(tree, 'state.retry');
  assert.ok(retry, '存在错误原因时必须渲染重试按钮');

  retry.props.onClick();
  await panel.settle();

  tree = panel.getTree();
  assert.ok(!textOf(tree).includes('state.unavailable'), '重试成功后不得再显示不可用提示');
  assert.equal(findAll(tree, (node) => node.type === 'textarea')[0].props.disabled, false, '重试成功后编辑器必须可用');
});

// ---------------------------------------------------------------------------
// 发现 #5：Remote result codec 的 create 是解析器工厂
// ---------------------------------------------------------------------------

test('#5 Remote 描述符的 result.create 物化出解析器，而不是值恒等', async () => {
  const panel = await mountPanel();
  const descriptors = panel.captured.remote.descriptors;
  assert.equal(descriptors.length, 3);
  // 带参方法必须真的出现在描述符里，否则下面的参数循环是空循环（假绿）。
  assert.ok(
    descriptors.some((descriptor) => (descriptor.parameters ?? []).length > 0),
    '必须至少有一个带参方法参与 codec 校验'
  );
  for (const descriptor of descriptors) {
    assert.equal(typeof descriptor.result.create, 'function', descriptor.id);
    const parser = descriptor.result.create();
    assert.equal(typeof parser.parse, 'function', descriptor.id + ' 的 result.create 必须返回解析器');
    assert.equal(parser.parse('x'), 'x');
    // 网关的 requireStrictCodec 只认 codec.mode === 'strict'：任一参数不满足，
    // 整个 Remote 贡献都会被拒绝，界面上所有远程功能一起消失。
    for (const parameter of descriptor.parameters ?? []) {
      assert.equal(
        parameter.codec?.mode,
        'strict',
        `${descriptor.id} 的参数 ${parameter.name} 必须声明 strict codec`
      );
      assert.equal(
        typeof parameter.codec.create().parse,
        'function',
        `${descriptor.id} 的参数 ${parameter.name} 的 codec.create 必须返回解析器`
      );
    }
  }
});

// ---------------------------------------------------------------------------
// 发现 #6：配置草稿锁定创建时的 revision（并发写入不能被静默覆盖）
// ---------------------------------------------------------------------------

test('#6 配置草稿锁定创建时的 revision，并发修改不被旧草稿静默覆盖', async () => {
  const panel = await mountPanel({
    configSnapshot: {
      status: 'ready',
      writable: true,
      revision: 5,
      value: { globalPreference: 'auto' }
    },
    mutateResult: false
  });

  const readPrefSelect = () =>
    findAll(panel.getTree(), (node) => node.type === 'select' && node.props['aria-label'] === 'pref.title')[0];

  // 建草稿：把全局偏好改成 claude
  readPrefSelect().props.onChange({ target: { value: 'claude' } });
  panel.runtime.flush();

  // 草稿期间服务端 revision 前进（另一个客户端写入了一次）
  panel.setConfigSnapshot({
    status: 'ready',
    writable: true,
    revision: 6,
    value: { globalPreference: 'auto' }
  });
  panel.runtime.flush();

  findPrimaryButton(panel.getTree(), 'config.save').props.onClick();
  await panel.settle();

  assert.equal(panel.mutateCalls.length, 1);
  assert.equal(
    panel.mutateCalls[0].revision,
    5,
    '必须提交草稿创建时的 revision，而不是保存瞬间的 6'
  );

  // 被拒后不得改用最新 revision 重试，也不得清空用户修改
  assert.equal(panel.mutateCalls.length, 1, '被拒后不得自动重试');
  assert.equal(readPrefSelect().props.value, 'claude', '被拒后草稿必须保留');
  assert.ok(textOf(panel.getTree()).includes('config.dirty'), '被拒后必须仍标记未保存修改');
  assert.ok(textOf(panel.getTree()).includes('toast.rejected'), '被拒后必须提示冲突');
});

// ---------------------------------------------------------------------------
// 发现 #0：保存陈旧内容必须被识别，草稿不丢、保存锁定到重新加载
// ---------------------------------------------------------------------------

test('#0 保存冲突：保留草稿、禁用保存并提供重新加载，重载后才更新基准', async () => {
  const switchCalls = [];
  let savedPayload = null;
  const panel = await mountPanel({
    initialInfo: { content: 'base content', contentHash: 'hash-1' },
    remote: {
      saveGlobalContent: async (payload) => {
        savedPayload = payload;
        return { ok: true, value: { ok: false, conflict: true } };
      },
      switchGlobalFilename: async (payload) => {
        switchCalls.push(payload.target);
        return {
          ok: true,
          value: makeGlobalInfo({
            activeFilename: payload.target,
            content: 'other window content',
            contentHash: 'hash-2'
          })
        };
      }
    }
  });

  const textarea = () => findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  textarea().props.onChange({ target: { value: 'my draft' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'editor.save').props.onClick();
  await panel.settle();

  assert.equal(savedPayload.baseHash, 'hash-1', '保存必须回传加载时的内容指纹');

  const status = statusRegions(panel.getTree()).editor;
  assert.equal(textOf(status), 'editor.conflict', '冲突必须有自己的提示，不能混成一般错误');
  assert.equal(textarea().props.value, 'my draft', '冲突后草稿必须保留');
  assert.equal(findPrimaryButton(panel.getTree(), 'editor.save').props.disabled, true, '冲突时保存必须禁用');

  findButton(panel.getTree(), 'editor.reload').props.onClick();
  await panel.settle();
  assert.ok(switchCalls.includes('AGENTS.md'), '重新加载必须重拉当前页签');
  assert.equal(textarea().props.value, 'other window content', '重新加载后基准才更新');
  assert.equal(findButton(panel.getTree(), 'editor.reload'), undefined, '重新加载后冲突入口必须消失');
});

test('#0c 保存配置后的自动刷新不得清空未保存草稿', async () => {
  const panel = await mountPanel({
    configSnapshot: {
      status: 'ready',
      writable: true,
      revision: 2,
      value: { globalPreference: 'auto' }
    },
    initialInfo: { content: 'disk content', contentHash: 'same-hash' },
    remote: {
      // 自动刷新按当前页签重拉：磁盘内容没变，快照指纹也不变。
      switchGlobalFilename: async (payload) => ({
        ok: true,
        value: makeGlobalInfo({ activeFilename: payload.target, content: 'disk content', contentHash: 'same-hash' })
      })
    }
  });

  const textarea = () => findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  textarea().props.onChange({ target: { value: 'UNSAVED DRAFT' } });
  panel.runtime.flush();

  const prefSelect = findAll(
    panel.getTree(),
    (node) => node.type === 'select' && node.props['aria-label'] === 'pref.title'
  )[0];
  prefSelect.props.onChange({ target: { value: 'claude' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'config.save').props.onClick();
  await panel.settle();

  assert.equal(textarea().props.value, 'UNSAVED DRAFT', '保存配置后的自动刷新不得清空未保存草稿');
});

// ---------------------------------------------------------------------------
// 发现 #1：保存配置后立即刷新「引擎是否加载」标注
// ---------------------------------------------------------------------------

test('#1 保存偏好后立即刷新页签的引擎加载标注', async () => {
  let preference = 'auto';
  const switchCalls = [];
  const panel = await mountPanel({
    configSnapshot: {
      status: 'ready',
      writable: true,
      revision: 1,
      value: { globalPreference: 'auto' }
    },
    initialInfo: { activeFilename: 'AGENTS.md', injectedFilenames: ['AGENTS.md'], activeForEngine: true },
    mutateImpl: (ops) => {
      for (const op of ops) {
        if (op.path[0] === 'globalPreference') preference = op.value;
      }
      return true;
    },
    remote: {
      switchGlobalFilename: async (payload) => {
        switchCalls.push(payload.target);
        const injected = preference === 'claude' ? ['CLAUDE.md'] : ['AGENTS.md'];
        return {
          ok: true,
          value: makeGlobalInfo({
            activeFilename: payload.target,
            injectedFilenames: injected,
            activeForEngine: injected.indexOf(payload.target) !== -1
          })
        };
      }
    }
  });

  const agentsTab = () => findButton(panel.getTree(), 'AGENTS.md');
  assert.ok(!textOf(agentsTab()).includes('editor.notInjected'), '保存前 AGENTS.md 是生效文件');

  const prefSelect = findAll(
    panel.getTree(),
    (node) => node.type === 'select' && node.props['aria-label'] === 'pref.title'
  )[0];
  prefSelect.props.onChange({ target: { value: 'claude' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'config.save').props.onClick();
  await panel.settle();

  assert.ok(switchCalls.includes('AGENTS.md'), '保存成功后必须重新拉取当前页签的全局信息');
  assert.ok(
    textOf(agentsTab()).includes('editor.notInjected'),
    '偏好改成 claude 后 AGENTS.md 页签必须立即标为未加载，不得等下次打开面板'
  );
});

// ---------------------------------------------------------------------------
// 发现 #2：配置冲突后锁定旧 revision，重新加载后才能保存
// ---------------------------------------------------------------------------

test('#2 配置冲突后保存禁用；重新加载后用最新 revision 保存', async () => {
  let accept = false;
  const panel = await mountPanel({
    configSnapshot: {
      status: 'ready',
      writable: true,
      revision: 5,
      value: { globalPreference: 'auto' }
    },
    mutateImpl: () => accept
  });

  const prefSelect = () =>
    findAll(panel.getTree(), (node) => node.type === 'select' && node.props['aria-label'] === 'pref.title')[0];
  const saveButton = () => findPrimaryButton(panel.getTree(), 'config.save');

  prefSelect().props.onChange({ target: { value: 'claude' } });
  panel.runtime.flush();
  saveButton().props.onClick();
  await panel.settle();

  assert.equal(panel.mutateCalls.length, 1);
  assert.equal(panel.mutateCalls[0].revision, 5);
  assert.equal(prefSelect().props.value, 'claude', '冲突后草稿必须保留');
  assert.equal(saveButton().props.disabled, true, '旧 revision 必然再失败，保存必须禁用');
  assert.ok(textOf(panel.getTree()).includes('config.conflict'), '必须显示冲突提示');

  // 服务端已是另一个窗口写下的新状态
  panel.setConfigSnapshot({
    status: 'ready',
    writable: true,
    revision: 6,
    value: { globalPreference: 'auto' }
  });
  panel.runtime.flush();

  findButton(panel.getTree(), 'config.reload').props.onClick();
  panel.runtime.flush();
  assert.equal(prefSelect().props.value, 'auto', '重新加载后必须显示服务端最新值');
  assert.ok(!textOf(panel.getTree()).includes('config.conflict'), '重新加载后冲突提示必须消失');
  assert.equal(saveButton().props.disabled, true, '草稿已丢弃，无修改可保存');

  accept = true;
  prefSelect().props.onChange({ target: { value: 'claude' } });
  panel.runtime.flush();
  assert.equal(saveButton().props.disabled, false);
  saveButton().props.onClick();
  await panel.settle();

  assert.equal(panel.mutateCalls.length, 2, '冲突后不得自动重试，只允许用户重载后手动保存');
  assert.equal(panel.mutateCalls[1].revision, 6, '重新加载后的草稿必须使用最新 revision');
});

// ---------------------------------------------------------------------------
// 发现 #5：保存失败必须保留服务端错误原因
// ---------------------------------------------------------------------------

test('#5 saveGlobal 失败时提示保留服务端错误原因', async () => {
  const panel = await mountPanel({
    remote: {
      saveGlobalContent: async () => ({ ok: false, error: 'permission denied' })
    }
  });

  const textarea = findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  textarea.props.onChange({ target: { value: 'new content' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'editor.save').props.onClick();
  await panel.settle();

  const status = statusRegions(panel.getTree()).editor;
  assert.ok(status, '保存失败必须有状态提示');
  assert.ok(
    textOf(status).includes('permission denied'),
    '必须展示服务端返回的错误原因，而不是硬编码英文'
  );
});

// ---------------------------------------------------------------------------
// 发现 #2：四层同时 truncate 时字节输入框可访问名必须互不相同
// ---------------------------------------------------------------------------

test('#2b 四层同时 truncate：四个字节输入框的可访问名互不相同', async () => {
  const panel = await mountPanel({
    configSnapshot: {
      status: 'ready',
      writable: true,
      revision: 1,
      value: {
        globalPreference: 'auto',
        globalPolicy: { mode: 'truncate', maxBytes: 131072 },
        projectClaudePolicy: { mode: 'truncate', maxBytes: 65536 },
        projectAgentsPolicy: { mode: 'truncate', maxBytes: 65536 },
        subdirectoriesPolicy: { mode: 'truncate', maxBytes: 32768 }
      }
    }
  });

  const inputs = findAll(panel.getTree(), (node) => node.type === 'input' && node.props.type === 'number');
  assert.equal(inputs.length, 4, '四层 truncate 时应渲染四个字节输入框');
  const names = inputs.map((node) => node.props['aria-label']);
  assert.equal(new Set(names).size, 4, '四个字节输入框的可访问名必须互不相同，读屏才能区分层');
  for (const layer of ['globalPolicy', 'projectClaudePolicy', 'projectAgentsPolicy', 'subdirectoriesPolicy']) {
    assert.ok(names.includes('policy.' + layer + '.title policy.bytes'), layer + ' 的可访问名必须带层标题');
  }
});

// ---------------------------------------------------------------------------
// 发现 #6：自绘控件与官方控件的视觉 token 对齐
// ---------------------------------------------------------------------------

test('#6 自绘 select/input/textarea 使用官方控件的描边、底色、圆角与字体 token', () => {
  const text = fs.readFileSync(path.join(root, 'lib', 'client.js'), 'utf-8');

  // 按样式对象的键切块再逐块断言：全文子串计数无法证明 token 用在对应控件上
  // （select 重复一遍 border-l4、textarea 一处都没有时，总数仍然是 3）。
  const styleBlockOf = (key) => {
    const match = text.match(new RegExp('\\n\\s*' + key + ': \\{([\\s\\S]*?)\\n\\s*\\}'));
    assert.ok(match, 'lib/client.js 缺少样式键 ' + key);
    return match[1];
  };

  const blocks = {
    select: styleBlockOf('select'),
    input: styleBlockOf('input'),
    textarea: styleBlockOf('textarea')
  };

  // 锚点：证明切出来的块确实是那个控件，而不是相邻块或空串。
  assert.ok(blocks.select.includes('padding: "4px 8px"'), 'select 块内容不对');
  assert.ok(blocks.input.includes('width: "96px"'), 'input 块内容不对');
  assert.ok(blocks.textarea.includes('resize: "vertical"'), 'textarea 块内容不对');

  for (const [key, block] of Object.entries(blocks)) {
    assert.ok(block.includes('var(--dsw-alias-border-l4)'), key + ' 必须使用官方的 0.5px border-l4');
    assert.ok(block.includes('var(--dsw-alias-bg-layer-3)'), key + ' 必须使用 bg-layer-3');
    assert.ok(block.includes('var(--dsw-radius-md)'), key + ' 必须使用 radius-md');
  }

  for (const key of ['select', 'input']) {
    assert.ok(blocks[key].includes('font: "inherit"'), key + ' 必须继承字体');
  }
  assert.ok(
    blocks.textarea.includes('fontFamily: "var(--ds-font-family-code, monospace)"'),
    'textarea 必须使用代码字体变量'
  );
});

// ---------------------------------------------------------------------------
// 新增文案必须在两份字典里都存在
// ---------------------------------------------------------------------------

test('新增界面文案在 zh / en 两份字典里都存在', () => {
  for (const file of ['locale/zh.json', 'locale/en.json']) {
    const dict = JSON.parse(fs.readFileSync(path.join(root, file), 'utf-8'));
    for (const key of [
      'state.unavailable',
      'state.retry',
      'editor.savedRefreshFailed',
      'editor.saveFailed',
      'editor.switchFailed',
      'editor.reloadFailed',
      'editor.unreadable'
    ]) {
      assert.equal(typeof dict[key], 'string', file + ' 缺少 ' + key);
    }
    // 不可读的原因不止超限：目录、打开失败、非法 UTF-8 都返回 undefined，
    // 文案若只说「超过 1 MiB」会把用户指向错误的排查方向。
    assert.doesNotMatch(
      dict['editor.unreadable'],
      /1\s*MiB/i,
      file + ' 的 editor.unreadable 不得只归因于 1 MiB 上限'
    );
  }
});

// ---------------------------------------------------------------------------
// 发现 #0：不可读文件不得按空文件编辑
// ---------------------------------------------------------------------------

test('#0b 切到不可读文件：textarea 与保存禁用，草稿不被空内容覆盖', async () => {
  const panel = await mountPanel({
    remote: {
      switchGlobalFilename: async () => ({
        ok: true,
        value: makeGlobalInfo({
          activeFilename: 'CLAUDE.md',
          readable: false,
          content: '',
          sizeBytes: 1048577
        })
      })
    }
  });
  const originalConfirm = globalThis.confirm;
  globalThis.confirm = () => true;
  try {
    const textarea = findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
    textarea.props.onChange({ target: { value: 'my unsaved draft' } });
    panel.runtime.flush();

    findButton(panel.getTree(), 'CLAUDE.md').props.onClick();
    await panel.settle();

    const after = findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
    assert.equal(after.props.value, 'my unsaved draft', '不可读时不得用空内容覆盖草稿');
    assert.equal(after.props.disabled, true, '不可读时 textarea 必须禁用');
    assert.equal(findPrimaryButton(panel.getTree(), 'editor.save').props.disabled, true, '不可读时保存必须禁用');
    assert.ok(textOf(panel.getTree()).includes('editor.unreadable'), '必须提示不可读原因');
  } finally {
    globalThis.confirm = originalConfirm;
  }
});

// ---------------------------------------------------------------------------
// 发现 #5：切换页签失败不得摧毁编辑器
// ---------------------------------------------------------------------------

test('#5c 切换页签失败不摧毁编辑器：草稿保留、可重试且重试成功', async () => {
  let calls = 0;
  const panel = await mountPanel({
    remote: {
      switchGlobalFilename: async (payload) => {
        calls += 1;
        if (calls === 2) throw new Error('transient rpc failure');
        return {
          ok: true,
          value: makeGlobalInfo({
            activeFilename: payload.target,
            content: payload.target === 'CLAUDE.md' ? 'claude content' : 'agents content'
          })
        };
      }
    }
  });
  const originalConfirm = globalThis.confirm;
  globalThis.confirm = () => true;
  try {
    // 第一次切换成功：AGENTS.md -> CLAUDE.md
    findButton(panel.getTree(), 'CLAUDE.md').props.onClick();
    await panel.settle();

    const textarea = findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
    textarea.props.onChange({ target: { value: 'draft kept' } });
    panel.runtime.flush();

    // 第二次切换失败：不得把编辑器打成 unavailable，草稿必须保留
    findButton(panel.getTree(), 'AGENTS.md').props.onClick();
    await panel.settle();
    const afterFailure = findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
    assert.equal(afterFailure.props.disabled, false, '瞬时失败不得禁用编辑器');
    assert.equal(afterFailure.props.value, 'draft kept', '失败不得清空草稿');

    // 第三次切换成功：用户可以直接重试
    findButton(panel.getTree(), 'AGENTS.md').props.onClick();
    await panel.settle();
    assert.equal(calls, 3, '重试必须真正发出第三次请求');
    assert.equal(
      findAll(panel.getTree(), (node) => node.type === 'textarea')[0].props.value,
      'agents content',
      '重试成功后显示新文件内容'
    );
  } finally {
    globalThis.confirm = originalConfirm;
  }
});

// ---------------------------------------------------------------------------
// 第 34 轮：冲突解除、自动刷新不覆盖草稿、live region 常驻
// ---------------------------------------------------------------------------

test('#0d 冲突后重载到与加载时相同的内容：解除冲突锁定但保留草稿', async () => {
  const panel = await mountPanel({
    initialInfo: { content: 'base content', contentHash: 'hash-1' },
    remote: {
      saveGlobalContent: async () => ({ ok: true, value: { ok: false, conflict: true } }),
      // 另一个窗口改过磁盘后又改回与加载时完全相同的内容：快照指纹不变
      switchGlobalFilename: async (payload) => ({
        ok: true,
        value: makeGlobalInfo({ activeFilename: payload.target, content: 'base content', contentHash: 'hash-1' })
      })
    }
  });

  const textarea = () => findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  textarea().props.onChange({ target: { value: 'my draft' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'editor.save').props.onClick();
  await panel.settle();
  assert.equal(findPrimaryButton(panel.getTree(), 'editor.save').props.disabled, true, '保存冲突后必须锁定');

  // 自动刷新路径（不是用户点「重新加载」）：磁盘内容已回到加载时版本
  await panel.face.reloadGlobal();
  await panel.settle();

  assert.equal(textarea().props.value, 'my draft', '冲突解除不得顺手覆盖未保存草稿');
  assert.equal(
    findPrimaryButton(panel.getTree(), 'editor.save').props.disabled,
    false,
    '磁盘回到加载时版本，冲突事实上已解决，保存必须解禁'
  );
  assert.equal(findButton(panel.getTree(), 'editor.reload'), undefined, '冲突入口必须消失');
});

test('#0e 冲突期间再次刷新到同一外部快照：不得静默解除冲突；磁盘回到父版本才解禁', async () => {
  let disk = { content: 'external content', contentHash: 'hash-2' };
  const panel = await mountPanel({
    initialInfo: { content: 'base content', contentHash: 'hash-1' },
    remote: {
      switchGlobalFilename: async (payload) => ({
        ok: true,
        value: makeGlobalInfo({ activeFilename: payload.target, content: disk.content, contentHash: disk.contentHash })
      })
    }
  });

  const textarea = () => findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  textarea().props.onChange({ target: { value: 'my draft' } });
  panel.runtime.flush();

  // 另一个窗口改了磁盘：自动刷新发现外部变化，保留草稿并转冲突，
  // 此时 base/baseHash 已被推进到外部快照。
  await panel.face.reloadGlobal();
  await panel.settle();
  assert.equal(findPrimaryButton(panel.getTree(), 'editor.save').props.disabled, true, '外部变化后必须锁定保存');
  assert.ok(findButton(panel.getTree(), 'editor.reload'), '必须提供重新加载入口');
  assert.equal(
    textOf(statusRegions(panel.getTree()).editor),
    'editor.conflict',
    '自动转冲突后编辑器常驻 status 必须显示冲突文案'
  );

  // 再次刷新仍返回同一个外部快照：磁盘没有回到草稿的父版本，冲突依旧。
  // 无条件解禁会让保存拿与磁盘一致的 baseHash 提交，覆盖另一个窗口的写入。
  await panel.face.reloadGlobal();
  await panel.settle();
  assert.equal(
    findPrimaryButton(panel.getTree(), 'editor.save').props.disabled,
    true,
    '同一外部快照再次到达不得解除冲突锁定'
  );
  assert.ok(findButton(panel.getTree(), 'editor.reload'), '冲突入口必须仍在');
  assert.equal(textarea().props.value, 'my draft', '不得覆盖未保存草稿');

  // 磁盘真正回到草稿所基于的版本：下一次刷新更新基准，再下一次同一快照解禁。
  disk = { content: 'base content', contentHash: 'hash-1' };
  await panel.face.reloadGlobal();
  await panel.settle();
  await panel.face.reloadGlobal();
  await panel.settle();
  assert.equal(
    findPrimaryButton(panel.getTree(), 'editor.save').props.disabled,
    false,
    '磁盘回到父版本后冲突事实上已解决，保存必须解禁'
  );
  assert.equal(findButton(panel.getTree(), 'editor.reload'), undefined, '冲突入口必须消失');
  assert.equal(textarea().props.value, 'my draft', '解禁不得顺手覆盖未保存草稿');
  assert.ok(
    !textOf(statusRegions(panel.getTree()).editor).includes('editor.conflict'),
    '磁盘回到父版本解除冲突后旧冲突提示必须清除'
  );
});

test('#1d 自动刷新遇到外部内容变化：保留未保存草稿并转为冲突，不静默覆盖', async () => {
  const panel = await mountPanel({
    initialInfo: { content: 'base content', contentHash: 'hash-1' },
    remote: {
      switchGlobalFilename: async (payload) => ({
        ok: true,
        value: makeGlobalInfo({ activeFilename: payload.target, content: 'external content', contentHash: 'hash-2' })
      })
    }
  });

  const textarea = () => findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  textarea().props.onChange({ target: { value: 'UNSAVED DRAFT' } });
  panel.runtime.flush();

  // 保存配置成功后的自动刷新：磁盘在此期间被其它窗口改过
  const prefSelect = findAll(
    panel.getTree(),
    (node) => node.type === 'select' && node.props['aria-label'] === 'pref.title'
  )[0];
  prefSelect.props.onChange({ target: { value: 'claude' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'config.save').props.onClick();
  await panel.settle();

  assert.equal(textarea().props.value, 'UNSAVED DRAFT', '外部变化不得静默覆盖未保存草稿');
  assert.equal(
    findPrimaryButton(panel.getTree(), 'editor.save').props.disabled,
    true,
    '草稿与磁盘不一致时必须转冲突并锁定保存'
  );
  assert.ok(findButton(panel.getTree(), 'editor.reload'), '必须提供重新加载入口');
  assert.ok(
    textOf(statusRegions(panel.getTree()).editor).includes('editor.conflict'),
    '外部变化自动转冲突必须在编辑器区出现明确冲突文案'
  );
});

test('#1e 冲突时点「重新加载」：磁盘回到同一快照也要覆盖草稿并清冲突', async () => {
  const panel = await mountPanel({
    initialInfo: { content: 'base content', contentHash: 'hash-1' },
    remote: {
      saveGlobalContent: async () => ({ ok: true, value: { ok: false, conflict: true } }),
      switchGlobalFilename: async (payload) => ({
        ok: true,
        value: makeGlobalInfo({ activeFilename: payload.target, content: 'base content', contentHash: 'hash-1' })
      })
    }
  });

  const textarea = () => findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  textarea().props.onChange({ target: { value: 'my draft' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'editor.save').props.onClick();
  await panel.settle();
  assert.ok(findButton(panel.getTree(), 'editor.reload'), '冲突时必须出现重新加载入口');

  findButton(panel.getTree(), 'editor.reload').props.onClick();
  await panel.settle();

  assert.equal(textarea().props.value, 'base content', '用户主动重载必须放弃草稿、显示磁盘内容');
  assert.equal(findButton(panel.getTree(), 'editor.reload'), undefined, '冲突入口必须消失');
});

test('#1f 保存成功后刷新返回外部新内容：不覆盖刚保存的草稿，转冲突', async () => {
  const panel = await mountPanel({
    initialInfo: { content: 'base content', contentHash: 'hash-1' },
    remote: {
      saveGlobalContent: async () => ({ ok: true, value: { ok: true } }),
      // 保存成功后的内部刷新：磁盘已经是另一个窗口的内容
      switchGlobalFilename: async (payload) => ({
        ok: true,
        value: makeGlobalInfo({ activeFilename: payload.target, content: 'external after save', contentHash: 'hash-3' })
      })
    }
  });

  const textarea = () => findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  textarea().props.onChange({ target: { value: 'my saved content' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'editor.save').props.onClick();
  await panel.settle();

  assert.equal(textarea().props.value, 'my saved content', '刷新看到外部内容时不得丢掉用户刚保存的草稿');
  assert.equal(
    findPrimaryButton(panel.getTree(), 'editor.save').props.disabled,
    true,
    '必须转冲突并锁定保存'
  );
  assert.ok(findButton(panel.getTree(), 'editor.reload'), '必须提供重新加载入口');
});

test('#2c live region 常驻：无反馈时也存在，内容变化才能被读屏播报', async () => {
  const panel = await mountPanel({
    remote: { saveGlobalContent: async () => ({ ok: false, error: 'boom' }) }
  });

  // 配置区与编辑器区各有自己的 live region：树顺序上配置区在前、编辑器区在后。
  const statusOf = () => statusRegions(panel.getTree());
  assert.equal(statusOf().all.length, 2, '两个 live region 必须在内容变化前就存在于无障碍树');
  assert.equal(panel.getTree().props['aria-busy'], undefined, 'ready 后 aria-busy 必须移除');
  assert.equal(textOf(statusOf().config), '', '无反馈时配置区 live region 为空文本');
  assert.equal(textOf(statusOf().editor), '', '无反馈时编辑器 live region 为空文本');
  assert.ok(
    statusOf().all.every((node) => node.props['aria-live'] === 'polite'),
    '都必须是礼貌播报的 live region'
  );

  const textarea = findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  textarea.props.onChange({ target: { value: 'x' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'editor.save').props.onClick();
  await panel.settle();

  assert.equal(statusOf().all.length, 2, '播报时仍是常驻区域，而不是随文案新插入的元素');
  assert.equal(textOf(statusOf().config), '', '文件保存的反馈不得混入配置区 live region');
  assert.ok(textOf(statusOf().editor).includes('boom'), '失败原因必须进入编辑器 live region');
});

test('#3 配置保存的反馈在配置区 live region：不混入编辑器，切换页签也不被清掉', async () => {
  let mutateImpl = () => false;
  const panel = await mountPanel({
    configSnapshot: {
      status: 'ready',
      writable: true,
      revision: 1,
      value: { globalPreference: 'auto' }
    },
    mutateImpl: (ops, revision) => mutateImpl(ops, revision)
  });

  const statusOf = () => statusRegions(panel.getTree());
  const prefSelect = () =>
    findAll(panel.getTree(), (node) => node.type === 'select' && node.props['aria-label'] === 'pref.title')[0];

  // 分支一：保存被宿主拒绝（revision 冲突）。
  prefSelect().props.onChange({ target: { value: 'claude' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'config.save').props.onClick();
  await panel.settle();

  assert.ok(textOf(statusOf().config).includes('toast.rejected'), '配置保存被拒必须进入配置区 live region');
  assert.equal(textOf(statusOf().editor), '', '配置保存的反馈不得混入编辑器 live region');

  // 切到另一份文件：编辑器区会重置提示，配置区的反馈必须保留。
  findButton(panel.getTree(), 'CLAUDE.md').props.onClick();
  await panel.settle();
  assert.ok(textOf(statusOf().config).includes('toast.rejected'), '切换页签不得清掉配置区提示');

  // 分支二：RPC 抛错。先经配置区的「重新加载」丢弃过期草稿，再重新编辑。
  findButton(panel.getTree(), 'config.reload').props.onClick();
  panel.runtime.flush();
  mutateImpl = () => {
    throw new Error('rpc down');
  };
  prefSelect().props.onChange({ target: { value: 'agents' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'config.save').props.onClick();
  await panel.settle();

  assert.ok(textOf(statusOf().config).includes('editor.error'), 'RPC 失败原因必须进入配置区 live region');
  assert.equal(textOf(statusOf().editor), '', 'RPC 失败也不得混入编辑器 live region');
});

test('#3e 无改值的失焦与选回原值不创建隐藏草稿，不导致旧 revision 误冲突', async () => {
  const initialValue = {
    globalPreference: 'auto',
    globalPolicy: { mode: 'unlimited', maxBytes: 8192 },
    projectClaudePolicy: { mode: 'unlimited', maxBytes: 8192 },
    projectAgentsPolicy: { mode: 'truncate', maxBytes: 8192 },
    subdirectoriesPolicy: { mode: 'truncate', maxBytes: 8192 }
  };
  const panel = await mountPanel({
    configSnapshot: { status: 'ready', writable: true, revision: 5, value: initialValue }
  });
  const numberInput = () =>
    findAll(
      panel.getTree(),
      (node) =>
        node.type === 'input' &&
        node.props.type === 'number' &&
        node.props['aria-label'] === 'policy.projectAgentsPolicy.title policy.bytes'
    )[0];
  assert.equal(numberInput().props.value, '8192');
  // 只失焦、不调用 onChange、值不变。
  numberInput().props.onBlur();
  panel.runtime.flush();
  assert.ok(!textOf(panel.getTree()).includes('config.dirty'), '仅失焦不改值不得出现配置脏标记');
  assert.equal(findButton(panel.getTree(), 'config.reset'), undefined, '仅失焦不改值不得出现放弃修改按钮');

  // 外部推进 revision 6 并改偏好：不得把无改值的旧版本误显示成脏。
  panel.setConfigSnapshot({
    status: 'ready',
    writable: true,
    revision: 6,
    value: { ...initialValue, globalPreference: 'claude' }
  });
  panel.runtime.flush();
  assert.ok(!textOf(panel.getTree()).includes('config.dirty'), '无改值失焦后外部推进 revision 不得出现脏');
  assert.equal(findButton(panel.getTree(), 'config.reset'), undefined);
  assert.equal(findPrimaryButton(panel.getTree(), 'config.save').props.disabled, true);

  // 之后真实编辑保存：必须使用最新 revision 6，不得夹带旧 globalPreference 草稿。
  const subSelect = findAll(
    panel.getTree(),
    (node) => node.type === 'select' && node.props['aria-label'] === 'policy.subdirectoriesPolicy.title'
  )[0];
  subSelect.props.onChange({ target: { value: 'disabled' } });
  panel.runtime.flush();
  assert.ok(textOf(panel.getTree()).includes('config.dirty'), '真实编辑后必须显示未保存配置修改');
  findPrimaryButton(panel.getTree(), 'config.save').props.onClick();
  await panel.settle();
  assert.equal(panel.mutateCalls.length, 1);
  assert.equal(panel.mutateCalls[0].revision, 6, '真实编辑后的草稿必须携带最新 revision 6');
  assert.ok(
    !panel.mutateCalls[0].ops.some((op) => op.path[0] === 'globalPreference'),
    '不得夹带旧 globalPreference 草稿把外部修改改回旧值'
  );
  assert.ok(
    panel.mutateCalls[0].ops.some(
      (op) => op.path[0] === 'subdirectoriesPolicy' && op.value.mode === 'disabled'
    )
  );
  assert.ok(textOf(statusRegions(panel.getTree()).config).includes('toast.saved'));
  assert.ok(!textOf(panel.getTree()).includes('config.conflict'));
});

test('#3f 偏好选回原值自动清草稿，外部推进 revision 后真实编辑用新 revision 保存', async () => {
  const initialValue = {
    globalPreference: 'auto',
    globalPolicy: { mode: 'unlimited', maxBytes: 8192 },
    projectClaudePolicy: { mode: 'unlimited', maxBytes: 8192 },
    projectAgentsPolicy: { mode: 'unlimited', maxBytes: 8192 },
    subdirectoriesPolicy: { mode: 'unlimited', maxBytes: 8192 }
  };
  const panel = await mountPanel({
    configSnapshot: { status: 'ready', writable: true, revision: 5, value: initialValue }
  });
  const prefSelect = () =>
    findAll(
      panel.getTree(),
      (node) => node.type === 'select' && node.props['aria-label'] === 'pref.title'
    )[0];
  prefSelect().props.onChange({ target: { value: 'claude' } });
  panel.runtime.flush();
  prefSelect().props.onChange({ target: { value: 'auto' } });
  panel.runtime.flush();
  assert.ok(!textOf(panel.getTree()).includes('config.dirty'), '偏好选回原值不得留下隐藏草稿');

  panel.setConfigSnapshot({
    status: 'ready',
    writable: true,
    revision: 6,
    value: {
      ...initialValue,
      globalPreference: 'agents',
      globalPolicy: { mode: 'disabled', maxBytes: 8192 }
    }
  });
  panel.runtime.flush();
  assert.ok(!textOf(panel.getTree()).includes('config.dirty'), '选回原值后外部推进不得出现配置脏');
  assert.equal(findButton(panel.getTree(), 'config.reset'), undefined);
  assert.equal(findPrimaryButton(panel.getTree(), 'config.save').props.disabled, true);

  const globalPolicySelect = findAll(
    panel.getTree(),
    (node) => node.type === 'select' && node.props['aria-label'] === 'policy.globalPolicy.title'
  )[0];
  globalPolicySelect.props.onChange({ target: { value: 'truncate' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'config.save').props.onClick();
  await panel.settle();
  assert.equal(panel.mutateCalls.length, 1);
  assert.equal(panel.mutateCalls[0].revision, 6, '真实编辑必须携带外部推进后的 revision 6');
  assert.ok(!panel.mutateCalls[0].ops.some((op) => op.path[0] === 'globalPreference'));
  assert.ok(panel.mutateCalls[0].ops.some((op) => op.path[0] === 'globalPolicy'));
});
