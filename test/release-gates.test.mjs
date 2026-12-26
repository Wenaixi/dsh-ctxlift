/**
 * 发布门禁测试：把 CI / Publish 流水线里的检查在本地也钉住。
 *
 * 这些检查大多写在 YAML 里，最容易在后续改动中被静默删掉，所以逐条覆盖：
 * - README 不写精确的单元测试计数（计数必然漂移，文档只写定性结论）
 * - 徽章与 engines.dsh 同源（update-badges.mjs --check）
 * - pnpm-workspace.yaml 是合法 workspace（packages 字段非空）
 * - publish.yml 的 tag 校验段：错配 tag 必须失败、匹配 tag 必须通过
 * - 待发布 tarball 清单包含关键文件
 *
 * 不覆盖的一条：ci.yml 的「提交的构建产物与源码一致」（git diff -- lib）。
 * 它要求工作树相对 HEAD 干净，而开发中的工作树本来就有未提交改动，
 * 在单测里无法构造出有意义的正例；该检查只在 CI 的干净检出上运行。
 * 第 17 条只钉住它的命令形态（intent-to-add、全部 map 排除、构建前清空 lib）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkExcludes } from '../scripts/generate-release-age-excludes.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(rootDir, file), 'utf-8');

/** 从 workflow YAML 里取出某个步骤的 run: | 块正文，去掉公共缩进。 */
function extractRunBlock(yamlText, stepName) {
  const lines = yamlText.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `- name: ${stepName}`);
  assert.ok(start >= 0, `workflow 中找不到步骤: ${stepName}`);
  const runIdx = lines.findIndex((line, i) => i > start && /^\s+run:\s*\|/.test(line));
  assert.ok(runIdx > start, `步骤 ${stepName} 必须带 run: | 块`);
  const indent = lines[runIdx].match(/^(\s*)run:/)[1].length + 2;
  const block = [];
  for (let i = runIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') {
      block.push('');
      continue;
    }
    if (!line.startsWith(' '.repeat(indent))) break;
    block.push(line.slice(indent));
  }
  return block.join('\n');
}

test('1. README 不写精确的单元测试计数', () => {
  // 计数随每次新增用例漂移，写进文档必然变成过时的假信息（本仓决策：文档不写精确计数）。
  for (const file of ['README.md', 'README.zh-CN.md']) {
    const text = read(file);
    assert.doesNotMatch(text, /\d+\s+unit tests/i, `${file} 不得写精确单元测试计数`);
    assert.doesNotMatch(text, /\d+\s*(个|条)?\s*单元测试/, `${file} 不得写精确单元测试计数`);
  }
});

test('2. 徽章与 engines.dsh 同源（update-badges --check 通过）', () => {
  const res = spawnSync(process.execPath, ['scripts/update-badges.mjs', '--check'], {
    cwd: rootDir,
    encoding: 'utf-8',
  });
  assert.equal(res.status, 0, `徽章已漂移，跑 node scripts/update-badges.mjs\n${res.stdout}${res.stderr}`);
});

test('3. pnpm-workspace.yaml 带非空的 packages 字段且含仓库根', () => {
  const lines = read('pnpm-workspace.yaml').split(/\r?\n/);
  const idx = lines.findIndex((line) => /^packages\s*:/.test(line));
  assert.ok(idx >= 0, 'pnpm-workspace.yaml 必须有 packages 字段，否则 workspace 命令报 packages field missing or empty');
  // 同时兼容行内写法 packages: ['.'] 与块写法 packages:\n  - '.'
  const value = [lines[idx].replace(/^packages\s*:/, '')];
  for (let i = idx + 1; i < lines.length && /^\s+\S/.test(lines[i]); i += 1) value.push(lines[i]);
  const joined = value.join(' ');
  assert.match(joined, /(^|[\s[,])['"]?\.(['"]?)(?=$|[\s,\]])/, `packages 必须包含仓库根 "."，实际为: ${joined.trim()}`);
});

test('4. publish.yml 的 tag 校验：错配必须失败、匹配必须通过', () => {
  const script = extractRunBlock(read('.github/workflows/publish.yml'), '校验 tag 与 package.json 版本一致');
  const { version } = JSON.parse(read('package.json'));
  const run = (refType, refName) =>
    spawnSync('bash', ['-c', script], {
      cwd: rootDir,
      encoding: 'utf-8',
      env: { ...process.env, GITHUB_REF_TYPE: refType, GITHUB_REF_NAME: refName },
    });

  const mismatch = run('tag', 'v0.0.0');
  assert.notEqual(mismatch.status, 0, '错配的 tag 必须让该步失败');
  assert.match(mismatch.stdout + mismatch.stderr, /::error::/, '错配时必须输出 ::error:: 注解');

  assert.equal(run('tag', `v${version}`).status, 0, '与 package.json 一致的 tag 必须通过');
  assert.equal(run('branch', 'main').status, 0, '非 tag 触发必须跳过而不是失败');
});

test('5. 待发布 tarball 清单包含关键文件', () => {
  // 与 ci.yml 的同名步骤同一判据：直接断言 npm 真实打出的清单，
  // 而不是 package.json 的 files 字段（npm 会自动带上 README* 等文件）。
  const res = spawnSync('npm pack --dry-run --json', {
    cwd: rootDir,
    shell: true,
    encoding: 'utf-8',
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(res.status, 0, `npm pack --dry-run 失败\n${res.stderr}`);
  const [manifest] = JSON.parse(res.stdout);
  const files = new Set(manifest.files.map((entry) => entry.path));
  for (const required of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml', 'README.zh-CN.md', 'docs/compatibility.md', 'dsh-ctxlift.png']) {
    assert.ok(files.has(required), `tarball 缺少 ${required}`);
  }
  assert.ok([...files].some((p) => /^locale\/.+\.json$/.test(p)), 'tarball 缺少 locale/*.json');

  // sourcemap 里写的是 ../../src/... 这类相对路径；源码不进包时，消费者拿到的映射全是死链。
  const maps = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js.map')) maps.push(full);
    }
  };
  walk(path.join(rootDir, 'lib'));
  assert.ok(maps.length > 0, 'lib/ 下必须有 sourcemap');
  for (const mapFile of maps) {
    const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    const mapDir = path.relative(rootDir, path.dirname(mapFile)).split(path.sep).join('/');
    for (const source of map.sources) {
      const resolved = path.posix.normalize(path.posix.join(mapDir, source));
      assert.ok(
        files.has(resolved),
        `${path.relative(rootDir, mapFile)} 指向 ${source}（解析为 ${resolved}），但 tarball 内没有该文件`
      );
    }
  }
});

test('6. README 全局层写明两个全局根、目录覆盖与 unlimited 免上限', () => {
  // 全局层有两个根：~/.dsh（受 globalPreference 选择）与 ~/.agents/AGENTS.md
  //（始终读 AGENTS.md，不受偏好影响）；两者都可被环境变量重定位。
  // 131072 只是 truncate 模式的默认预算，unlimited 模式下不生效。
  for (const file of ['README.md', 'README.zh-CN.md']) {
    const row = read(file)
      .split(/\r?\n/)
      .find((line) => line.trim().startsWith('|') && line.includes('globalPolicy'));
    assert.ok(row, `${file} 缺少 globalPolicy 配置行`);
    assert.match(row, /\.agents\/AGENTS\.md/, `${file} 全局行必须写明 ~/.agents/AGENTS.md`);
    assert.match(row, /DSH_HOME/, `${file} 全局行必须写明 $DSH_HOME 覆盖`);
    assert.match(row, /DSH_AGENTS_HOME/, `${file} 全局行必须写明 $DSH_AGENTS_HOME 覆盖`);
    assert.match(row, /truncate/, `${file} 全局行必须说明字节上限只在 truncate 模式生效`);
  }
});

test('7. CLAUDE.md 架构树与 src/ 实际文件一致，且不再提 typert.ts', {
  // CLAUDE.md 是本地记忆库，被 .gitignore 排除，干净检出（CI / 新克隆）上不存在。
  // 缺文件时跳过而不是失败：这条门禁只在有记忆库的开发机上才有判定对象。
  skip: !existsSync(path.join(rootDir, 'CLAUDE.md')) && 'CLAUDE.md 是本地记忆库（.gitignore），干净检出上不存在',
}, () => {
  const claude = read('CLAUDE.md');
  assert.ok(!claude.includes('typert.ts'), 'CLAUDE.md 不得再列不存在的 src/typert.ts');
  const stack = [path.join(rootDir, 'src')];
  const names = [];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else names.push(path.basename(full));
    }
  }
  for (const name of names) {
    assert.ok(claude.includes(name), `CLAUDE.md 架构树必须列出 src/ 下的 ${name}`);
  }
});

test('8. locale 字典不硬编码 ~/.dsh（DSH_HOME 下会显示假路径）', () => {
  for (const file of ['locale/zh.json', 'locale/en.json']) {
    assert.ok(!read(file).includes('~/.dsh'), `${file} 不得硬编码 ~/.dsh`);
  }
});

test('8b. locale 字典无死键：zh/en 键集一致，且每个键都被客户端构建脚本引用', () => {
  /** 把嵌套字典摊平成 "a.b.c" 键路径：meta 是嵌套对象，只比顶层键会漏掉内部字段。 */
  const flattenKeys = (value, prefix = '') =>
    Object.entries(value).flatMap(([key, child]) => {
      const full = prefix === '' ? key : `${prefix}.${key}`;
      return child !== null && typeof child === 'object' && !Array.isArray(child)
        ? flattenKeys(child, full)
        : [full];
    });

  const zh = flattenKeys(JSON.parse(read('locale/zh.json')));
  const en = flattenKeys(JSON.parse(read('locale/en.json')));
  assert.deepEqual(zh.sort(), en.sort(), 'zh/en 键集必须完全一致');

  const client = read('scripts/build-client.mjs');
  for (const key of zh) {
    // meta.title / meta.description 由宿主 package-meta 读取用于插件列表展示，
    // 不经 scripts/build-client.mjs 引用；其余界面文案必须都被客户端引用。
    if (key.startsWith('meta.')) continue;
    // 策略层标题与说明由 rowKey + ".title" / ".desc" 动态拼接，不在脚本里字面出现。
    if (/^policy\.[^.]+\.(title|desc)$/.test(key)) continue;
    assert.ok(client.includes(`"${key}"`), `locale 键 ${key} 未被客户端引用（死键）`);
  }
});

test('9. CLAUDE.md 的当前基线不落后于 package.json 的 DSH 开发依赖', {
  // 同第 7 条：没有本地记忆库时无从比对，跳过而非失败。
  skip: !existsSync(path.join(rootDir, 'CLAUDE.md')) && 'CLAUDE.md 是本地记忆库（.gitignore），干净检出上不存在',
}, () => {
  const { devDependencies } = JSON.parse(read('package.json'));
  const current = devDependencies['@deepseek-ai/dsh-typert-protocol'];
  const claude = read('CLAUDE.md');
  const marker = '### 0.4.0 系列';
  const start = claude.indexOf(marker);
  assert.ok(start >= 0, 'CLAUDE.md 必须有「0.4.0 系列」当前基线章节');
  const section = claude.slice(start + marker.length).split('\n### ')[0];
  assert.ok(section.includes(current), `当前基线必须写出 package.json 的 ${current}`);
  assert.ok(!section.includes('0.3.0-rc.2'), '当前基线不得残留旧版本 0.3.0-rc.2');
});

test('10. 中英 README 功能列表都写图标契约', () => {
  for (const file of ['README.md', 'README.zh-CN.md']) {
    const text = read(file);
    assert.ok(text.includes('512x512'), `${file} 必须写 512x512`);
    assert.ok(text.includes('256 KiB'), `${file} 必须写宿主 256 KiB 上限`);
    assert.ok(text.includes('MAX_ICON_BYTES'), `${file} 必须写 MAX_ICON_BYTES`);
  }
});

test('11. cordis / schemastery 的 dev 声明不低于 peer 下界，锁文件与声明同步', () => {
  // dev 低于 peer 会让类型与运行时错代（与 React 版本线门禁同一类问题）；
  // 锁文件 specifier 与 package.json 不一致 = 改了声明却没跑 pnpm install。
  const pkg = JSON.parse(read('package.json'));
  const lock = read('pnpm-lock.yaml');
  for (const name of ['@deepseek-ai/cordis', '@deepseek-ai/schemastery']) {
    const dev = pkg.devDependencies[name];
    const peer = pkg.peerDependencies[name];
    assert.ok(dev && peer, `${name} 必须同时出现在 devDependencies 与 peerDependencies`);
    const devFloor = dev.match(/(\d+)\.(\d+)\.(\d+)/);
    const peerFloor = peer.match(/(\d+)\.(\d+)\.(\d+)/);
    assert.ok(devFloor && peerFloor, `${name} 的声明必须是带比较符的版本范围`);
    const [dMa, dMi, dPa] = devFloor.slice(1).map(Number);
    const [pMa, pMi, pPa] = peerFloor.slice(1).map(Number);
    assert.equal(dMa, pMa, `${name} 的 dev 与 peer 必须同一主版本`);
    assert.ok(
      dMi > pMi || (dMi === pMi && dPa >= pPa),
      `${name} 的 dev 下界 ${dev} 不得低于 peer 下界 ${peer}`,
    );
    assert.ok(
      lock.includes(`specifier: ${dev}`),
      `pnpm-lock.yaml 未按当前声明 ${dev} 解析 ${name}：请运行 pnpm install`,
    );
  }
});

test('12. CONTRIBUTING 的 Node 要求与 engines.node 同源，不再承诺 Node >= 20', () => {
  // engines.node 是唯一事实来源；CONTRIBUTING 曾写 Node >= 20，
  // 而 CI 与 README 都只支持 24 以上，等于承诺一个从未被验证的运行时。
  const { engines } = JSON.parse(read('package.json'));
  const contributing = read('CONTRIBUTING.md');
  assert.doesNotMatch(contributing, /Node\s*>=\s*20/, 'CONTRIBUTING 不得再写 Node >= 20');
  assert.ok(
    contributing.includes(engines.node),
    `CONTRIBUTING 必须写出 engines.node 的原文 ${engines.node}`,
  );
});

test('13. CHANGELOG 的保存回调说明与实际机制一致（latestInfo，不得再写 infoRef）', () => {
  // 文档写错机制比不写更糟：读者会去代码里找根本不存在的 infoRef。
  const changelog = read('CHANGELOG.md');
  const start = changelog.indexOf('## [Unreleased]');
  const end = changelog.indexOf('\n## [', start + 1);
  assert.ok(start >= 0 && end > start, 'CHANGELOG 必须有 Unreleased 段');
  const unreleased = changelog.slice(start, end);
  assert.ok(!unreleased.includes('infoRef'), 'Unreleased 不得声称使用 infoRef');
  assert.ok(unreleased.includes('latestInfo()'), 'Unreleased 必须写实际机制 latestInfo()');
  assert.ok(unreleased.includes('readGlobal'), 'Unreleased 必须说明同步快照来自 readGlobal');
  // 代码侧确实没有 infoRef：文档与实现一起守着这条事实。
  assert.ok(!read('scripts/build-client.mjs').includes('infoRef'), 'build-client 不得引入 infoRef');
});

/**
 * 提取文本里所有 semver.satisfies(...) 调用的实参列表。
 *
 * 必须跟踪引号与反斜杠转义：range 常写成 '>=0.2.0, <0.4.0'，引号内的逗号
 * 不是实参分隔符。只按顶层逗号切分会把它当成三个参数，恰好放过本门禁
 * 要拦的两参写法。
 */
function parseSatisfiesArgs(text) {
  const calls = [];
  for (const match of text.matchAll(/semver\.satisfies\(/g)) {
    let depth = 1;
    let current = '';
    let quote = null;
    const args = [];
    for (let i = match.index + match[0].length; i < text.length && depth > 0; i += 1) {
      const ch = text[i];
      if (quote !== null) {
        current += ch;
        if (ch === '\\' && i + 1 < text.length) {
          // 转义序列整体收进当前实参，引号状态不变。
          i += 1;
          current += text[i];
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        quote = ch;
        current += ch;
        continue;
      }
      if (ch === '(' || ch === '{' || ch === '[') depth += 1;
      else if (ch === ')' || ch === '}' || ch === ']') depth -= 1;
      if (depth === 0) break;
      if (ch === ',' && depth === 1) {
        args.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    args.push(current.trim());
    calls.push(args);
  }
  return calls;
}

/** 每个 satisfies 调用都必须是三参（version, range, options）。 */
function assertAllSatisfiesCallsHaveVersion(calls) {
  for (const args of calls) {
    assert.equal(
      args.length,
      3,
      `satisfies 必须三个参数（version, range, options），实际：${args.join(' | ')}`,
    );
  }
}

test('14. compatibility.md 的 semver.satisfies 示例必须带 version 参数', () => {
  // semver 的签名是 satisfies(version, range, options)：漏掉 version 会把 range 当版本传，
  // 判定结果毫无意义。逐个取出实参（引号外的顶层逗号才分隔），任何两参写法都报红。
  const text = read('docs/compatibility.md');
  const calls = parseSatisfiesArgs(text);
  assert.ok(calls.length > 0, '文档必须至少有一个 satisfies 示例');
  assertAllSatisfiesCallsHaveVersion(calls);
});

test('14b. satisfies 实参解析器自检：引号内的逗号不是分隔符', () => {
  // 两参且 range 含逗号：朴素切分会得到 3 段，门禁就会假绿放过它。
  const twoArgs = parseSatisfiesArgs("semver.satisfies('0.3.0', '>=0.2.0, <0.4.0')");
  assert.deepEqual(twoArgs.map((args) => args.length), [2], '引号内的逗号不得被当作实参分隔符');
  assert.throws(() => assertAllSatisfiesCallsHaveVersion(twoArgs), /三个参数/, '两参写法必须被门禁判红');

  // 正常三参（range 含逗号）仍必须通过。
  const threeArgs = parseSatisfiesArgs(
    'semver.satisfies("0.3.0", ">=0.2.0, <0.4.0", { includePrerelease: true })',
  );
  assert.deepEqual(threeArgs.map((args) => args.length), [3]);
  assert.doesNotThrow(() => assertAllSatisfiesCallsHaveVersion(threeArgs));

  // 嵌套括号与转义引号不得打断参数边界。
  const nested = parseSatisfiesArgs("semver.satisfies('0.3.0', '>=0.2.0', { note: 'a,b', loose: f('x,y') })");
  assert.deepEqual(nested.map((args) => args.length), [3]);
});

test('15. compatibility.md 不再把 0.3.0-rc.2 写成「当前官方最新发布」', () => {
  // 时效声明会过期：rc.2 只是当时的最新发布，写死「当前」会让读者低估适配跨度。
  const text = read('docs/compatibility.md');
  assert.ok(!text.includes('当前官方最新'), '文档不得再把某一版写成「当前官方最新」');
  assert.ok(text.includes('0.3.0-rc.2'), '历史事实（字面 >=0.3.0 会拒 rc.2）必须保留');
});

test('16. README 的卖点前提写成官方分链预算，而非单一全局预算', () => {
  // 官方 agent-instructions 的 maxBytes 是按链（user-global、project）各计一份，
  // 不是所有指令文件共用一个全局预算；卖点必须建立在真实前提上。
  for (const [file, stalePattern, chainPattern] of [
    ['README.md', /shares one global byte budget/i, /chain/i],
    ['README.zh-CN.md', /共用一个全局字节预算/, /链/],
  ]) {
    const text = read(file);
    assert.doesNotMatch(text, stalePattern, `${file} 不得再称官方所有指令文件共用一个预算`);
    const paragraph = text
      .split(/\r?\n\r?\n/)
      .find((block) => block.includes('agent-instructions'));
    assert.ok(paragraph, `${file} 必须有介绍官方 agent-instructions 的段落`);
    assert.match(paragraph, /maxBytes/, `${file} 必须写明每条链各一份 maxBytes 预算`);
    assert.match(paragraph, chainPattern, `${file} 必须说明预算按链分配`);
    assert.match(paragraph, /AGENTS\.md/, `${file} 必须保留「全局 AGENTS.md 最先被丢」的论点`);
  }
});

test('17. ci.yml 的产物对账覆盖未跟踪文件、排除全部 map，且构建前清空 lib', () => {
  // git diff 只比较已跟踪文件：不 intent-to-add 时，新增产物对门禁不可见；
  // 不排除顶层 lib/*.map 时，跨平台路径差异会在干净提交上误红；
  // 不先清空 lib 时，「源文件已删、旧产物仍在」永远比对不到。
  const ci = read('.github/workflows/ci.yml');
  const diffLine = ci
    .split(/\r?\n/)
    .find((line) => line.includes('git diff --exit-code') && line.includes('-- lib'));
  assert.ok(diffLine, 'ci.yml 必须有 lib 产物对账步骤');
  assert.match(diffLine, /git add --intent-to-add lib/, '对账前必须 intent-to-add，否则新增产物不可见');
  assert.ok(diffLine.includes("':!lib/*.map'"), '必须排除顶层 lib/*.map');
  assert.ok(diffLine.includes("':!lib/**/*.map'"), '必须排除嵌套 lib/**/*.map');
  assert.match(ci, /rm -rf lib && pnpm build/, '构建前必须清空 lib，否则遗留产物比对不到');
  // B-F05：CI 必须用固定 0.4.0-alpha.1 宿主包真实执行权威兼容判定，不能依赖 runner 碰巧带宿主。
  for (const token of [
    'DSH_APP_BOOT',
    'CTXLIFT_REQUIRE_HOST_BOOT',
    '@deepseek-ai/dsh-app-boot@0.4.0-alpha.1',
    'test/engines-range.test.mjs'
  ]) {
    assert.ok(ci.includes(token), `ci.yml 必须包含权威宿主判定要素: ${token}`);
  }
  assert.match(
    ci,
    /--ignore-scripts @deepseek-ai\/dsh-app-boot@0\.4\.0-alpha\.1/,
    'CI 必须固定版本安装 0.4.0-alpha.1 宿主包且不执行安装脚本'
  );
});

test('18. Unreleased 标注破坏性时，声明的下一版必须是 minor 或 major 递增', () => {
  // engines.node 收窄这类破坏性变更若以 patch 发布，Node 20/22 用户会被静默断供：
  // 版本号是他们唯一的提前信号，所以 Unreleased 段必须显式声明下一版，且级别不能是 patch。
  const changelog = read('CHANGELOG.md');
  const start = changelog.indexOf('## [Unreleased]');
  const end = changelog.indexOf('\n## [', start + 1);
  assert.ok(start >= 0 && end > start, 'CHANGELOG 必须有 Unreleased 段');
  const unreleased = changelog.slice(start, end);
  if (!unreleased.includes('破坏性')) return;
  const declared = unreleased.match(/下一版：\s*(\d+)\.(\d+)\.(\d+)/);
  assert.ok(declared, 'Unreleased 含破坏性变更时，段首必须写一行「下一版：X.Y.Z」');
  const { version } = JSON.parse(read('package.json'));
  const [curMajor, curMinor] = version.split('.').map(Number);
  const [nextMajor, nextMinor] = declared.slice(1).map(Number);
  const nextVersion = declared.slice(1, 4).join('.');
  assert.ok(
    nextMajor > curMajor || (nextMajor === curMajor && nextMinor > curMinor),
    `当前 ${version} 含破坏性变更，下一版 ${nextVersion} 必须是 minor 或 major 递增，不能是 patch`,
  );
});

test('19. CHANGELOG [Unreleased] 的转义函数名与 remove 语义与现码一致', () => {
  const changelog = read('CHANGELOG.md');
  const start = changelog.indexOf('## [Unreleased]');
  const end = changelog.indexOf('\n## [', start + 1);
  assert.ok(start >= 0 && end > start, 'CHANGELOG 必须有 Unreleased 段');
  const unreleased = changelog.slice(start, end);
  assert.ok(!/\bescapeFrameBody\b/.test(unreleased), 'Unreleased 不得写不存在的 escapeFrameBody');
  assert.ok(unreleased.includes('escapeInstructionFrameBody'), 'Unreleased 必须写实际导出 escapeInstructionFrameBody');
  assert.doesNotMatch(unreleased, /含\s*remove[^。\n]*回退全量/, 'Unreleased 不得声称含 remove 回退全量');
  assert.match(
    read('src/engine/render.ts'),
    /export function escapeInstructionFrameBody\s*\(/,
    '文档函数名必须与真实导出一致'
  );
});

test('20. minimumReleaseAgeExclude 与 pnpm-lock.yaml 的实际解析版本逐一对应', () => {
  // 这张表是供应链年龄门的白名单：漏一项，启用 minimumReleaseAge 后安装会被拒绝；
  // 多一项旧版本，则说明清单停留在上一代依赖。
  const workspace = read('pnpm-workspace.yaml');
  const lock = read('pnpm-lock.yaml');
  const problems = checkExcludes(workspace, lock);
  assert.deepEqual(problems, [], `豁免清单与锁文件不一致：\n${problems.join('\n')}`);

  // 可失败检验：删掉 cordis 当前版本这一条，校验必须报红。
  const broken = workspace.replace(/^ {2}- '@deepseek-ai\/cordis@[^']+'\n/m, '');
  assert.notEqual(broken, workspace, 'workspace 中必须存在 cordis 豁免条目');
  assert.ok(
    checkExcludes(broken, lock).some((problem) => problem.includes('@deepseek-ai/cordis')),
    '删掉 cordis 条目后校验必须报红'
  );
});

test('21. 读者文档不把本地记忆库 CLAUDE.md 当入口', () => {
  // CLAUDE.md 被 .gitignore 排除、也不随包发布：干净克隆与 npm 用户根本读不到它。
  // 读者入口必须是已跟踪、随包发布的文件（README / CONTRIBUTING / docs）。
  for (const file of ['README.md', 'README.zh-CN.md', 'CONTRIBUTING.md', 'docs/compatibility.md']) {
    assert.doesNotMatch(
      read(file),
      /CLAUDE\.md`?\s*(第[一二三四五六七八九十]+节|section\s+\d)/i,
      `${file} 不得引用 CLAUDE.md 的章节作为读者入口`
    );
  }
});

test('22. 复合指纹的文档口径是 SHA-256（SHA-1 只用于 contentHash/baseHash）', () => {
  for (const file of ['CONTRIBUTING.md', 'test/verify-real-instance.mjs']) {
    assert.doesNotMatch(read(file), /SHA-1 复合指纹/, `${file} 仍把复合指纹写成 SHA-1`);
  }
  assert.match(read('CONTRIBUTING.md'), /SHA-256 复合指纹/, 'CONTRIBUTING 必须写明复合指纹是 SHA-256');
});

test('23. src/index.ts 头注释描述现有幂等判据，不再提已删除的会话表面去重闸', () => {
  const source = read('src/index.ts');
  assert.ok(!source.includes('surfaceAlreadyHas'), '不得再提已删除的 surfaceAlreadyHas');
  assert.ok(!source.includes('会话表面去重闸'), '不得再描述已删除的会话表面去重闸');
  assert.match(source, /currentText === targetText/, '应描述 coordinator 的幂等判据');
});

test('24. 文档不再把「缺 Config」写成插件不激活', () => {
  // cordis 的 resolveConfig 在运行时没有 Config 时原样返回配置并继续加载；
  // 设置页只是跳过没有 Schema 的条目。缺 Config ≠ 停用插件。
  const wrong = [/缺\s*Config[^。\n]{0,40}不激活/, /missing Config[^.\n]{0,80}never activates/i];
  for (const file of ['README.md', 'README.zh-CN.md', 'CONTRIBUTING.md', 'docs/compatibility.md']) {
    for (const pattern of wrong) {
      assert.doesNotMatch(read(file), pattern, `${file} 仍声称缺 Config 会让插件不激活`);
    }
  }
  assert.match(read('README.md'), /plugin still loads/, 'README 必须写明插件仍加载');
  assert.match(read('README.zh-CN.md'), /插件仍会加载/, '中文 README 必须写明插件仍加载');
  assert.match(read('CONTRIBUTING.md'), /Config 缺省只影响 settings 命名空间/, 'CONTRIBUTING 必须改正契约');
});

test('25. 门禁与 CI 直接引用的测试文件必须已入库', () => {
  // 未跟踪文件在本地照样存在、测试照样跑绿，但干净检出（CI / 新克隆）上会直接模块找不到：
  // 本文件 import 生成脚本、ci.yml 直接运行状态机用例、files.test.mjs 断言子进程脚本存在。
  const referenced = [
    'scripts/generate-release-age-excludes.mjs',
    'test/host-state-machine.test.mjs',
    'test/save-stale-lock-child.mjs',
  ];
  for (const file of referenced) {
    const res = spawnSync('git', ['ls-files', '--error-unmatch', '--', file], {
      cwd: rootDir,
      encoding: 'utf-8',
    });
    assert.equal(res.status, 0, `${file} 必须已入库（git add），否则干净检出上相关门禁 / CI 会失败`);
  }
});

test('26. Node 徽章与 engines.node 同源', () => {
  // Node 徽章是手写文本，engines.node 一改就会静默留下旧承诺；按 shields.io 的编码规则反查。
  const { engines } = JSON.parse(read('package.json'));
  const encoded = encodeURIComponent(engines.node);
  for (const file of ['README.md', 'README.zh-CN.md']) {
    assert.ok(
      read(file).includes(`badge/node-${encoded}-`),
      `${file} 的 Node 徽章必须与 engines.node（${engines.node}）同源：应包含 badge/node-${encoded}-`,
    );
  }
});

test('27. README 的 pnpm test 注释与 package.json 的 test 脚本一致', () => {
  // 注释只写 node --test 会让读者以为跑的是已提交的 lib 产物，排查「改了 src 为什么没生效」时被误导。
  const { scripts } = JSON.parse(read('package.json'));
  for (const file of ['README.md', 'README.zh-CN.md']) {
    const line = read(file)
      .split(/\r?\n/)
      .find((entry) => /^pnpm test\s+#/.test(entry));
    assert.ok(line, `${file} 必须有 pnpm test 的注释行`);
    assert.ok(line.includes(scripts.test), `${file} 的 pnpm test 注释必须与 package.json 的 "${scripts.test}" 一致`);
  }
});

test('28. compatibility.md 核验清单用 pnpm 且脚本名存在', () => {
  // 仓库只带 pnpm 锁文件，文档却写 npm 命令：混用可能在根上生成 package-lock.json。
  const section = read('docs/compatibility.md')
    .split('## 四、升级宿主后的核验清单')[1]
    .split('\n## ')[0];
  assert.ok(section, 'compatibility.md 必须有「四、升级宿主后的核验清单」一节');
  assert.doesNotMatch(section, /\bnpm\s/, '核验清单不得再出现 npm 命令');
  const { scripts } = JSON.parse(read('package.json'));
  for (const name of ['test:integration', 'test']) {
    assert.ok(section.includes(`pnpm ${name}`), `核验清单必须写 pnpm ${name}`);
    assert.ok(scripts[name], `package.json 必须存在脚本 ${name}`);
  }
});
