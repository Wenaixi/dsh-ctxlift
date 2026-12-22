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
  // remote 服务由官方网关提供：packages/api/gateway/src/client/index.ts 的
  // ClientRemoteService 执行 super(ctx, 'remote')。
  // @deepseek-ai/dsh-api-remotes 只 inject ['remote']（packages/api/remotes/src/client/index.ts），
  // 它是 Remote 命名空间的装配者与消费者，不是提供方；它仍需留在 inject 里作为装配行。
  remote: '@deepseek-ai/dsh-api-gateway',
  // configForms 由 ui-settings 的 ConfigForms 服务提供：
  // packages/client/ui-settings/src/client/config-form.ts 的 super(ctx, 'configForms')。
  // ui-plugin-manager 只是它的消费者（inject 里含 configForms），不是提供方。
  configForms: '@deepseek-ai/dsh-client-ui-settings',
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

  // 显式锁住 remote 与 configForms 的真实提供方
  assert.equal(SERVICE_PROVIDERS.remote, '@deepseek-ai/dsh-api-gateway');
  assert.ok(declared.has('@deepseek-ai/dsh-api-gateway'));
  assert.ok(declared.has('@deepseek-ai/dsh-client-ui-settings'));

  // dsh-api-remotes 是 Remote 命名空间的装配行（只 inject ['remote']），不是 remote 的
  // 提供方：单独断言它仍在 inject 中，但不与提供方混为一条，避免再次把消费者当提供者。
  assert.ok(declared.has('@deepseek-ai/dsh-api-remotes'));

  // ui-plugin-manager 与 configForms 的提供方无关，但它是 plugins.bundle.config
  // 插槽的 owner（packages/client/ui-plugin-manager/src/client/slot-contract.ts:
  // 'plugins.bundle.config': { kind: 'keyed'; scope: 'root' }），面板注册进该插槽，
  // 所以它仍必须作为 graph row 留在 inject 里。这条断言锁的是插槽归属，不是服务提供。
  assert.ok(declared.has('@deepseek-ai/dsh-client-ui-plugin-manager'));
});

test('插件名在 package.json、cordis.patch.yml 与客户端产物中保持一致', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));

  // cordis.patch.yml 的 insert 段：id 与 name 都是运行时寻址用的插件标识。
  const patch = fs.readFileSync(path.join(root, 'cordis.patch.yml'), 'utf-8');
  const patchId = patch.match(/^\s*-\s*id:\s*['"]?([^'"\s]+)['"]?\s*$/m)?.[1];
  const patchName = patch.match(/^\s*name:\s*['"]?([^'"\s]+)['"]?\s*$/m)?.[1];
  assert.ok(patchId, 'cordis.patch.yml 必须声明 insert id');
  assert.ok(patchName, 'cordis.patch.yml 必须声明 insert name');

  // 客户端注册 id：__ModuleLoader__.load({ id: "..." })。
  const client = fs.readFileSync(path.join(root, 'lib', 'client.js'), 'utf-8');
  const clientId = client.match(/__ModuleLoader__\.load\(\{\s*id:\s*['"]([^'"]+)['"]/)?.[1];
  assert.ok(clientId, 'lib/client.js 必须以 __ModuleLoader__.load({ id }) 形态注册');

  // 客户端 id、RPC package 与插槽 key 都由构建期的同一 PKG 派生，id 相等即覆盖。
  assert.equal(patchId, pkg.name, 'cordis.patch.yml 的 insert id 必须等于 package.json.name');
  assert.equal(patchName, pkg.name, 'cordis.patch.yml 的 insert name 必须等于 package.json.name');
  assert.equal(clientId, pkg.name, '客户端注册 id 必须等于 package.json.name');
});

test('lib/client.js 是纯文本产物：不得内嵌真实 NUL 字节', () => {
  const bytes = fs.readFileSync(path.join(root, 'lib', 'client.js'));
  const nul = [...bytes].filter((b) => b === 0).length;
  assert.equal(nul, 0, '生成产物不得含真实 NUL；build-client.mjs 的模板里要写 \\u0000 转义');
});
