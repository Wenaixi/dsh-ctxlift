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
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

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
  for (const required of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml', 'README.zh-CN.md', 'dsh-ctxlift.png']) {
    assert.ok(files.has(required), `tarball 缺少 ${required}`);
  }
  assert.ok([...files].some((p) => /^locale\/.+\.json$/.test(p)), 'tarball 缺少 locale/*.json');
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

test('7. CLAUDE.md 架构树与 src/ 实际文件一致，且不再提 typert.ts', () => {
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

test('9. CLAUDE.md 的当前基线不落后于 package.json 的 DSH 开发依赖', () => {
  const { devDependencies } = JSON.parse(read('package.json'));
  const current = devDependencies['@deepseek-ai/dsh-typert-protocol'];
  const claude = read('CLAUDE.md');
  const marker = '### 0.3.0 系列';
  const start = claude.indexOf(marker);
  assert.ok(start >= 0, 'CLAUDE.md 必须有「0.3.0 系列」当前基线章节');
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
