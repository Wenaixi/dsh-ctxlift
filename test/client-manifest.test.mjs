import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 客户端 inject 声明门禁。
 *
 * lib/client.js 的 exports.inject 里出现的每个服务，其提供方包必须在
 * package.json 的 dsh.client.inject 中声明。缺声明时宿主会收窄模块表，
 * 整个 client factory 加载失败、配置面板静默消失（本仓点名的 A-27 形态，
 * 历史上在 ponytail / superpower / prompt-history 三处复现过）。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 服务名 -> 提供方包（以官方宿主源码为准，不凭记忆）。 */
const SERVICE_PROVIDERS = {
  remote: '@deepseek-ai/dsh-api-remotes',
  configForms: '@deepseek-ai/dsh-client-ui-plugin-manager',
  locale: '@deepseek-ai/dsh-client-locale',
  // slots 服务由 @deepseek-ai/dsh-client-ui-renderer 提供
  // （packages/client/ui-renderer/src/client/registry.ts 的 super(ctx, 'slots')），
  // 不是 seed 包 ui-slots。历史上映射到 ui-slots 并 continue，导致真实提供者永不被检查。
  slots: '@deepseek-ai/dsh-client-ui-renderer'
};

/**
 * 平台常驻模块：由 dsh-web-frontend 的静态模块表直接提供，永远可用、不需要 graph row。
 * 官方清单是 packages/client/web/src/platform.ts 的 PLATFORM_MODULES。
 * 它们绝不能写进 dsh.client.inject（也不能进 peerDependencies），
 * 与官方所有 client 包的实际声明一致（它们 require 这些包但零声明）。
 */
const PLATFORM_RESIDENT = new Set([
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  'zod',
  '@tanstack/react-virtual',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit'
]);

/** 执行真实构建产物，取回 exports.inject。 */
function readClientInject() {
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
  const client = factory(requireStub);
  assert.ok(Array.isArray(client.inject), 'lib/client.js 必须导出 inject 数组');
  return client.inject;
}

test('客户端 inject 的每个服务，其提供方包都已在 dsh.client.inject 中声明', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));
  const declared = new Set(pkg?.dsh?.client?.inject ?? []);
  const services = readClientInject();

  for (const service of services) {
    const provider = SERVICE_PROVIDERS[service];
    assert.ok(provider, '未知服务未登记提供方映射: ' + service);
    if (PLATFORM_RESIDENT.has(provider)) {
      assert.ok(!declared.has(provider), '平台常驻模块不得列进 dsh.client.inject: ' + provider);
      continue;
    }
    assert.ok(
      declared.has(provider),
      `服务 ${service} 的提供方 ${provider} 必须在 dsh.client.inject 中`
    );
  }

  // 常驻模块一律不进 inject，不只限于恰好提供服务的那些
  for (const packageName of PLATFORM_RESIDENT) {
    assert.ok(!declared.has(packageName), '平台常驻模块不得列进 dsh.client.inject: ' + packageName);
  }

  // slots 的真实提供者必须是 graph row；映射本身也不得再指回 seed 包
  assert.equal(SERVICE_PROVIDERS.slots, '@deepseek-ai/dsh-client-ui-renderer');
  assert.ok(declared.has('@deepseek-ai/dsh-client-ui-renderer'));

  // 至少显式锁住本轮新增的两个包名：remote 与配置卡片（configForms）的提供方
  assert.ok(declared.has('@deepseek-ai/dsh-api-remotes'));
  assert.ok(declared.has('@deepseek-ai/dsh-client-ui-plugin-manager'));
});
