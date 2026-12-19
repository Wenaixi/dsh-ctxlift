import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 设置面板的行为门禁。
 *
 * lib/client.js 由 scripts/build-client.mjs 生成，面板是其中的内部组件，不单独导出。
 * 这里把真实产物跑起来：用最小 React hooks 运行时执行 factory，通过 apply() 的
 * slots.register 捕获面板组件与注入面，再像宿主一样把 store 包装成 hook 传进 props。
 * 断言只针对「用户能看到/能操作到什么」，不针对实现细节。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
        effectSlots[index] = { deps };
        queuedEffects.push(fn);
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
      for (const fn of queuedEffects) fn();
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
  assert.equal(input.props['aria-label'], 'policy.bytes', '字节上限输入必须有可访问名称');

  const textarea = findAll(tree, (node) => node.type === 'textarea')[0];
  assert.equal(textarea.props['aria-label'], 'editor.title', '文本域必须有可访问名称');

  const agentsTab = findButton(tree, 'AGENTS.md');
  const claudeTab = findButton(tree, 'CLAUDE.md');
  assert.equal(agentsTab.props['aria-pressed'], true, '当前页签必须 aria-pressed=true');
  assert.equal(claudeTab.props['aria-pressed'], false, '非当前页签必须 aria-pressed=false');

  // 两条告警段落：引擎未加载当前页签 + 配置只读
  const alerts = findAll(tree, (node) => node.props && node.props.role === 'alert');
  assert.equal(alerts.length, 2, '两条告警段落都必须是 role=alert');

  // 保存反馈是异步的：必须有 role=status 才有资格被读屏播报
  textarea.props.onChange({ target: { value: 'changed' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'editor.save').props.onClick();
  await panel.settle();
  const status = findAll(panel.getTree(), (node) => node.props && node.props.role === 'status');
  assert.equal(status.length, 1, '保存反馈必须带 role=status');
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

  // RPC 还没返回，此时不该有结论性提示
  assert.equal(findAll(panel.getTree(), (node) => node.props && node.props.role === 'status').length, 0);

  refresh.resolve({
    ok: true,
    value: makeGlobalInfo({ injectedFilenames: ['AGENTS.md'], activeForEngine: true })
  });
  await panel.settle();

  const status = findAll(panel.getTree(), (node) => node.props && node.props.role === 'status')[0];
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
  assert.equal(findPrimaryButton(tree, 'editor.save').props.disabled, true, 'loading 时保存按钮必须禁用');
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

// ---------------------------------------------------------------------------
// 发现 #4：写盘成功但刷新失败，不能报成保存失败
// ---------------------------------------------------------------------------

test('#4 写盘成功但 switchTo 失败：提示刷新失败并主动重新拉取', async () => {
  const panel = await mountPanel({
    remote: {
      switchGlobalFilename: async () => ({ ok: false })
    }
  });
  const before = panel.infoCalls;

  const textarea = findAll(panel.getTree(), (node) => node.type === 'textarea')[0];
  textarea.props.onChange({ target: { value: 'new content' } });
  panel.runtime.flush();
  findPrimaryButton(panel.getTree(), 'editor.save').props.onClick();
  await panel.settle();

  const status = findAll(panel.getTree(), (node) => node.props && node.props.role === 'status')[0];
  assert.ok(status, '必须有状态提示');
  assert.equal(textOf(status), 'editor.savedRefreshFailed', '不得报成保存失败');
  assert.ok(panel.infoCalls > before, '刷新失败后必须调用 reloadGlobal 重新拉取');
});

// ---------------------------------------------------------------------------
// 发现 #5：Remote result codec 的 create 是解析器工厂
// ---------------------------------------------------------------------------

test('#5 Remote 描述符的 result.create 物化出解析器，而不是值恒等', async () => {
  const panel = await mountPanel();
  const descriptors = panel.captured.remote.descriptors;
  assert.equal(descriptors.length, 3);
  for (const descriptor of descriptors) {
    assert.equal(typeof descriptor.result.create, 'function', descriptor.id);
    const parser = descriptor.result.create();
    assert.equal(typeof parser.parse, 'function', descriptor.id + ' 的 result.create 必须返回解析器');
    assert.equal(parser.parse('x'), 'x');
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

  const status = findAll(panel.getTree(), (node) => node.props && node.props.role === 'status')[0];
  assert.ok(status, '保存失败必须有状态提示');
  assert.ok(
    textOf(status).includes('permission denied'),
    '必须展示服务端返回的错误原因，而不是硬编码英文'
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
      'editor.savedRefreshFailed',
      'editor.saveFailed',
      'editor.switchFailed'
    ]) {
      assert.equal(typeof dict[key], 'string', file + ' 缺少 ' + key);
    }
  }
});
