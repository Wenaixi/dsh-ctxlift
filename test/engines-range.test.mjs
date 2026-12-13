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
 * 正确的上界是 `<0.3.0`：
 *   - 放行 0.3.0 的全部预发布（alpha、rc），包括当前基线 0.3.0-rc.1
 *   - 在 0.3.0 正式版与 0.3.1 之前停住
 *
 * 旧的 `<0.3.0-0` 会把 0.3.0-alpha.1 判为不兼容 —— 因为它排除了 0.3.0 的全部预发布。
 * 这正是「精确的最高支持版本」与「保守到失效」的分界，必须有可失败断言锁住。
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
 * 内联的等价实现：只覆盖 `>=A <B` 形态，按 semver 优先级规则比较。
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
    const m = clause.match(/^(>=|<)([^\s]+)$/);
    if (!m) throw new Error('内联实现不支持该比较器: ' + clause);
    const bound = parseVersion(m[2]);
    if (!bound) return false;
    const c = compare(v, bound);
    if (m[1] === '>=' && c < 0) return false;
    if (m[1] === '<' && c >= 0) return false;
  }
  return true;
}

const semver = loadSemver();
const includePrerelease = { includePrerelease: true };
const satisfies = (version, range) =>
  semver ? semver.satisfies(version, range, includePrerelease) : inlineSatisfies(version, range);

test('engines.dsh 声明为 >=0.2.2-rc.1 <0.3.0，且不再使用 <0.3.0-0', () => {
  const range = readRange();
  assert.equal(typeof range, 'string', 'engines.dsh 必须声明为字符串');
  assert.equal(range, '>=0.2.2-rc.1 <0.3.0');
  assert.ok(range.includes('>=0.2.2-rc.1'), '下界必须保持 >=0.2.2-rc.1，实际为: ' + range);
  assert.ok(range.includes('<0.3.0'), '上界必须是 <0.3.0，实际为: ' + range);
  assert.ok(!range.includes('<0.3.0-0'), '上界不能再是 <0.3.0-0，实际为: ' + range);

  // 具体版本的排他上界（<=0.2.3-alpha.4 / <=x.y.z）会让下一个 alpha 直接被跳过
  const clauses = range.split(' ').filter(Boolean);
  const pinned = clauses.filter((c) => c.startsWith('<='));
  assert.deepEqual(pinned, [], '不允许出现钉死具体版本的上界: ' + JSON.stringify(pinned));
});

test('0.3.0-alpha.1 必须判为兼容（0.3.0 预发布线的起点）', () => {
  const range = readRange();
  assert.equal(satisfies('0.3.0-alpha.1', range), true, '0.3.0-alpha.1 必须通过: ' + range);
  // 同代后续预发布也应放行，否则宿主的下一版又会静默跳过本插件
  assert.equal(satisfies('0.3.0-alpha.2', range), true, '0.3.0-alpha.2 必须通过: ' + range);
  assert.equal(satisfies('0.3.0-rc.1', range), true, '0.3.0-rc.1 必须通过: ' + range);
  assert.equal(satisfies('0.2.3-alpha.4', range), true, '0.2.3-alpha.4 必须通过: ' + range);
});

test('0.3.0 正式版必须判为不兼容（上界要在这里停住）', () => {
  const range = readRange();
  assert.equal(satisfies('0.3.0', range), false, '0.3.0 正式版不得通过: ' + range);
  assert.equal(satisfies('0.3.1', range), false, '0.3.1 不得通过: ' + range);
  assert.equal(satisfies('0.4.0-alpha.1', range), false, '0.4.0-alpha.1 不得通过: ' + range);
});

test('旧上界 <0.3.0-0 会在同一条断言上失败（守住这条回归）', () => {
  // 直接把旧上界喂进判定，确认它确实挡住 0.3.0-alpha.1：
  // 如果哪天有人把上界改回去，上面那条测试会红，而这条说明红的原因。
  assert.equal(satisfies('0.3.0-alpha.1', '>=0.2.2-rc.1 <0.3.0-0'), false);
});

test('徽章文本把 <0.3.0 归约为 0.3.x，而不是 0.2.x', () => {
  assert.equal(badgeText('>=0.2.2-rc.1 <0.3.0'), '0.3.x');
  // 旧上界排除了 0.3.0 的全部预发布，那时归约为 0.2.x 才是对的
  assert.equal(badgeText('>=0.2.2-rc.1 <0.3.0-0'), '0.2.x');
  // 闭区间上限与无上限两种形态不受影响
  assert.equal(badgeText('>=0.2.2-rc.1 <=0.2.3-alpha.4'), '0.2.3-alpha.4');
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
