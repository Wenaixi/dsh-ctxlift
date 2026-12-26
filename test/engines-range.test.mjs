import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { badgeText } from '../scripts/update-badges.mjs';

/**
 * engines.dsh 的区间语义必须与宿主闸门实测一致。
 *
 * 宿主判定用 semver.satisfies(runtimeVersion, range, { includePrerelease: true })
 * （dsh-app-boot/lib/index.js），所以本测试也必须在同一参数下判定，否则会得出假阴性。
 *
 * 新声明为 `>=0.4.0-alpha.1 <=0.4.99`：只放行 0.4.0 整条线（含当前最新发布
 * 0.4.0-alpha.1 及其后的预发布与正式版），到 0.4.99 为止；0.3.x 与 0.5.0 起拒绝。
 * 下界写实测到的最低版本 0.4.0-alpha.1：字面 `>=0.4.0` 在 includePrerelease 判定下
 * 会拒掉 0.4.0-alpha.1。旧版 0.3 线支持已移除，不再兼容。
 *
 * 两类历史错误写法各自被一条断言钉住：
 *   - 字面 `>=0.4.0`（不带预发布下界）：在 includePrerelease 下会拒掉 0.4.0-alpha.1；
 *   - `<0.4.0`（只到预发布）：会拒掉 0.4.0 正式版，与「支持正式版」矛盾。
 *
 * 所以「下界带 0.4.0-alpha.1 放行整条 0.4 线、上界精确到 0.4.99」必须有正向与负向两组断言同时锁住，缺一边就会漂移。
 */

const pkgUrl = new URL('../package.json', import.meta.url);

function readRange() {
  const pkg = JSON.parse(fs.readFileSync(pkgUrl, 'utf-8'));
  return pkg?.engines?.dsh;
}

/**
 * 取 semver 实现：用本仓 devDependencies 里与宿主同主版本的那份 semver。
 * 取不到时退回内联实现（CI 上必须能取到，否则权威判定就只剩手写复刻）。
 */
function loadSemver() {
  // 强制内联分支：用于确认两条路径判定一致。
  if (process.env.CTXLIFT_FORCE_INLINE_SEMVER === '1') return null;
  try {
    const mod = createRequire(import.meta.url)('semver');
    if (typeof mod?.satisfies === 'function') return mod;
  } catch {
    // 依赖未安装：退回内联实现
  }
  return null;
}

/**
 * 内联的等价实现：只覆盖 `>=A <=B` / `<B` 形态，按 semver 优先级规则比较。
 * 有预发布段的版本优先级低于同号正式版；预发布标识逐段比较，纯数字段按数值比。
 */
function parseVersion(v) {
  const m = String(v).trim().match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!m) return null;
  return {
    parts: [Number(m[1]), Number(m[2]), Number(m[3])],
    pre: m[4] ? m[4].split('.') : [],
  };
}

function comparePre(a, b) {
  if (a.length === 0 && b.length === 0) return 0;
  // 正式版高于同号预发布版
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      const dx = Number(x);
      const dy = Number(y);
      if (dx !== dy) return dx < dy ? -1 : 1;
    } else if (nx) {
      return -1;
    } else if (ny) {
      return 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

function compare(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a.parts[i] !== b.parts[i]) return a.parts[i] < b.parts[i] ? -1 : 1;
  }
  return comparePre(a.pre, b.pre);
}

function inlineSatisfies(version, range) {
  const v = parseVersion(version);
  if (!v) return false;
  const clauses = range.split(/\s+/).filter(Boolean);
  for (const clause of clauses) {
    // 裸版本号在 semver 里等价于 `=`，只匹配完全相同的那一版；不抛错才是等价实现。
    const m = clause.match(/^(>=|<=|<|=)?([^\s]+)$/);
    if (!m) throw new Error('内联实现不支持该比较器: ' + clause);
    const op = m[1] ?? '=';
    const bound = parseVersion(m[2]);
    if (!bound) return false;
    const c = compare(v, bound);
    if (op === '>=' && c < 0) return false;
    if (op === '<=' && c > 0) return false;
    if (op === '<' && c >= 0) return false;
    if (op === '=' && c !== 0) return false;
  }
  return true;
}

const semver = loadSemver();
const includePrerelease = { includePrerelease: true };
const satisfies = (version, range) =>
  semver ? semver.satisfies(version, range, includePrerelease) : inlineSatisfies(version, range);

/**
 * 内联回退必须与真实 semver 判定一致。
 *
 * loadSemver() 只在 CTXLIFT_FORCE_INLINE_SEMVER=1 时返回 null，而仓里没有任何地方
 * 设置它，内联比较器因此从未被真实执行过；两份实现一旦漂移不会被任何用例发现。
 * 这里绕过环境开关直接取真实 semver，对同一张版本表逐项对照。
 */
test('内联 semver 回退与真实 semver 判定逐项一致', (t) => {
  let real;
  try {
    real = createRequire(import.meta.url)('semver');
  } catch {
    real = undefined;
  }
  if (typeof real?.satisfies !== 'function') {
    t.skip('semver 未安装，无法对照内联实现');
    return;
  }
  const versions = [
    '0.4.0-alpha.1',
    '0.4.0-alpha.2',
    '0.4.0-rc.1',
    '0.4.0',
    '0.4.99',
    '0.3.0-rc.4',
    '0.3.0',
    '0.3.99',
    '0.4.0-0',
    '0.5.0-alpha.1',
    '0.5.0'
  ];
  const ranges = [
    '>=0.4.0-alpha.1 <=0.4.99',
    '>=0.4.0 <=0.4.99',
    '>=0.4.0-alpha.1 <0.4.0',
    '>=0.3.0-0 <=0.3.99'
  ];
  for (const range of ranges) {
    for (const version of versions) {
      assert.equal(
        inlineSatisfies(version, range),
        real.satisfies(version, range, includePrerelease),
        version + ' 在 ' + range + ' 下的内联判定必须与真实 semver 一致'
      );
    }
  }
});

/** 声明本身必须是新区间，且不得钉死在比 0.4.99 更低的版本上。 */
test('engines.dsh 声明为 >=0.4.0-alpha.1 <=0.4.99', () => {
  const range = readRange();
  assert.equal(typeof range, 'string', 'engines.dsh 必须声明为字符串');
  assert.equal(range, '>=0.4.0-alpha.1 <=0.4.99');
  assert.ok(range.includes('>=0.4.0-alpha.1'), '下界必须保持 >=0.4.0-alpha.1，实际为: ' + range);
  assert.ok(range.includes('<=0.4.99'), '上界必须是精确的 <=0.4.99，实际为: ' + range);

  const clauses = range.split(' ').filter(Boolean);
  assert.ok(
    clauses.every((c) => c.startsWith('>=') || c.startsWith('<=')),
    '每一段比较器都必须带 >= 或 <=，实际为: ' + JSON.stringify(clauses),
  );
});

/** 正向：新区间内的版本都必须接受，含 0.4.0 预发布线与正式版。 */
test('区间内的版本必须全部判为兼容（0.4.0 预发布线到 0.4.99）', () => {
  const range = readRange();
  for (const v of ['0.4.0-alpha.1', '0.4.0-alpha.2', '0.4.0-rc.1', '0.4.0', '0.4.99']) {
    assert.equal(satisfies(v, range), true, v + ' 必须通过: ' + range);
  }
});

/** 负向：新区间外的版本都必须拒绝，旧 0.3 线与 0.5.0 起都在外。 */
test('区间外的版本必须全部判为不兼容（旧 0.3 线与 0.5.0 起）', () => {
  const range = readRange();
  for (const v of ['0.3.0-rc.4', '0.3.0-rc.5', '0.3.0', '0.3.99', '0.4.0-0', '0.5.0-alpha.1', '0.5.0']) {
    assert.equal(satisfies(v, range), false, v + ' 必须被拒绝: ' + range);
  }
});

/**
 * 反向守护：若有人把下界写成会拒掉 0.4.0-alpha.1（不带预发布下界）或拒绝 0.4.0 正式版（`<0.4.0`），必须变红。
 */
test('下界 >=0.4.0-alpha.1 与上界 <=0.4.99 的判别点（守住这条回归）', () => {
  // 字面 >=0.4.0 在 includePrerelease 下会拒掉 0.4.0-alpha.1（当前最新发布）
  assert.equal(satisfies('0.4.0-alpha.1', '>=0.4.0 <=0.4.99'), false, '下界字面 >=0.4.0 必须拒 0.4.0-alpha.1');
  assert.equal(satisfies('0.4.0-alpha.1', '>=0.4.0-alpha.1 <=0.4.99'), true, '新区间必须收 0.4.0-alpha.1');
  // `<0.4.0` 只到预发布，会拒正式版
  assert.equal(satisfies('0.4.0', '>=0.4.0-alpha.1 <0.4.0'), false);
  // 上界精确：0.5.0 必须拒
  assert.equal(satisfies('0.5.0', '>=0.4.0-alpha.1 <=0.4.99'), false);
  assert.equal(satisfies('0.4.99', '>=0.4.0-alpha.1 <=0.4.99'), true);
  // 旧 0.3 线不再放行
  assert.equal(satisfies('0.3.0', '>=0.4.0-alpha.1 <=0.4.99'), false);
});

/**
 * 找宿主 dsh-app-boot 入口：优先环境变量 DSH_APP_BOOT，其次按平台在常见
 * 全局安装根下找（与 searchfuse 的 loadHostCompatGate 同思路）。
 * 绝不硬编码某一台机器的路径，否则换台机器就静默失效。
 */
function findHostBootPath() {
  const fromEnv = process.env.DSH_APP_BOOT;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;

  const relative = path.join(
    '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js'
  );
  const roots = [];
  if (process.platform === 'win32' && process.env.APPDATA) {
    roots.push(path.join(process.env.APPDATA, 'npm', 'node_modules'));
  }
  roots.push('/usr/lib/node_modules', '/usr/local/lib/node_modules');
  for (const root of roots) {
    const candidate = path.join(root, relative);
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

/**
 * 权威判定：直接问宿主自己的 evaluatePluginCompatibility，不另写一套 semver。
 * 本机有 DSH 安装时跑真实函数；没有时必须 t.skip，让报告如实显示 skipped。
 * 普通 return 在 node:test 里记为通过，CI 上这条断言从未执行却一直显示绿色。
 */
test('宿主 evaluatePluginCompatibility 对同一声明给出相同判定', async (t) => {
  const bootPath = findHostBootPath();
  if (!bootPath) {
    if (process.env.CTXLIFT_REQUIRE_HOST_BOOT === '1') {
      assert.fail('CTXLIFT_REQUIRE_HOST_BOOT=1 但找不到可用宿主，权威判定不得跳过');
    }
    t.skip('本机没有可用的 DSH 安装，宿主判定无法验证');
    return;
  }
  const { evaluatePluginCompatibility } = await import(pathToFileURL(bootPath).href);
  const pkg = JSON.parse(fs.readFileSync(pkgUrl, 'utf-8'));
  const accept = ['0.4.0-alpha.1', '0.4.0-alpha.2', '0.4.0-rc.1', '0.4.0', '0.4.99'];
  const reject = ['0.3.0-alpha.1', '0.3.0-rc.4', '0.3.0-rc.5', '0.3.0', '0.3.99', '0.4.0-0', '0.5.0-alpha.1', '0.5.0'];
  for (const v of accept) {
    assert.equal(evaluatePluginCompatibility(pkg, {}, v), undefined, '宿主必须接受 ' + v);
  }
  for (const v of reject) {
    assert.notEqual(evaluatePluginCompatibility(pkg, {}, v), undefined, '宿主必须拒绝 ' + v);
  }
});

/**
 * 徽章必须与声明同源：engines.dsh 放行整条 0.4 线，徽章就显示 `0.4.x`。
 * `0.4.99` 只是拒绝 `0.4.100` 与 `0.5.0` 的人工上界哨兵，不是对外承诺的具体补丁号。
 * 非 99 的真实闭区间仍原样显示，用来证明例外分支没有被写宽。
 */
test('徽章文本把 <=0.4.99 这一人工上界归约为 0.4.x', () => {
  assert.equal(badgeText('>=0.4.0-alpha.1 <=0.4.99'), '0.4.x');
  // 历史区间样例：证明归约规则对旧写法同样成立
  assert.equal(badgeText('>=0.3.0-0 <=0.3.99'), '0.3.x');
  // 例外只针对 99 哨兵：真实精确闭区间必须原样显示
  assert.equal(badgeText('>=0.3.0-0 <=0.3.0-rc.4'), '0.3.0-rc.4');
  assert.equal(badgeText('>=0.3.0-0 <=0.3.1'), '0.3.1');
  // 历史写法：宽松上界归约为该系列，带 -0 的排他上界退回上一代
  assert.equal(badgeText('>=0.2.2-rc.1 <0.3.0'), '0.3.x');
  assert.equal(badgeText('>=0.2.2-rc.1 <0.3.0-0'), '0.2.x');
  assert.equal(badgeText('>=0.2.2-rc.1'), '0.2.2-rc.1+');
});

/**
 * Node 运行面门禁：插件只可能运行在 DSH 宿主里，所以 Node 区间必须与宿主一致。
 *
 * 宿主（deepseek-harness/package.json）声明 `^24.22.3 || >=26.13.1`。
 * 曾声明 `>=20` 而 CI 只在 22 上跑：最低支持版本从未被验证，等于凭空承诺。
 * @types/node 若比最低支持主版本新（曾为 ^26），26 才有的 API 能通过类型检查，
 * 却在受支持的 24 上运行期才崩。CI 必须跑区间下界所在的主版本（24）。
 */
test('engines.node 对齐宿主区间，CI 跑最低主版本，@types/node 不超前', () => {
  const pkg = JSON.parse(fs.readFileSync(pkgUrl, 'utf-8'));
  assert.equal(pkg.engines?.node, '^24.22.3 || >=26.13.1', 'engines.node 必须与 DSH 宿主的 Node 区间一致');
  assert.equal(
    pkg.devDependencies?.['@types/node'],
    '^24',
    '@types/node 必须停在最低支持主版本，否则超前 API 会通过类型检查',
  );
  for (const file of ['.github/workflows/ci.yml', '.github/workflows/publish.yml']) {
    const yaml = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf-8');
    const versions = [...yaml.matchAll(/node-version:\s*['"]?([^'"\s]+)['"]?/g)].map((m) => m[1]);
    assert.ok(versions.length > 0, file + ' 必须声明 node-version');
    for (const v of versions) {
      assert.equal(v, '24', file + ' 必须跑最低支持主版本 24，实际为 ' + v);
    }
  }
});

/**
 * React 19 客户端运行时门禁（官方 upgrade-guide 的 react-19-client-runtime）。
 *
 * 宿主 0.3.0-rc.1 的 @deepseek-ai/dsh-client-ui-react 用 lib/client.js 的 provides
 * 把 react 映射到自带的 client.react.js（版本 19.3.1），页面里 require("react")
 * 拿到的就是那一份。本插件的 lib/client.js 正是 require("react")，所以 peer 与
 * devDependency 必须都在 19.3.1 线；写成 18 线时类型是 19、运行时被理解成 18，
 * 而宿主已明确不再支持 React 18。三者是同一份声明，必须一起红一起绿。
 */
test('react 的 peer 与 devDependency 必须都在 ^19.3.1 线，类型按 ~19.3 编译', () => {
  const pkg = JSON.parse(fs.readFileSync(pkgUrl, 'utf-8'));

  // 宿主模块表提供的是 React 19，peer 是「宿主提供什么」的承诺，不能落后于它。
  assert.equal(pkg.peerDependencies?.react, '^19.3.1', 'peerDependencies.react 必须跟随宿主模块表');
  // 类型检查与单测用的是本地安装的那一份，必须与 peer 同线，否则类型与运行时错代。
  assert.equal(pkg.devDependencies?.react, '^19.3.1', 'devDependencies.react 必须与 peer 同线');
  assert.equal(pkg.devDependencies?.['@types/react'], '~19.3', '@types/react 必须按 React 19 编译');

  // 反例守卫：18 线是本条门禁要拦的那个错误写法，不能被「看起来也能装」蒙混过去。
  assert.ok(!String(pkg.peerDependencies.react).includes('18'), 'peer 不得退回 18 线');
  assert.ok(!String(pkg.devDependencies.react).includes('18'), 'dev 不得退回 18 线');

  // 产物确实从宿主模块表取 React，这条声明才有意义。
  const artifact = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf-8');
  assert.ok(/require\((['"])react\1\)/.test(artifact), 'lib/client.js 必须从宿主模块表 require("react")');
});
