import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { badgeText } from '../scripts/update-badges.mjs';

/**
 * engines.dsh 的区间语义必须与宿主闸门实测一致。
 *
 * 宿主判定用 semver.satisfies(runtimeVersion, range, { includePrerelease: true })
 * （dsh-app-boot/lib/index.js），所以本测试也必须在同一参数下判定，否则会得出假阴性。
 *
 * 新声明为 `>=0.3.0-0 <=0.3.99`：放行 0.3.0 整条预发布线（alpha/rc）与正式版，
 * 到 0.3.99 为止，0.3.100 与 0.4.0 起拒绝；0.3.0 以下一切版本拒绝。
 * 下界带 `-0` 是因为字面 `>=0.3.0` 在 includePrerelease 判定下会拒掉 0.3.0-rc.2
 * （当前官方最新发布，已实测），`-0` 表示 0.3.0 的全部预发布都算下界之内。
 *
 * 两类历史错误写法各自被一条断言钉住：
 *   - 字面 `>=0.3.0`（无 `-0`）：在 includePrerelease 下会拒掉 0.3.0-rc.2；
 *   - `<0.3.0`（只到预发布）：会拒掉 0.3.0 正式版，与「支持正式版」矛盾。
 *
 * 所以「下界带 -0 放行整条 rc 线、上界精确到 0.3.99」必须有正向与负向两组断言同时锁住，缺一边就会漂移。
 */

const pkgUrl = new URL('../package.json', import.meta.url);

function readRange() {
  const pkg = JSON.parse(fs.readFileSync(pkgUrl, 'utf-8'));
  return pkg?.engines?.dsh;
}

/**
 * 取 semver 实现：优先用全局 DSH 自带的那份（与宿主同一份判定代码），
 * 取不到时退回本仓依赖树，再取不到则用内联实现。
 * CI 上没有全局 DSH，走内联分支，语义与 semver 7 对简单比较器完全一致。
 */
function loadSemver() {
  // CI 上没有全局 DSH，走的是内联分支。用它跑一遍可以确认两条路径判定一致。
  if (process.env.CTXLIFT_FORCE_INLINE_SEMVER === '1') return null;
  const candidates = [
    'C:/Users/Administrator/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/semver',
    'semver',
  ];
  for (const id of candidates) {
    try {
      const req = createRequire(import.meta.url);
      const resolved = id.startsWith('/') || /^[A-Za-z]:/.test(id) ? id : req.resolve(id);
      if (id.startsWith('/') || /^[A-Za-z]:/.test(id)) {
        if (!fs.existsSync(path.join(id, 'package.json'))) continue;
      }
      const mod = req(resolved);
      if (typeof mod?.satisfies === 'function') return mod;
    } catch {
      // 换下一个候选
    }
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

/** 声明本身必须是新区间，且不得钉死在比 0.3.99 更低的版本上。 */
test('engines.dsh 声明为 >=0.3.0-0 <=0.3.99', () => {
  const range = readRange();
  assert.equal(typeof range, 'string', 'engines.dsh 必须声明为字符串');
  assert.equal(range, '>=0.3.0-0 <=0.3.99');
  assert.ok(range.includes('>=0.3.0-0'), '下界必须保持 >=0.3.0-0，实际为: ' + range);
  assert.ok(range.includes('<=0.3.99'), '上界必须是精确的 <=0.3.99，实际为: ' + range);

  const clauses = range.split(' ').filter(Boolean);
  assert.ok(
    clauses.every((c) => c.startsWith('>=') || c.startsWith('<=')),
    '每一段比较器都必须带 >= 或 <=，实际为: ' + JSON.stringify(clauses),
  );
});

/** 正向：新区间内的版本都必须接受，含 0.3.0 预发布线与正式版。 */
test('区间内的版本必须全部判为兼容（0.3.0 预发布线到 0.3.99）', () => {
  const range = readRange();
  for (const v of ['0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0', '0.3.99']) {
    assert.equal(satisfies(v, range), true, v + ' 必须通过: ' + range);
  }
});

/** 负向：新区间外的版本都必须拒绝，0.3.0 以下与 0.3.100 起都在外。 */
test('区间外的版本必须全部判为不兼容（0.3.0 以下与 0.3.100 起）', () => {
  const range = readRange();
  for (const v of ['0.2.3-alpha.4', '0.2.2-rc.5', '0.3.100', '0.4.0']) {
    assert.equal(satisfies(v, range), false, v + ' 必须被拒绝: ' + range);
  }
});

/**
 * 反向守护：若有人把下界改成造成的写会让 rc 线被拒（无 -0）或拒绝 0.3.0 正式版（`<0.3.0`），必须变红。
 */
test('下界 -0 与上界 <=0.3.99 的判别点（守住这条回归）', () => {
  //字面 >=0.3.0 在 includePrerelease 下会拒掉 rc.2（当前最新发布）
  assert.equal(satisfies('0.3.0-rc.2', '>=0.3.0 <=0.3.99'), false, '下界字面 >=0.3.0 必须拒 rc.2');
  assert.equal(satisfies('0.3.0-rc.2', '>=0.3.0-0 <=0.3.99'), true, '新区间必须收 rc.2');
  // `<0.3.0` 只到预发布，会拒正式版
  assert.equal(satisfies('0.3.0', '>=0.3.0-0 <0.3.0'), false);
  //上界精确：0.3.100 必须拒
  assert.equal(satisfies('0.3.100', '>=0.3.0-0 <=0.3.99'), false);
  assert.equal(satisfies('0.3.99', '>=0.3.0-0 <=0.3.99'), true);
});

/**
 * 权威判定：直接问宿主自己的 evaluatePluginCompatibility，不另写一套 semver。
 * 本机有全局 DSH 时跑真实函数；CI 上没有该包，跳过（内联断言已覆盖同一语义）。
 */
test('宿主 evaluatePluginCompatibility 对同一声明给出相同判定', async () => {
  const bootPath = 'C:/Users/Administrator/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js';
  if (!fs.existsSync(bootPath)) return; // CI 无全局 DSH，跳过（node:test 中 return 即视为通过）
  const { evaluatePluginCompatibility } = await import('file:///' + bootPath);
  const pkg = JSON.parse(fs.readFileSync(pkgUrl, 'utf-8'));
  const accept = ['0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0', '0.3.99'];
  const reject = ['0.2.3-alpha.4', '0.2.2-rc.5', '0.3.100', '0.4.0'];
  for (const v of accept) {
    assert.equal(evaluatePluginCompatibility(pkg, {}, v), undefined, '宿主必须接受 ' + v);
  }
  for (const v of reject) {
    assert.notEqual(evaluatePluginCompatibility(pkg, {}, v), undefined, '宿主必须拒绝 ' + v);
  }
});

test('徽章文本把 <=0.3.99 原样显示为 0.3.99', () => {
  assert.equal(badgeText('>=0.3.0-0 <=0.3.99'), '0.3.99');
  // 历史写法：宽松上界归约为该系列，带 -0 的排他上界退回上一代
  assert.equal(badgeText('>=0.2.2-rc.1 <0.3.0'), '0.3.x');
  assert.equal(badgeText('>=0.2.2-rc.1 <0.3.0-0'), '0.2.x');
  assert.equal(badgeText('>=0.2.2-rc.1'), '0.2.2-rc.1+');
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
