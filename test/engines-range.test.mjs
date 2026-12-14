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
 * 正确的上界是精确的闭区间 `<=0.3.0-rc.3`：当前已发布的最高版是 0.3.0-rc.2
 * （npm dist-tags 与官方源码实测，rc.3 尚未发布），上界预先抬到 rc.3，
 * rc.3 发布后无需再改声明即可放行：
 *   - 放行 0.2.2-rc.1 至 0.3.0-rc.3 之间的全部版本，含 rc.1 / rc.2 / rc.3
 *   - 在 0.3.0-rc.3 之后停住：0.3.0 正式版、0.3.1、0.4.0 一律拒绝
 *
 * 两种错误写法各自被一条断言钉住：
 *   - `<0.3.0` 会放行整条 0.3.0 预发布线，错误接受 rc.3 之后的任何预发布；
 *   - `<0.3.0-0` 会把 0.3.0-alpha.1 判为不兼容，因为排除了 0.3.0 的全部预发布。
 *
 * 所以「精确的最高支持版本」必须有正向与负向两组断言同时锁住，缺一边就会漂移。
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

/** 声明本身必须是精确闭区间，且不得钉死在比 0.3.0-rc.3 更低的版本上。 */
test('engines.dsh 声明为 >=0.2.2-rc.1 <=0.3.0-rc.3', () => {
  const range = readRange();
  assert.equal(typeof range, 'string', 'engines.dsh 必须声明为字符串');
  assert.equal(range, '>=0.2.2-rc.1 <=0.3.0-rc.3');
  assert.ok(range.includes('>=0.2.2-rc.1'), '下界必须保持 >=0.2.2-rc.1，实际为: ' + range);
  assert.ok(range.includes('<=0.3.0-rc.3'), '上界必须是精确的 <=0.3.0-rc.3，实际为: ' + range);

  // 宽松上界 `<0.3.0` 与失效上界 `<0.3.0-0` 都是本门禁要拦下的历史写法。
  // 注意不能写成 range.includes('<0.3.0')：`<=0.3.0-rc.3` 本身就以 `<0.3.0` 开头。
  // 按比较符段判定，无比较符的 `0.3.0-rc.3` 也会被这一条抓住。
  const clauses = range.split(' ').filter(Boolean);
  assert.ok(
    clauses.every((c) => c.startsWith('>=') || c.startsWith('<=')),
    '每一段比较器都必须带 >= 或 <=，实际为: ' + JSON.stringify(clauses),
  );
});

/** 正向：区间内从下界到 0.3.0-rc.3 的全部版本都必须接受。 */
test('区间内的版本必须全部判为兼容（下界到 0.3.0-rc.3）', () => {
  const range = readRange();
  for (const v of ['0.2.2-rc.1', '0.2.2-rc.5', '0.2.3-alpha.4', '0.3.0-alpha.1', '0.3.0-alpha.2', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3']) {
    assert.equal(satisfies(v, range), true, v + ' 必须通过: ' + range);
  }
});

/** 负向：上界之后的所有版本都必须拒绝，0.3.0 正式版是宽松写法会误放的第一个整版。 */
test('上界之后的版本必须全部判为不兼容（0.3.0 正式版起）', () => {
  const range = readRange();
  for (const v of ['0.3.0', '0.3.1-alpha.1', '0.4.0-alpha.1', '1.0.0']) {
    assert.equal(satisfies(v, range), false, v + ' 必须被拒绝: ' + range);
  }
});

/**
 * 反向守护：若有人把上界改回宽松的 `<0.3.0`，这条断言必须变红。
 * 宽松写法会放行 rc.3 之后的一切预发布，精确写法才是唯一能同时满足「收 alpha」与「拒正式版」的形态。
 */
test('宽松上界 <0.3.0 与精确上界的判别点（守住这条回归）', () => {
  assert.equal(satisfies('0.3.0-rc.4', '>=0.2.2-rc.1 <=0.3.0-rc.3'), false, '精确上界必须拒绝 0.3.0-rc.4');
  assert.equal(satisfies('0.3.0-rc.4', '>=0.2.2-rc.1 <0.3.0'), true, '宽松上界必然错误接受 0.3.0-rc.4');
  // 失效上界同样被钉住：它连 0.3.0-alpha.1 都会拒掉
  assert.equal(satisfies('0.3.0-alpha.1', '>=0.2.2-rc.1 <0.3.0-0'), false);
  // 无比较符写法：连 alpha.1 都拒，说明比较符不是可省略的装饰
  assert.equal(satisfies('0.3.0-alpha.1', '0.3.0-rc.3'), false);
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
  const accept = ['0.2.2-rc.1', '0.2.2-rc.5', '0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3'];
  const reject = ['0.3.0', '0.3.1-alpha.1', '0.4.0-alpha.1'];
  for (const v of accept) {
    assert.equal(evaluatePluginCompatibility(pkg, {}, v), undefined, '宿主必须接受 ' + v);
  }
  for (const v of reject) {
    assert.notEqual(evaluatePluginCompatibility(pkg, {}, v), undefined, '宿主必须拒绝 ' + v);
  }
});

test('徽章文本把 <=0.3.0-rc.3 原样显示为 0.3.0-rc.3', () => {
  assert.equal(badgeText('>=0.2.2-rc.1 <=0.3.0-rc.3'), '0.3.0-rc.3');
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
