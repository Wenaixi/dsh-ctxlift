import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 客户端 apply 的生命周期契约（lib/client.js 由 scripts/build-client.mjs 生成）。
 *
 * 背景：apply 是 async 的，$mount 是它唯一的异步窗口。如果 effect 登记在 await
 * 之后，卸载恰好落在窗口内时，fiber 已进入卸载态（cordis 的 state 5），新建
 * effect 直接抛 INACTIVE_EFFECT，remote 贡献则永远泄漏——因为 mounted 只在
 * await 之后才被赋值。官方 mountImport 的写法是 await unmountRemote()，即卸载
 * 必须等挂载完成。这里用最小 require 桩执行真实产物来锁死这三条语义。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 最小 require 桩：只提供产物真正 require 的两个包。 */
function loadClient() {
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
    if (id === 'react') return { createElement: () => null };
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Button: () => null };
    throw new Error('unexpected require: ' + id);
  };
  return factory(requireStub);
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * 忠实复刻 cordis 的 effect 语义（cordis/lib/index.js:487-489）：
 * effect 立即执行工厂并收集 disposer；fiber 进入卸载态后新建 effect 抛
 * INACTIVE_EFFECT。卸载由用例显式触发，disposer 的返回值原样交给调用方等待。
 */
function makeCtx() {
  const effects = [];
  let inactive = false;
  // 假 ConfigForm 的契约：getSnapshot 返回稳定引用、subscribe 返回取消函数。
  // 这是「测试替身」自身的性质，其它客户端用例会隐式消费它；不单独设用例，
  // 因为那只会验证替身自己，产品任何改动都不会让它变红。
  const snapshot = {};
  const listeners = new Set();
  const configForm = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    mutate: async () => ({})
  };
  const ctx = {
    logger: { warn() {} },
    get: () => undefined,
    locale: {
      register: () => () => {},
      bind: () => (key) => key
    },
    configForms: {
      get: () => configForm,
      whileServed: (namespaces, fn) => fn()
    },
    slots: {
      inject: (name, fn) => fn(),
      register: () => () => {}
    },
    effect(runner, label) {
      if (inactive) {
        const error = new Error('cannot create effect on inactive context');
        error.code = 'INACTIVE_EFFECT';
        throw error;
      }
      effects.push({ label, dispose: runner() });
      return () => {};
    }
  };
  return {
    ctx,
    effects,
    unload() {
      inactive = true;
      return effects.map((item) => item.dispose());
    }
  };
}

test('客户端 apply 先登记 effect 再 await $mount；卸载 disposer 等挂载完成后才撤销', async () => {
  const client = loadClient();
  const { ctx, effects, unload } = makeCtx();
  const gate = deferred();
  let unmounted = false;
  ctx.remote = {
    $mount: () => gate.promise.then(() => () => { unmounted = true; })
  };

  const applying = client.apply(ctx);
  const applyingSettled = applying.catch(() => {});
  // 修复前 apply 卡在 await $mount，effect 一个都还没登记
  assert.deepEqual(
    effects.map((item) => item.label),
    [
      'dsh-ctxlift: remote contribution',
      'dsh-ctxlift: dictionaries',
      'dsh-ctxlift: locale binding'
    ],
    '挂载未落定前必须已登记 mount / 字典 / locale 三个 effect'
  );

  // 卸载发生在 await 窗口内：此时 mount 仍未落定
  const [mountDisposer] = unload();
  assert.equal(typeof mountDisposer?.then, 'function', 'mount disposer 必须返回 Promise');
  let settled = false;
  mountDisposer.then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false, 'mount 未完成前 disposer 不得提前结算');

  // 放行挂载：disposer 必须等挂载完成后才撤销贡献
  gate.resolve();
  await mountDisposer;
  assert.equal(unmounted, true, '挂载完成后 disposer 必须撤销 remote 贡献');

  // 忠实语义下，await 之后的续体撞 INACTIVE_EFFECT，不会再新建 effect
  await applyingSettled;
  assert.equal(effects.length, 3, '卸载后不得再登记新 effect');
});

test('挂载窗口内卸载（fiber.uid 置空）后 apply 安静收尾，不再新建 effect', async () => {
  const client = loadClient();
  const { ctx, effects, unload } = makeCtx();
  // 真实宿主里 ctx.fiber 一定存在；卸载后 uid 变为 null。
  ctx.fiber = { uid: 1 };
  const gate = deferred();
  ctx.remote = { $mount: () => gate.promise.then(() => () => {}) };

  const applying = client.apply(ctx);
  unload();
  ctx.fiber.uid = null;
  gate.resolve();

  // 修复前：await 之后直接 ctx.effect(...)，在已卸载 fiber 上抛 INACTIVE_EFFECT。
  await applying;
  assert.equal(effects.length, 3, '卸载后不得再登记新 effect');
});

test('客户端产物与构建脚本不再保留模块级 localeCtx 绑定', () => {
  for (const file of ['scripts/build-client.mjs', 'lib/client.js']) {
    const text = fs.readFileSync(path.join(root, file), 'utf-8');
    assert.ok(!text.includes('localeCtx'), file + ' 不得再出现 localeCtx');
  }
});
