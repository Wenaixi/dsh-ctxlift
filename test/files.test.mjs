import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  resolveGlobalInstructionFile,
  discoverInstructionFiles,
  findProjectRoot,
  getDshHomeDir,
  getAgentsHomeDir,
  saveGlobalInstructionFile,
  dshHomeDisplay,
  agentsHomeDisplay,
  readInstructionFile,
  clearInstructionFileCache,
  instructionFileCacheEntries,
  MAX_SOURCE_BYTES
} from '../lib/engine/files.js';
import { InstructionsGuardService } from '../lib/remote.js';
import { renderGranularInstructionSet } from '../lib/engine/render.js';
import { DEFAULT_CONFIG } from '../lib/config.js';
import { Context } from '@deepseek-ai/cordis';

test('Global file discovery supports AGENTS.md, CLAUDE.md and auto mode', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-global-'));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1. 当两个文件都不存在时
  const resEmpty = resolveGlobalInstructionFile('auto', tmpDir);
  assert.equal(resEmpty.exists, false);
  assert.equal(resEmpty.activeFilename, 'AGENTS.md');

  // 2. 仅创建 CLAUDE.md
  const claudePath = path.join(tmpDir, 'CLAUDE.md');
  fs.writeFileSync(claudePath, '# Global Claude Instructions', 'utf-8');

  // 在 auto 模式下应该自动识别并优先启用存在的 CLAUDE.md
  const resClaude = resolveGlobalInstructionFile('auto', tmpDir);
  assert.equal(resClaude.exists, true);
  assert.equal(resClaude.activeFilename, 'CLAUDE.md');
  assert.equal(resClaude.content, '# Global Claude Instructions');

  // 3. 显式指定偏好为 AGENTS.md（即便不存在）
  const resPreferAgents = resolveGlobalInstructionFile('AGENTS.md', tmpDir);
  assert.equal(resPreferAgents.exists, false);
  assert.equal(resPreferAgents.activeFilename, 'AGENTS.md');

  // 4. 同时创建 AGENTS.md
  const agentsPath = path.join(tmpDir, 'AGENTS.md');
  fs.writeFileSync(agentsPath, '# Global Agents Instructions', 'utf-8');

  // 当两者都存在时，指定 CLAUDE.md 偏好
  const resPreferClaude = resolveGlobalInstructionFile('CLAUDE.md', tmpDir);
  assert.equal(resPreferClaude.exists, true);
  assert.equal(resPreferClaude.activeFilename, 'CLAUDE.md');
  assert.equal(resPreferClaude.content, '# Global Claude Instructions');
});

test('Project file discovery distinguishes root and nested instructions', (t) => {
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-proj-'));
  const emptyGlobalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-empty-global-'));
  t.after(() => {
    fs.rmSync(tmpProject, { recursive: true, force: true });
    fs.rmSync(emptyGlobalDir, { recursive: true, force: true });
  });

  // 创建项目根目录特征标记 (.git)
  fs.mkdirSync(path.join(tmpProject, '.git'), { recursive: true });

  // 创建根目录文件
  fs.writeFileSync(path.join(tmpProject, 'CLAUDE.md'), 'Root Claude', 'utf-8');
  fs.writeFileSync(path.join(tmpProject, 'AGENTS.md'), 'Root Agents', 'utf-8');

  // 创建子目录文件
  const subDir = path.join(tmpProject, 'packages', 'core');
  fs.mkdirSync(subDir, { recursive: true });
  fs.writeFileSync(path.join(subDir, 'AGENTS.md'), 'Sub Agents', 'utf-8');

  // 模拟当前会话处于子目录 packages/core 下执行
  const files = discoverInstructionFiles(subDir, 'auto', emptyGlobalDir, emptyGlobalDir);
  assert.equal(files.length, 3);

  const rootClaude = files.find(f => f.category === 'project-claude');
  assert.ok(rootClaude);
  assert.equal(rootClaude.content, 'Root Claude');

  const rootAgents = files.find(f => f.category === 'project-agents');
  assert.ok(rootAgents);
  assert.equal(rootAgents.content, 'Root Agents');

  const subFile = files.find(f => f.category === 'subdirectory');
  assert.ok(subFile);
  assert.equal(subFile.content, 'Sub Agents');
});

test('findProjectRoot halts at home directory boundary and excludes home itself', (t) => {
  // 用临时假家目录而不是真实 ~：真实 ~/Documents 在 CI（/home/runner）通常不存在，
  // 第二半断言曾被 if (fs.existsSync(...)) 包裹而静默消失，边界逻辑等于没测。
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-home-boundary-'));
  const fakeHome = path.join(outer, 'home');
  const docs = path.join(fakeHome, 'Documents');
  fs.mkdirSync(docs, { recursive: true });
  // 家目录里常见的配置标记：没有边界判定时，docs 会一路向上命中它而被归到家目录。
  fs.mkdirSync(path.join(fakeHome, '.dsh'), { recursive: true });
  t.mock.method(os, 'homedir', () => fakeHome);
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));

  // 1. 家目录的普通子目录（无标记）回退到该子目录自身，不向上穿透到家目录
  assert.equal(findProjectRoot(docs), docs);

  // 2. 家目录本身绝不能被当做项目根：明确宣告「无项目根」
  assert.equal(findProjectRoot(fakeHome), undefined);
});

test('Windows 大小写变体下家目录仍不是项目根，~/CLAUDE.md 不被注入', { skip: process.platform !== 'win32' }, (t) => {
  // Windows 路径大小写不敏感：C:\Users\X 与 c:\users\x 是同一个目录。
  // 早期实现用字符串全等判家目录，大小写变体下循环不在家目录 break，
  // 命中家目录里的 .dsh 标记就把家目录当项目根，~/CLAUDE.md 被当项目指令加载。
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-home-outer-'));
  const fakeHome = path.join(outer, 'FakeHome');
  const emptyGlobalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-empty-global-'));
  const originalHomedir = os.homedir;
  t.after(() => {
    os.homedir = originalHomedir;
    fs.rmSync(outer, { recursive: true, force: true });
    fs.rmSync(emptyGlobalDir, { recursive: true, force: true });
  });

  fs.mkdirSync(path.join(fakeHome, '.dsh'), { recursive: true });
  fs.writeFileSync(path.join(fakeHome, 'CLAUDE.md'), '# 家目录全局记忆\n', 'utf-8');

  const lowerHome = fakeHome.toLowerCase();
  assert.notEqual(lowerHome, fakeHome, '临时路径必须含大写字母，否则大小写变体无从谈起');

  // 让被测模块看到的家目录是真实大小写的 fakeHome，而入参是它的小写变体
  os.homedir = () => fakeHome;

  assert.equal(
    findProjectRoot(lowerHome),
    undefined,
    '大小写变体也必须在家目录处停住并宣告无项目根'
  );

  const files = discoverInstructionFiles(lowerHome, 'auto', emptyGlobalDir, emptyGlobalDir);
  const homeClaude = files.find(
    (f) => path.resolve(f.path).toLowerCase() === path.join(fakeHome, 'CLAUDE.md').toLowerCase()
  );
  assert.equal(homeClaude, undefined, '大小写变体下 ~/CLAUDE.md 也绝不能被注入');
});

test('家目录是符号链接/junction 时 findProjectRoot 仍在家目录处停住', (t) => {
  // HOME / USERPROFILE 本身可能是一条链接：同一目录存在「链接拼写」与
  // 「真实拼写」两种路径。词法比较会把真实家目录当成普通目录，家目录里的
  // .dsh 标记进而让它被认成项目根，~/CLAUDE.md 被当作项目指令注入。
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-home-link-'));
  const realHome = path.join(outer, 'real-home');
  const linkedHome = path.join(outer, 'linked-home');
  const sub = path.join(realHome, 'work', 'sub');
  fs.mkdirSync(sub, { recursive: true });
  fs.mkdirSync(path.join(realHome, '.dsh'), { recursive: true });
  // Windows 用 junction 免管理员权限；POSIX 用目录符号链接。
  fs.symlinkSync(realHome, linkedHome, process.platform === 'win32' ? 'junction' : 'dir');

  const originalHomedir = os.homedir;
  os.homedir = () => linkedHome;
  t.after(() => {
    os.homedir = originalHomedir;
    fs.rmSync(outer, { recursive: true, force: true });
  });

  const root = findProjectRoot(sub);
  assert.notEqual(path.resolve(root), path.resolve(realHome), '真实家目录绝不能被当作项目根');
  assert.equal(path.resolve(root), path.resolve(sub), '无项目标记时应回退到起点自身');
});

test('darwin 大小写不敏感文件系统上家目录拼写变体仍被识别', { skip: process.platform !== 'darwin' }, (t) => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-home-case-'));
  const fakeHome = path.join(outer, 'HomeCase');
  const sub = path.join(fakeHome, 'sub');
  fs.mkdirSync(sub, { recursive: true });
  fs.mkdirSync(path.join(fakeHome, '.dsh'), { recursive: true });

  const originalHomedir = os.homedir;
  os.homedir = () => fakeHome;
  t.after(() => {
    os.homedir = originalHomedir;
    fs.rmSync(outer, { recursive: true, force: true });
  });

  // macOS 默认文件系统大小写不敏感：家目录的小写拼写必须与真实拼写等价。
  assert.notEqual(path.resolve(findProjectRoot(sub)), path.resolve(fakeHome));
  assert.equal(findProjectRoot(fakeHome.toLowerCase()), undefined);
});

test('discoverInstructionFiles never loads ~/CLAUDE.md when cwd is home directory', (t) => {
  // 必须用假家目录：真实 ~/CLAUDE.md 通常不存在，家目录分支又被整体跳过，
  // 列表几乎总是空的，而空数组上的 find 永远返回 undefined——即使
  // findProjectRoot 回归成把家目录当项目根，断言也照样通过（空断言）。
  // 假家目录里同时放 .dsh 标记与 CLAUDE.md，回归一旦发生必然命中。
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-home-iso-'));
  const fakeHome = path.join(outer, 'home');
  const emptyGlobalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-empty-global-'));
  const originalHomedir = os.homedir;
  t.after(() => {
    os.homedir = originalHomedir;
    fs.rmSync(outer, { recursive: true, force: true });
    fs.rmSync(emptyGlobalDir, { recursive: true, force: true });
  });

  fs.mkdirSync(path.join(fakeHome, '.dsh'), { recursive: true });
  fs.writeFileSync(path.join(fakeHome, 'CLAUDE.md'), '# 家目录全局记忆\n', 'utf-8');
  os.homedir = () => fakeHome;

  // 负向：会话 cwd 就是家目录时，~/CLAUDE.md 绝不能被当作项目或子目录指令
  const filesAtHome = discoverInstructionFiles(fakeHome, 'auto', emptyGlobalDir, emptyGlobalDir);
  const homeClaude = filesAtHome.find(
    (f) => path.resolve(f.path) === path.resolve(path.join(fakeHome, 'CLAUDE.md'))
  );
  assert.equal(homeClaude, undefined, '~/CLAUDE.md must NEVER be loaded when cwd is home');

  // 正向对照：扫描本身必须还在工作。项目根带 .git，子目录放 CLAUDE.md，
  // 从子目录启动时必须能找到它，否则上面的「没找到」可能只是扫描坏了。
  const project = path.join(fakeHome, 'project');
  const sub = path.join(project, 'sub');
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'CLAUDE.md'), '# 子目录真实指令\n', 'utf-8');
  const filesInProject = discoverInstructionFiles(sub, 'auto', emptyGlobalDir, emptyGlobalDir);
  const subClaude = filesInProject.find(
    (f) => path.resolve(f.path) === path.resolve(path.join(sub, 'CLAUDE.md'))
  );
  assert.ok(subClaude, '正向对照：项目子目录里的 CLAUDE.md 必须能被发现');
});

test('discoverInstructionFiles loads AGENTS.md from the shared ~/.agents root', (t) => {
  const tmpDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-dshhome-'));
  const tmpAgentsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-agentshome-'));
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-proj-'));
  t.after(() => {
    for (const d of [tmpDshHome, tmpAgentsHome, tmpProject]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  fs.writeFileSync(path.join(tmpAgentsHome, 'AGENTS.md'), 'Shared agents rule', 'utf-8');
  fs.mkdirSync(path.join(tmpProject, '.git'), { recursive: true });

  const files = discoverInstructionFiles(tmpProject, 'auto', tmpDshHome, tmpAgentsHome);
  const shared = files.find((f) => f.path === path.join(tmpAgentsHome, 'AGENTS.md'));
  assert.ok(shared, '~/.agents/AGENTS.md must be discovered as a global root');
  assert.equal(shared.category, 'global');
  assert.equal(shared.content, 'Shared agents rule');
  // 自定义 agents 根不是默认值，展示用环境变量名而不是绝对路径
  assert.equal(shared.displayPath, '$DSH_AGENTS_HOME/AGENTS.md');
});

test('discoverInstructionFiles dedupes identical content across the two global roots', (t) => {
  const tmpDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-dshhome-'));
  const tmpAgentsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-agentshome-'));
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-proj-'));
  t.after(() => {
    for (const d of [tmpDshHome, tmpAgentsHome, tmpProject]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  const same = 'Same rule body\n';
  fs.writeFileSync(path.join(tmpDshHome, 'AGENTS.md'), same, 'utf-8');
  fs.writeFileSync(path.join(tmpAgentsHome, 'AGENTS.md'), same, 'utf-8');
  fs.mkdirSync(path.join(tmpProject, '.git'), { recursive: true });

  const files = discoverInstructionFiles(tmpProject, 'auto', tmpDshHome, tmpAgentsHome);
  const globals = files.filter((f) => f.category === 'global');
  assert.equal(globals.length, 1, 'identical global content must render only once');
  // 自定义 dsh 根不是默认值，展示用环境变量名而不是绝对路径
  assert.equal(globals[0].displayPath, '$DSH_HOME/AGENTS.md', 'the dsh-home copy wins');
});

test('discoverInstructionFiles walks every ancestor layer from project root to cwd', (t) => {
  const tmpDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-dshhome-'));
  const tmpAgentsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-agentshome-'));
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-proj-'));
  t.after(() => {
    for (const d of [tmpDshHome, tmpAgentsHome, tmpProject]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  fs.mkdirSync(path.join(tmpProject, '.git'), { recursive: true });
  fs.writeFileSync(path.join(tmpProject, 'AGENTS.md'), 'Root', 'utf-8');
  const mid = path.join(tmpProject, 'packages');
  const deep = path.join(mid, 'core');
  fs.mkdirSync(deep, { recursive: true });
  fs.writeFileSync(path.join(mid, 'AGENTS.md'), 'Mid layer', 'utf-8');
  fs.writeFileSync(path.join(deep, 'AGENTS.md'), 'Leaf', 'utf-8');

  const files = discoverInstructionFiles(deep, 'auto', tmpDshHome, tmpAgentsHome);
  const middles = files.filter((f) => f.category === 'subdirectory');
  const paths = middles.map((f) => f.displayPath).sort();
  assert.deepEqual(paths, ['packages/AGENTS.md', 'packages/core/AGENTS.md']);
  const midFile = middles.find((f) => f.displayPath === 'packages/AGENTS.md');
  assert.equal(midFile.content, 'Mid layer');
});

test('discoverInstructionFiles 不把以 .. 开头的目录名误判成非后代', (t) => {
  const tmpDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-dshhome-'));
  const tmpAgentsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-agentshome-'));
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-proj-'));
  t.after(() => {
    for (const d of [tmpDshHome, tmpAgentsHome, tmpProject]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  fs.mkdirSync(path.join(tmpProject, '.git'), { recursive: true });
  // 目录名以两个点开头是合法的；早期实现用 rel.startsWith('..') 判断非后代，
  // 会把这类目录连同其下的 AGENTS.md 一起漏掉。
  const dotdot = path.join(tmpProject, '..foo');
  fs.mkdirSync(dotdot, { recursive: true });
  fs.writeFileSync(path.join(dotdot, 'AGENTS.md'), 'Dotdot dir rule', 'utf-8');
  // 关键：cwd 必须在 ..foo 里面，这样 projectRoot 才是外层项目、
  // 才会走到「子目录扫描」分支（cwd 等于根时走的是另一条路径）。
  const inner = path.join(dotdot, 'inner');
  fs.mkdirSync(inner, { recursive: true });

  const files = discoverInstructionFiles(inner, 'auto', tmpDshHome, tmpAgentsHome);
  const hit = files.find((f) => f.displayPath === '..foo/AGENTS.md');
  assert.ok(hit, '以 .. 开头的目录必须被当作正常子目录');
  assert.equal(hit.content, 'Dotdot dir rule');
});

test('discoverInstructionFiles 不跟随指向项目外的符号链接/junction', (t) => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-link-'));
  const project = path.join(outer, 'project');
  const outside = path.join(outer, 'outside');
  const tmpDshHome = path.join(outer, 'dshhome');
  const tmpAgentsHome = path.join(outer, 'agentshome');
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.mkdirSync(tmpDshHome, { recursive: true });
  fs.mkdirSync(tmpAgentsHome, { recursive: true });
  // 项目外目录里放一份带私密标记的指令：一旦跟随链接就会被注入。
  fs.writeFileSync(path.join(outside, 'AGENTS.md'), '# 私密外部内容\n', 'utf-8');
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));

  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const escape = path.join(project, 'escape');
  fs.symlinkSync(outside, escape, linkType);

  // 从链接目录启动：项目根仍是 project，但 escape 的真实路径在项目外。
  const files = discoverInstructionFiles(escape, 'auto', tmpDshHome, tmpAgentsHome);
  const leaked = files.find((f) => f.content.includes('私密外部内容'));
  assert.equal(leaked, undefined, '项目外目录的 AGENTS.md 绝不能注入');

  // 正向对照：指向项目内部的链接仍必须被发现，否则上面的「没找到」可能只是扫描坏了。
  const insideTarget = path.join(project, 'inside-target');
  fs.mkdirSync(insideTarget, { recursive: true });
  fs.writeFileSync(path.join(insideTarget, 'AGENTS.md'), '# 项目内真实指令\n', 'utf-8');
  const insideLink = path.join(project, 'inside-link');
  fs.symlinkSync(insideTarget, insideLink, linkType);
  const insideFiles = discoverInstructionFiles(insideLink, 'auto', tmpDshHome, tmpAgentsHome);
  const kept = insideFiles.find((f) => f.content.includes('项目内真实指令'));
  assert.ok(kept, '项目内部的链接必须继续被发现');
});

test('getDshHomeDir 展开 ~ 前缀，display 按官方 home-paths 口径符号化', (t) => {
  const previousDsh = process.env.DSH_HOME;
  const previousAgents = process.env.DSH_AGENTS_HOME;
  t.after(() => {
    if (previousDsh === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previousDsh;
    if (previousAgents === undefined) delete process.env.DSH_AGENTS_HOME; else process.env.DSH_AGENTS_HOME = previousAgents;
  });

  // 默认值：解析到 ~/.dsh，展示也是 ~/.dsh
  delete process.env.DSH_HOME;
  assert.equal(getDshHomeDir(), path.join(os.homedir(), '.dsh'));
  assert.equal(dshHomeDisplay(getDshHomeDir()), '~/.dsh');

  // ~ 前缀必须像官方 expandHomePath 一样展开，而不是被当成名为 ~ 的普通目录
  process.env.DSH_HOME = '~/probe';
  assert.equal(getDshHomeDir(), path.join(os.homedir(), 'probe'));
  assert.equal(dshHomeDisplay(getDshHomeDir()), '$DSH_HOME');

  // 非默认根一律显示环境变量名，绝不暴露绝对路径
  process.env.DSH_HOME = path.join(os.tmpdir(), 'ctxlift-custom-home');
  assert.equal(dshHomeDisplay(getDshHomeDir()), '$DSH_HOME');

  // 显式配成默认路径本身时，display 仍是 ~/.dsh（与官方 rootDisplay 一致）
  process.env.DSH_HOME = path.join(os.homedir(), '.dsh');
  assert.equal(dshHomeDisplay(getDshHomeDir()), '~/.dsh');

  // agents 根同理
  assert.equal(agentsHomeDisplay(path.join(os.homedir(), '.agents')), '~/.agents');
  assert.equal(agentsHomeDisplay(path.join(os.tmpdir(), 'ctxlift-custom-agents')), '$DSH_AGENTS_HOME');
});

test('discoverInstructionFiles 的 displayPath 跟随 home 的符号化展示口径', (t) => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-display-'));
  const tmpAgents = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-display-agents-'));
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-display-proj-'));
  t.after(() => {
    for (const d of [tmpHome, tmpAgents, tmpProject]) fs.rmSync(d, { recursive: true, force: true });
  });

  fs.mkdirSync(path.join(tmpProject, '.git'), { recursive: true });
  fs.writeFileSync(path.join(tmpHome, 'AGENTS.md'), 'Home rule', 'utf-8');

  // 非默认 home：提示里只能是 $DSH_HOME，不能出现机器上的绝对路径
  const files = discoverInstructionFiles(tmpProject, 'agents', tmpHome, tmpAgents);
  const global = files.find((f) => f.category === 'global');
  assert.ok(global);
  assert.equal(global.displayPath, '$DSH_HOME/AGENTS.md');
});

test('getDshHomeDir / getAgentsHomeDir 只 trim 判空，解析保留原值', (t) => {
  const prevDsh = process.env.DSH_HOME;
  const prevAgents = process.env.DSH_AGENTS_HOME;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-env-'));
  t.after(() => {
    if (prevDsh === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevDsh;
    if (prevAgents === undefined) delete process.env.DSH_AGENTS_HOME; else process.env.DSH_AGENTS_HOME = prevAgents;
    fs.rmSync(base, { recursive: true, force: true });
  });

  // 官方 resolveRoot 只拿 trim 判空，解析的是原始字符串：尾部空格必须保留，
  // 否则编辑器与引擎会指向两个不同目录。
  process.env.DSH_HOME = base + ' ';
  assert.equal(getDshHomeDir(), path.resolve(base + ' '), '必须解析原值，而不是 trim 后的值');
  assert.notEqual(getDshHomeDir(), path.resolve(base), 'trim 后再解析会指向另一个目录');

  process.env.DSH_AGENTS_HOME = base + ' ';
  assert.equal(getAgentsHomeDir(), path.resolve(base + ' '));

  // 纯空白仍视为未设置并回退默认根：这是 trim 的唯一用途。
  process.env.DSH_HOME = '   ';
  process.env.DSH_AGENTS_HOME = '   ';
  assert.equal(getDshHomeDir(), path.join(os.homedir(), '.dsh'));
  assert.equal(getAgentsHomeDir(), path.join(os.homedir(), '.agents'));
});

test('保存全局指令文件沿用目标原有权限位，首次创建收紧为 0600', { skip: process.platform === 'win32' }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-mode-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const target = path.join(home, 'AGENTS.md');
  fs.writeFileSync(target, '旧内容\n', 'utf-8');
  fs.chmodSync(target, 0o600);

  await saveGlobalInstructionFile('AGENTS.md', '# 私有全局指令\n', home);
  assert.equal(
    fs.statSync(target).mode & 0o777,
    0o600,
    'rename 后不得把 0600 变成 umask 后的 0644'
  );

  // 目标不存在（首次创建）：默认 0600，全局指令可能含用户私有内容。
  await saveGlobalInstructionFile('CLAUDE.md', '# 新建私有指令\n', home);
  assert.equal(fs.statSync(path.join(home, 'CLAUDE.md')).mode & 0o777, 0o600);
});

test('readInstructionFile 跳过超过 1 MiB 的指令源，且缓存不能绕过上限', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-max-source-'));
  t.after(() => {
    clearInstructionFileCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const ONE_MIB = 1024 * 1024;
  const exactPath = path.join(dir, 'exact.md');
  const overPath = path.join(dir, 'over.md');
  fs.writeFileSync(exactPath, 'a'.repeat(ONE_MIB), 'utf-8');
  fs.writeFileSync(overPath, 'a'.repeat(ONE_MIB + 1), 'utf-8');

  clearInstructionFileCache();

  // 恰好 1 MiB：在上限之内，必须可读（官方判定是 size > max，不是 >=）。
  const exact = readInstructionFile(exactPath);
  assert.ok(exact, '恰好 1 MiB 的文件必须可读');
  assert.equal(exact.size, ONE_MIB);

  // 多 1 字节：与官方 DEFAULT_MAX_SOURCE_BYTES 同口径，整份跳过。
  // 若守卫失效，这里会返回内容而不是 undefined（可失败点）。
  assert.equal(readInstructionFile(overPath), undefined, '1 MiB + 1 字节必须被跳过');
  assert.equal(readInstructionFile(overPath), undefined, '重复读取仍不返回内容');

  // 先小后大：路径已经以小内容进过缓存，增长超限后也必须被丢弃。
  // 这锁死「守卫在查缓存之前」的顺序：若先查缓存，size 变化虽会 miss，
  // 但只要缓存命中路径就仍可能把旧内容交出去。
  const growingPath = path.join(dir, 'growing.md');
  fs.writeFileSync(growingPath, 'small', 'utf-8');
  assert.ok(readInstructionFile(growingPath), '小文件应正常读入并缓存');
  // exact.md 仍在缓存里，所以这里不能断言为 0，只能记下当前条目数作基线。
  const cachedAfterSmall = instructionFileCacheEntries();
  fs.appendFileSync(growingPath, 'b'.repeat(ONE_MIB), 'utf-8');
  assert.equal(readInstructionFile(growingPath), undefined, '缓存条目不得绕过字节上限');
  // 超限出口必须把该路径的旧条目真正删掉，而不是只返回 undefined 留在缓存里。
  // 可失败检验：撤掉 discard 里的 delete，这里会得到 cachedAfterSmall 而不是少一。
  assert.equal(
    instructionFileCacheEntries(),
    cachedAfterSmall - 1,
    '增长超限后必须丢弃该路径的旧缓存条目'
  );
});

test('resolveGlobalInstructionFile: 超限文件是「存在但不可读」，sizeBytes 为真实大小', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-unreadable-'));
  t.after(() => {
    clearInstructionFileCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const ONE_MIB = 1024 * 1024;
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'a'.repeat(ONE_MIB + 100), 'utf-8');
  clearInstructionFileCache();

  const res = resolveGlobalInstructionFile('agents', dir);
  assert.equal(res.exists, true);
  // 三态的核心：存在 ≠ 可读。旧实现把这里报成「存在且 content=''」，界面显示空文件，
  // 随后一次保存就把 1 MiB+ 的原文件覆盖掉。
  assert.equal(res.readable, false, '存在但超过上限必须是不可读，而不是可读的空文件');
  assert.equal(res.content, '');
  assert.equal(res.sizeBytes, ONE_MIB + 100, 'sizeBytes 必须是 stat 的真实大小，不能是 0');

  // 对照：正常文件必须 readable=true（可失败检验的另一半）
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# ok\n', 'utf-8');
  const ok = resolveGlobalInstructionFile('claude', dir);
  assert.equal(ok.readable, true);
  assert.equal(ok.content, '# ok\n');
});

test('resolveGlobalInstructionFile: 目录等非普通文件同样是「存在但不可读」', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-unreadable-dir-'));
  t.after(() => {
    clearInstructionFileCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(dir, 'AGENTS.md'));
  clearInstructionFileCache();

  const res = resolveGlobalInstructionFile('agents', dir);
  assert.equal(res.exists, true);
  // 不可读的原因不止「超过 1 MiB」：目录、打开失败、非法 UTF-8 走同一三态。
  // 界面文案必须涵盖这些原因，不能一律说成超过 1 MiB。
  assert.equal(res.readable, false, '目录必须报不可读，而不是可读的空文件');
  assert.equal(res.content, '');
});

test('discoverInstructionFiles: 根候选按策略层保留，渲染层同策略同内容折叠为一份', (t) => {
  const tmpDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-dshhome-'));
  const tmpAgentsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-agentshome-'));
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-proj-'));
  t.after(() => {
    for (const d of [tmpDshHome, tmpAgentsHome, tmpProject]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  fs.mkdirSync(path.join(tmpProject, '.git'), { recursive: true });
  fs.writeFileSync(path.join(tmpProject, 'CLAUDE.md'), 'Same rule body\n', 'utf-8');
  fs.writeFileSync(path.join(tmpProject, 'AGENTS.md'), 'Same rule body\n', 'utf-8');

  const projectItems = (files) =>
    files.filter((f) => f.category === 'project-claude' || f.category === 'project-agents');

  const first = projectItems(discoverInstructionFiles(tmpProject, 'auto', tmpDshHome, tmpAgentsHome));
  assert.equal(first.length, 2, '根候选按 category 独立保留，不得在发现期跨策略互吞');
  assert.deepEqual(
    first.map((f) => f.category).sort(),
    ['project-agents', 'project-claude'],
    'AGENTS.md 与 CLAUDE.md 分属两套策略各一份'
  );
  assert.deepEqual(first.map((f) => f.displayPath).sort(), ['AGENTS.md', 'CLAUDE.md']);

  const rendered = renderGranularInstructionSet(first, DEFAULT_CONFIG);
  assert.equal(rendered.files.length, 1, '同目录同有效策略同内容在渲染层仍只渲染一份');
  assert.equal(rendered.files[0].displayPath, 'AGENTS.md', '默认同策略保留先到的 AGENTS.md');
  assert.equal(rendered.files[0].category, 'project-agents');

  fs.writeFileSync(path.join(tmpProject, 'AGENTS.md'), 'Different rule body\n', 'utf-8');
  const second = projectItems(discoverInstructionFiles(tmpProject, 'auto', tmpDshHome, tmpAgentsHome));
  assert.equal(second.length, 2, '内容不同后两份都要发现');
});

test('A-F03 跨策略同内容不互吞：禁用、不同预算与 .local 变体按各自策略渲染', (t) => {
  const tmpDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-strategy-home-'));
  const tmpAgentsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-strategy-agents-'));
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-strategy-proj-'));
  t.after(() => {
    for (const d of [tmpDshHome, tmpAgentsHome, tmpProject]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
  fs.mkdirSync(path.join(tmpProject, '.git'), { recursive: true });

  // 1. AGENTS 禁用 + CLAUDE 不截断：同内容时 CLAUDE 仍必须进入渲染。
  fs.writeFileSync(path.join(tmpProject, 'AGENTS.md'), 'SHARED_RULE must survive\n', 'utf-8');
  fs.writeFileSync(path.join(tmpProject, 'CLAUDE.md'), 'SHARED_RULE must survive\n', 'utf-8');
  const disabledAgents = renderGranularInstructionSet(
    discoverInstructionFiles(tmpProject, 'auto', tmpDshHome, tmpAgentsHome),
    {
      ...DEFAULT_CONFIG,
      projectAgentsPolicy: { mode: 'disabled', maxBytes: 65536 },
      projectClaudePolicy: { mode: 'unlimited', maxBytes: 65536 }
    }
  );
  assert.equal(disabledAgents.files.length, 1, 'AGENTS 被禁用不得吞掉同内容的 CLAUDE');
  assert.equal(disabledAgents.files[0].category, 'project-claude');
  assert.ok(disabledAgents.files[0].content.includes('SHARED_RULE must survive'));

  // 2. AGENTS 截断 128 + CLAUDE 不截断：同内容必须各按自己的预算处理。
  const longContent = '# 跨策略长指令\n' + '甲'.repeat(373) + '\n';
  fs.writeFileSync(path.join(tmpProject, 'AGENTS.md'), longContent, 'utf-8');
  fs.writeFileSync(path.join(tmpProject, 'CLAUDE.md'), longContent, 'utf-8');
  const differentBudget = renderGranularInstructionSet(
    discoverInstructionFiles(tmpProject, 'auto', tmpDshHome, tmpAgentsHome),
    {
      ...DEFAULT_CONFIG,
      projectAgentsPolicy: { mode: 'truncate', maxBytes: 128 },
      projectClaudePolicy: { mode: 'unlimited', maxBytes: 65536 }
    }
  );
  assert.equal(differentBudget.files.length, 2, '预算不同的两套策略不得互相吞并');
  const claudeFull = differentBudget.files.find((f) => f.category === 'project-claude');
  const agentsCut = differentBudget.files.find((f) => f.category === 'project-agents');
  assert.ok(claudeFull && !claudeFull.isTruncated, 'CLAUDE unlimited 必须保留全文');
  assert.equal(claudeFull.content, longContent);
  assert.ok(agentsCut && agentsCut.isTruncated, 'AGENTS truncate 128 必须按自己策略截断');

  // 3. .local 变体：AGENTS.md 与 CLAUDE.local.md 同为 X、CLAUDE.md 为 Y；
  //    AGENTS 禁用 + CLAUDE 不截断时 X 与 Y 都要保留，X 不得被已禁用的 AGENTS 占键吞掉。
  fs.writeFileSync(path.join(tmpProject, 'AGENTS.md'), 'X local shared\n', 'utf-8');
  fs.writeFileSync(path.join(tmpProject, 'CLAUDE.md'), 'Y different\n', 'utf-8');
  fs.writeFileSync(path.join(tmpProject, 'CLAUDE.local.md'), 'X local shared\n', 'utf-8');
  const localVariant = renderGranularInstructionSet(
    discoverInstructionFiles(tmpProject, 'auto', tmpDshHome, tmpAgentsHome),
    {
      ...DEFAULT_CONFIG,
      projectAgentsPolicy: { mode: 'disabled', maxBytes: 65536 },
      projectClaudePolicy: { mode: 'unlimited', maxBytes: 65536 }
    }
  );
  assert.equal(localVariant.files.length, 2, '.local 同内容跨策略变体必须都保留');
  assert.ok(localVariant.files.some((f) => f.displayPath === 'CLAUDE.local.md' && f.content.includes('X local shared')));
  assert.ok(localVariant.files.some((f) => f.displayPath === 'CLAUDE.md' && f.content.includes('Y different')));
  assert.ok(!localVariant.files.some((f) => f.category === 'project-agents'), '被禁用的 AGENTS 不得进入渲染');
});

test('同目录同策略层的 .local 变体与基础文件同内容折叠，内容不同才各自保留', (t) => {
  const tmpDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-local-home-'));
  const tmpAgentsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-local-agents-'));
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-local-proj-'));
  t.after(() => {
    for (const d of [tmpDshHome, tmpAgentsHome, tmpProject]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
  fs.mkdirSync(path.join(tmpProject, '.git'), { recursive: true });

  const projectAgents = () =>
    discoverInstructionFiles(tmpProject, 'auto', tmpDshHome, tmpAgentsHome).filter(
      (f) => f.category === 'project-agents'
    );

  // 同目录、同策略层、同 trim 内容：.local 覆盖层与基础文件折叠为一份（基础文件优先）。
  fs.writeFileSync(path.join(tmpProject, 'AGENTS.md'), 'LOCAL SAME BODY\n', 'utf-8');
  fs.writeFileSync(path.join(tmpProject, 'AGENTS.local.md'), 'LOCAL SAME BODY\n', 'utf-8');
  const same = projectAgents();
  assert.deepEqual(same.map((f) => f.displayPath), ['AGENTS.md'], '同内容只保留先到的基础文件');
  assert.equal(renderGranularInstructionSet(same, DEFAULT_CONFIG).files.length, 1, '渲染层也只出现一份');

  // 内容不同：两份各自保留并各自渲染。
  fs.writeFileSync(path.join(tmpProject, 'AGENTS.local.md'), 'LOCAL DIFF BODY\n', 'utf-8');
  const diff = projectAgents();
  assert.deepEqual(diff.map((f) => f.displayPath).sort(), ['AGENTS.local.md', 'AGENTS.md']);
  assert.equal(renderGranularInstructionSet(diff, DEFAULT_CONFIG).files.length, 2, '不同内容必须各自渲染');
});

test('指令文件缓存有界并按 LRU 淘汰', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-cache-lru-'));
  t.after(() => {
    clearInstructionFileCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  clearInstructionFileCache();

  // 整秒时间戳：跨平台都能精确还原，保证 stat 门一定命中缓存
  const fixed = new Date(Math.floor((Date.now() - 120000) / 1000) * 1000);
  const target = path.join(dir, 'target.md');
  fs.writeFileSync(target, 'AAAA', 'utf-8');
  fs.utimesSync(target, fixed, fixed);
  assert.equal(readInstructionFile(target).content, 'AAAA');

  // 灌入超过上限的不同文件：target 是最旧的，必须被淘汰
  for (let i = 0; i < 70; i += 1) {
    const file = path.join(dir, `f${i}.md`);
    fs.writeFileSync(file, 'x' + i, 'utf-8');
    fs.utimesSync(file, fixed, fixed);
    assert.ok(readInstructionFile(file));
  }
  assert.ok(instructionFileCacheEntries() <= 64, '缓存条目必须被上限约束');

  // 被淘汰的 target：等长改写 + 还原 mtime 后必须读到新内容（无淘汰时是旧内容）
  fs.writeFileSync(target, 'BBBB', 'utf-8');
  fs.utimesSync(target, fixed, fixed);
  assert.equal(readInstructionFile(target).content, 'BBBB', '被淘汰的旧条目不得掩盖新内容');

  // 最近使用过的条目仍在缓存：命中时返回旧内容（LRU 保留最近项）
  const recent = path.join(dir, 'f69.md');
  fs.writeFileSync(recent, 'y69', 'utf-8');
  fs.utimesSync(recent, fixed, fixed);
  assert.equal(readInstructionFile(recent).content, 'x69', '最近使用过的条目必须仍能命中');
});

test('readInstructionFile: stat 后文件增长超限时，不得把超限内容读进缓存', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-grow-race-'));
  t.after(() => {
    clearInstructionFileCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  clearInstructionFileCache();

  const ONE_MIB = 1024 * 1024;
  const file = path.join(dir, 'grow.md');
  fs.writeFileSync(file, 'a'.repeat(ONE_MIB + 100), 'utf-8');

  // 模拟 fstat 与有界读之间的竞态：fstat 报告增长前的旧大小，真实文件已超限。
  // 实现走的是 openSync/fstatSync/readSync（不是 statSync/readFileSync），
  // 所以必须 mock fstatSync 并包 readSync 计数，否则用例根本碰不到被测路径：
  // fstat 看到真实的 1 MiB+100 会在进入读取前就返回，读后校验被删也不会变红。
  t.mock.method(fs, 'fstatSync', () => ({ isFile: () => true, size: 10, mtimeMs: 12345 }));
  const realReadSync = fs.readSync;
  let bytesRead = 0;
  t.mock.method(fs, 'readSync', (...args) => {
    const n = realReadSync.apply(fs, args);
    bytesRead += n;
    return n;
  });

  // 去掉读后校验时，第一次调用会把超限内容写进缓存，第二次直接命中返回它。
  assert.equal(readInstructionFile(file), undefined, '读后校验必须拦住超限内容');
  assert.equal(readInstructionFile(file), undefined, '超限内容不得进缓存，第二次也不得返回它');
  // 必须真的读过：若实现提前按 fstat 大小放弃，这条会红，说明读后校验未被覆盖。
  assert.ok(bytesRead > 0, '必须真的进入有界读取（否则读后校验路径未被执行）');
  assert.equal(instructionFileCacheEntries(), 0, '超限内容绝不能进缓存');
});

test('readInstructionFile: 按上限有界读取，累计读取不超过上限 + 1', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-bounded-read-'));
  t.after(() => {
    clearInstructionFileCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  clearInstructionFileCache();

  const file = path.join(dir, 'huge.md');
  fs.writeFileSync(file, 'a'.repeat(4 * MAX_SOURCE_BYTES), 'utf-8');

  // 让 fstat 谎报小文件：模拟「stat 之后文件继续增长」与 procfs 类
  // size 不可信的伪文件。旧实现会照单全收地 readFileSync 整份 4 MiB。
  t.mock.method(fs, 'fstatSync', () => ({ isFile: () => true, size: 10, mtimeMs: 12345 }));

  const realReadSync = fs.readSync;
  let bytesRead = 0;
  t.mock.method(fs, 'readSync', (...args) => {
    const n = realReadSync.apply(fs, args);
    bytesRead += n;
    return n;
  });

  assert.equal(readInstructionFile(file), undefined, '超过上限必须放弃');
  // 只断言 <= 上限 + 1 对旧实现是空断言（readFileSync 不经过 fs.readSync，
  // 计数恒为 0）；必须同时要求真的读过，回退实现才会变红。
  assert.ok(bytesRead > 0, '必须真的读取过（否则不是有界读取的实现）');
  assert.ok(bytesRead <= MAX_SOURCE_BYTES + 1, `累计读取 ${bytesRead} 不得超过上限 + 1`);
});

test('Windows 原子替换：瞬时 EPERM 有界重试后成功且退避不阻塞事件循环', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-rename-retry-'));
  // CI 跑在 Linux 上：临时把平台改成 win32，让重试分支在哪个平台都被真实执行。
  const originalPlatform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  const realRename = fs.renameSync;
  let attempts = 0;
  t.after(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  t.mock.method(fs, 'renameSync', (from, to) => {
    attempts += 1;
    if (attempts <= 2) {
      const err = new Error('EPERM: operation not permitted, rename');
      err.code = 'EPERM';
      throw err;
    }
    return realRename.call(fs, from, to);
  });

  let timerFired = false;
  const timer = setTimeout(() => {
    timerFired = true;
  }, 5);
  const res = await saveGlobalInstructionFile('AGENTS.md', '重试之后必须成功\n', dir);
  clearTimeout(timer);
  assert.equal(res.ok, true);
  assert.equal(timerFired, true, '重试退避等待期间必须让出事件循环，5ms 定时器应已触发');
  assert.equal(attempts, 3, '前两次瞬时失败后第三次必须成功（20ms + 40ms 退避）');
  assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf-8'), '重试之后必须成功\n');
});

test('Windows 原子替换：非瞬时错误立即抛出且清理临时文件', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-rename-fail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let attempts = 0;
  t.mock.method(fs, 'renameSync', () => {
    attempts += 1;
    const err = new Error('ENOSPC: no space left on device, rename');
    err.code = 'ENOSPC';
    throw err;
  });

  await assert.rejects(saveGlobalInstructionFile('AGENTS.md', '写不进去\n', dir), /ENOSPC/);
  assert.equal(attempts, 1, '非瞬时错误不得重试');
  assert.equal(fs.existsSync(path.join(dir, 'AGENTS.md')), false, '失败时目标不得被创建');
  assert.deepEqual(
    fs.readdirSync(dir).filter((name) => name.includes('.tmp-')),
    [],
    '失败后临时文件必须被清理'
  );
  assert.equal(
    fs.existsSync(path.join(dir, 'AGENTS.md.lock')),
    false,
    '失败后锁文件必须被释放（finally），否则后续保存全部等到超时'
  );
});

test('临时文件撞名 EEXIST：报错但绝不删除预先存在的同名文件', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-tmp-eexist-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // 固定随机源，让临时文件名可预测：`.AGENTS.md.tmp-<now>-<suffix>`
  t.mock.method(Date, 'now', () => 1700000000000);
  t.mock.method(Math, 'random', () => 0.5);
  const suffix = (0.5).toString(36).slice(2);
  const tempPath = path.join(dir, `.AGENTS.md.tmp-1700000000000-${suffix}`);
  // 预先存在的同名文件（或符号链接）不是本次创建的：保存失败也不能删它。
  fs.writeFileSync(tempPath, 'pre-existing user file\n', 'utf-8');

  await assert.rejects(
    saveGlobalInstructionFile('AGENTS.md', '新内容\n', dir),
    /EEXIST/,
    '独占创建撞名必须报错，而不是静默截断'
  );
  assert.equal(fs.existsSync(tempPath), true, 'EEXIST 时不得删除不是自己创建的文件');
  assert.equal(fs.readFileSync(tempPath, 'utf-8'), 'pre-existing user file\n', '预置文件内容必须原样保留');
  assert.equal(fs.existsSync(path.join(dir, 'AGENTS.md')), false, '失败时不得写入目标文件');
});

test('临时文件写入中途失败：本次创建的半截临时文件必须被清理', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-tmp-write-fail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const realWrite = fs.writeFileSync;
  // 只对临时文件打桩：真实创建成功后抛非 EEXIST 错误，模拟写入中途的 I/O 失败。
  // 锁文件走的是文件描述符（数字），不受影响。
  t.mock.method(fs, 'writeFileSync', (file, data, options) => {
    realWrite.call(fs, file, data, options);
    if (String(file).includes('.tmp-')) {
      const err = new Error('EIO: i/o error, write');
      err.code = 'EIO';
      throw err;
    }
  });

  await assert.rejects(saveGlobalInstructionFile('AGENTS.md', '写一半\n', dir), /EIO/);
  assert.deepEqual(
    fs.readdirSync(dir).filter((name) => name.includes('.tmp-')),
    [],
    '写入中途失败留下的本次临时文件必须被清理'
  );
  assert.equal(fs.existsSync(path.join(dir, 'AGENTS.md')), false, '失败时不得写入目标文件');
});

/** 并发竞态子进程：返回 { code, stdout, stderr }。 */
function runSaveRaceChild(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [raceChildScript, ...args], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

const raceChildScript = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'save-race-child.mjs'
);
// 这是锁并发回归的唯一覆盖：夹具缺失时必须红，不能静默 skip。
assert.ok(fs.existsSync(raceChildScript), 'test/save-race-child.mjs 必须随测试一起提交');

test('并发保存：同一 baseHash 的两进程恰好一个成功、一个冲突，磁盘保留胜者内容', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-save-race-'));
  const barrier = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-save-race-barrier-'));
  t.after(() => {
    for (const dir of [home, barrier]) fs.rmSync(dir, { recursive: true, force: true });
  });

  const original = '初始内容\n';
  fs.writeFileSync(path.join(home, 'AGENTS.md'), original, 'utf-8');
  const baseHash = createHash('sha1').update(original, 'utf-8').digest('hex');
  // 内容足够大，让「写临时文件 + 回读校验」的窗口真实存在；仍远小于 1 MiB 源上限。
  const contentA = 'A 版本\n' + 'a'.repeat(256 * 1024);
  const contentB = 'B 版本\n' + 'b'.repeat(256 * 1024);
  const fileA = path.join(barrier, 'content-a.txt');
  const fileB = path.join(barrier, 'content-b.txt');
  fs.writeFileSync(fileA, contentA, 'utf-8');
  fs.writeFileSync(fileB, contentB, 'utf-8');

  // 两个子进程先等 start 文件，确保几乎同时开始保存；rename 处的栅栏
  // 保证「预检 → rename」窗口重叠。没有锁时两者都会成功。
  const childA = runSaveRaceChild([home, fileA, baseHash, barrier, 'a']);
  const childB = runSaveRaceChild([home, fileB, baseHash, barrier, 'b']);
  fs.writeFileSync(path.join(barrier, 'start'), '1');
  const [a, b] = await Promise.all([childA, childB]);

  assert.equal(a.code, 0, a.stderr);
  assert.equal(b.code, 0, b.stderr);
  const results = [JSON.parse(a.stdout), JSON.parse(b.stdout)];
  assert.equal(
    results.filter((r) => r.ok === true).length,
    1,
    `恰好一个进程成功，实际: ${JSON.stringify(results)}`
  );
  assert.equal(
    results.filter((r) => r.conflict === true).length,
    1,
    `另一个必须明确冲突，实际: ${JSON.stringify(results)}`
  );
  const expected = results[0].ok ? contentA : contentB;
  assert.equal(
    fs.readFileSync(path.join(home, 'AGENTS.md'), 'utf-8'),
    expected,
    '磁盘内容必须等于胜者的内容'
  );
  assert.equal(fs.existsSync(path.join(home, 'AGENTS.md.lock')), false, '结束后不得残留锁文件');
});

test('陈旧锁 ABA：回收交错时后到者不得移走新活锁，双进程保存恰好一成一冲突', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-aba-lock-'));
  const coord = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-aba-coord-'));
  const children = [];
  t.after(() => {
    for (const rec of children) {
      if (rec.child.exitCode === null) {
        try {
          rec.child.kill();
        } catch {
          // 只清理本次测试自己拉起的子进程
        }
      }
    }
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(coord, { recursive: true, force: true });
  });

  const baseContent = 'BASE-ABA-CONTENT\n';
  const contentA = 'WRITE-BY-A-ABA\n';
  const contentB = 'WRITE-BY-B-ABA\n';
  const target = path.join(home, 'AGENTS.md');
  const lockPath = path.join(home, 'AGENTS.md.lock');
  fs.writeFileSync(target, baseContent, 'utf-8');
  const baseHash = createHash('sha1').update(baseContent, 'utf-8').digest('hex');
  // 真实刚退出子进程的 PID：isProcessAlive 必判死。
  const deadPid = Number(
    spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], {
      encoding: 'utf-8'
    }).stdout.trim()
  );
  fs.writeFileSync(lockPath, `${deadPid}-${Date.now()}-deadbeef`, 'utf-8');

  const childScript = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    'save-stale-lock-child.mjs'
  );
  assert.ok(fs.existsSync(childScript), 'test/save-stale-lock-child.mjs 必须随测试一起提交');
  const spawnChild = (role, content) => {
    const child = spawn(process.execPath, [childScript, role, home, coord, content, baseHash], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const rec = { role, child, stdout: '', stderr: '' };
    child.stdout.on('data', (chunk) => { rec.stdout += chunk; });
    child.stderr.on('data', (chunk) => { rec.stderr += chunk; });
    children.push(rec);
    return rec;
  };
  const exited = (rec) =>
    new Promise((resolve) => {
      if (rec.child.exitCode !== null) resolve(rec.child.exitCode);
      else rec.child.once('exit', (code) => resolve(code));
    });
  const sleepAsync = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitForFile = async (file, timeoutMs = 15000) => {
    const started = Date.now();
    while (!fs.existsSync(file)) {
      if (Date.now() - started > timeoutMs) throw new Error(`等待超时: ${file}`);
      await sleepAsync(10);
    }
  };

  const a = spawnChild('A', contentA);
  await waitForFile(path.join(coord, 'A-read-stale'));
  const b = spawnChild('B', contentB);
  await waitForFile(path.join(coord, 'B-ready-commit'));
  assert.ok(fs.existsSync(lockPath), 'B 应已回收旧锁并持有新活锁');

  // 放行 A：给旧实现足够窗口把 B 的新活锁 rename/unlink 并抢入临界区；
  // 修复后 A 会在复读记录时发现不相等并停在 B 的活锁上等待。无论 A 是否完成都放行 B。
  fs.writeFileSync(path.join(coord, 'go-A'), '1');
  const waitADeadline = Date.now() + 600;
  while (Date.now() < waitADeadline && !fs.existsSync(path.join(coord, 'A.result.json'))) {
    await sleepAsync(15);
  }
  fs.writeFileSync(path.join(coord, 'go-B'), '1');
  const [codeA, codeB] = await Promise.all([exited(a), exited(b)]);
  assert.equal(codeA, 0, `A 子进程异常: ${a.stderr}`);
  assert.equal(codeB, 0, `B 子进程异常: ${b.stderr}`);

  const resultA = JSON.parse(fs.readFileSync(path.join(coord, 'A.result.json'), 'utf-8'));
  const resultB = JSON.parse(fs.readFileSync(path.join(coord, 'B.result.json'), 'utf-8'));
  const results = [resultA, resultB];
  for (const result of results) assert.equal(result.returned, true, `子进程必须正常返回: ${JSON.stringify(result)}`);
  assert.equal(
    results.filter((r) => r.res && r.res.ok === true).length,
    1,
    `恰好一个进程成功，实际: ${JSON.stringify(results)}`
  );
  assert.equal(
    results.filter((r) => r.res && r.res.conflict === true).length,
    1,
    `另一个必须明确冲突，实际: ${JSON.stringify(results)}`
  );
  const winner = resultA.res.ok === true ? contentA : contentB;
  assert.equal(fs.readFileSync(target, 'utf-8'), winner, '磁盘必须保留胜者内容，后者不得凭旧基线覆盖');
  assert.equal(fs.existsSync(lockPath), false, '结束后不得残留锁文件');
  assert.deepEqual(
    fs.readdirSync(home).filter((name) => name.includes('.takeover-') || name.includes('.stale-')),
    [],
    '结束后不得残留 takeover / stale 残骸'
  );
});

test('陈旧锁回收：持有者 PID 已死或锁过旧时保存不被阻塞', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-stale-lock-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const target = path.join(home, 'AGENTS.md');
  const lockPath = `${target}.lock`;

  // (a) 持有者进程已退出：按 PID 立即回收，不必等 30 秒 mtime 阈值、更不该等到 10 秒超时。
  fs.writeFileSync(target, '旧内容\n', 'utf-8');
  const dead = spawnSync(process.execPath, ['-e', '']);
  fs.writeFileSync(lockPath, String(dead.pid), 'utf-8');
  const startedAt = Date.now();
  const first = await saveGlobalInstructionFile('AGENTS.md', '新内容 A\n', home);
  assert.equal(first.ok, true);
  assert.ok(Date.now() - startedAt < 5000, '死 PID 必须立即回收');
  assert.equal(fs.existsSync(lockPath), false);

  // (b) 内容无法解析但已很旧：进程崩溃时可能来不及写 PID，只能靠 mtime 回收。
  fs.writeFileSync(lockPath, 'not-a-pid', 'utf-8');
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(lockPath, past, past);
  const second = await saveGlobalInstructionFile('AGENTS.md', '新内容 B\n', home);
  assert.equal(second.ok, true);
  assert.equal(fs.readFileSync(target, 'utf-8'), '新内容 B\n');
  assert.equal(fs.existsSync(lockPath), false);
});

test('锁路径是悬空符号链接时立即报错，而不是无 sleep 的同步忙循环', { skip: process.platform === 'win32' }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-dangling-lock-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const lockPath = path.join(home, 'AGENTS.md.lock');
  // 悬空符号链接：open('wx') 永远 EEXIST（O_EXCL 不跟随链接），stat 永远
  // ENOENT。旧实现据此判定「锁已消失」并 continue，而循环里没有任何 sleep，
  // 10 秒超时判定又在 continue 之后，于是同步空转、整个进程无响应。
  // Windows 创建符号链接需要额外权限，按平台跳过。
  fs.symlinkSync(path.join(home, 'missing-target'), lockPath);

  const startedAt = Date.now();
  let error;
  try {
    await saveGlobalInstructionFile('AGENTS.md', '内容\n', home);
  } catch (err) {
    error = err;
  }
  const elapsedMs = Date.now() - startedAt;

  assert.ok(error, '必须抛错而不是挂住或静默成功');
  assert.match(error.message, /AGENTS\.md\.lock/, '错误消息必须点名锁路径');
  assert.doesNotMatch(error.message, /timed out after/, '必须是立即判定，不是 10 秒超时兜底');
  assert.ok(elapsedMs < 5000, `必须在毫秒级返回，实际 ${elapsedMs}ms`);
  assert.equal(fs.existsSync(path.join(home, 'AGENTS.md')), false, '失败时不得写入目标文件');
});

test('锁路径是同名目录时抛出具名错误，目录原样保留且不产生 .stale-* 残骸', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-dir-lock-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const lockPath = path.join(home, 'AGENTS.md.lock');
  fs.mkdirSync(lockPath);
  const userFile = path.join(lockPath, 'user-file.txt');
  fs.writeFileSync(userFile, '用户文件\n', 'utf-8');
  // 目录 mtime 推到 60 秒前：旧实现会把「内容无法解析且够旧」的它当陈旧锁
  // rename 走，unlink 目录失败又被吞掉，用户路径被静默改名。
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(lockPath, past, past);

  const startedAt = Date.now();
  let error;
  try {
    await saveGlobalInstructionFile('AGENTS.md', '内容\n', home);
  } catch (err) {
    error = err;
  }

  assert.ok(error, '同名目录不是锁，必须抛错而不是绕过它保存');
  assert.match(error.message, /AGENTS\.md\.lock/);
  assert.match(error.message, /directory/, '错误消息必须写明实际类型');
  assert.ok(Date.now() - startedAt < 5000);
  assert.equal(fs.existsSync(userFile), true, '目录内的用户文件必须原样保留');
  assert.equal(fs.readFileSync(userFile, 'utf-8'), '用户文件\n');
  assert.deepEqual(
    fs.readdirSync(home).filter((name) => name.includes('.stale-') || name.includes('.takeover-')),
    [],
    '不得留下 .stale-* 或 .takeover-* 残骸'
  );
});

test('saveGlobalInstructionFile 拒绝非法 filename，不再静默回落到 AGENTS.md', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-bad-filename-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  // 大小写笔误最危险：旧实现把它改写成 AGENTS.md，用户以为在改 CLAUDE.md。
  await assert.rejects(
    saveGlobalInstructionFile('claude.md', 'x', home),
    (err) =>
      err instanceof Error &&
      err.message.includes('"claude.md"') &&
      err.message.includes('AGENTS.md') &&
      err.message.includes('CLAUDE.md'),
    '错误消息必须写明收到的值与允许值'
  );
  for (const bad of ['CLAUDE.MD', '', undefined, null, 42]) {
    await assert.rejects(
      saveGlobalInstructionFile(bad, 'x', home),
      /requires "filename" to be "AGENTS\.md" or "CLAUDE\.md"/,
      `非法 filename ${String(bad)} 必须抛错`
    );
  }
  assert.deepEqual(fs.readdirSync(home), [], '非法 filename 不得创建或改写任何文件');
});

test('discoverInstructionFiles: changes 点名的后代文件收整条祖先链，不只收叶子目录', (t) => {
  const tmpDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-dshhome-'));
  const tmpAgentsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-agentshome-'));
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-proj-'));
  t.after(() => {
    for (const d of [tmpDshHome, tmpAgentsHome, tmpProject]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  fs.mkdirSync(path.join(tmpProject, '.git'), { recursive: true });
  const middle = path.join(tmpProject, 'packages', 'b');
  const leaf = path.join(middle, 'c');
  fs.mkdirSync(leaf, { recursive: true });
  fs.writeFileSync(path.join(middle, 'AGENTS.md'), 'Middle layer rule', 'utf-8');
  fs.writeFileSync(path.join(leaf, 'AGENTS.md'), 'Leaf rule', 'utf-8');

  // 官方 descendantDirsBetween 返回 cwd 到目标父目录之间的每一层；
  // 只收叶子会让中间层指令（packages/b/AGENTS.md）完全收不到。
  const files = discoverInstructionFiles(
    tmpProject,
    'auto',
    tmpDshHome,
    tmpAgentsHome,
    ['packages/b/c/AGENTS.md']
  );
  const found = files
    .filter((f) => f.category === 'subdirectory')
    .map((f) => f.displayPath)
    .sort();
  assert.deepEqual(found, ['packages/b/AGENTS.md', 'packages/b/c/AGENTS.md']);
});

test('discoverInstructionFiles: changes 点名 cwd 之外的目录仍不收（与官方 cwd 边界一致）', (t) => {
  const tmpDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-dshhome-'));
  const tmpAgentsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-agentshome-'));
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-proj-'));
  t.after(() => {
    for (const d of [tmpDshHome, tmpAgentsHome, tmpProject]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  fs.mkdirSync(path.join(tmpProject, '.git'), { recursive: true });
  const cwd = path.join(tmpProject, 'packages', 'a');
  const sibling = path.join(tmpProject, 'packages', 'b');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });
  fs.writeFileSync(path.join(sibling, 'AGENTS.md'), 'Sibling rule', 'utf-8');

  // 官方 descendantDirsBetween 要求目标目录位于 cwd 之下；cwd=packages/a 时
  // packages/b 是项目根内的同级目录，必须仍然为空。
  const files = discoverInstructionFiles(
    cwd,
    'auto',
    tmpDshHome,
    tmpAgentsHome,
    ['packages/b/AGENTS.md']
  );
  assert.equal(
    files.find((f) => f.content === 'Sibling rule'),
    undefined,
    '不得放宽到项目根内的同级目录'
  );
});

test('findProjectRoot 从家目录启动返回 undefined，家目录上一级的 AGENTS.md 不被当作项目指令', (t) => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-home-root-'));
  const fakeHome = path.join(outer, 'home');
  const emptyGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-empty-global-'));
  fs.mkdirSync(fakeHome, { recursive: true });
  // 家目录的上一级放一份 AGENTS.md：旧实现把上一级当项目根，会把它注入。
  fs.writeFileSync(path.join(outer, 'AGENTS.md'), '# 家目录上一级的文件\n', 'utf-8');
  t.mock.method(os, 'homedir', () => fakeHome);
  t.after(() => {
    fs.rmSync(outer, { recursive: true, force: true });
    fs.rmSync(emptyGlobal, { recursive: true, force: true });
  });

  assert.equal(findProjectRoot(fakeHome), undefined, '家目录启动必须宣告无项目根');
  const atHome = discoverInstructionFiles(fakeHome, 'auto', emptyGlobal, emptyGlobal);
  assert.equal(
    atHome.find((f) => f.content.includes('家目录上一级')),
    undefined,
    '家目录上一级的 AGENTS.md 绝不能被当作项目指令'
  );

  // 正向对照：workspaceDir 是家目录的子目录时行为不变（起点自身即项目根）。
  const sub = path.join(fakeHome, 'sub');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'AGENTS.md'), '# 子目录真实指令\n', 'utf-8');
  const inSub = discoverInstructionFiles(sub, 'auto', emptyGlobal, emptyGlobal);
  assert.ok(
    inSub.find((f) => f.content.includes('子目录真实指令')),
    '家目录子目录里的指令必须仍然被发现'
  );
  assert.equal(
    inSub.find((f) => f.content.includes('家目录上一级')),
    undefined,
    '子目录启动也不得穿透到家目录的上一级'
  );
});

test('非 UTF-8 全局指令文件：读成不可读，编辑器保存被拒且原字节不变', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-non-utf8-'));
  t.after(() => {
    clearInstructionFileCache();
    fs.rmSync(home, { recursive: true, force: true });
  });
  clearInstructionFileCache();

  const target = path.join(home, 'AGENTS.md');
  // GBK 编码的「你好\n」：C4 E3 BA C3 0A。按 utf-8 解码会产生替换字符，
  // 编辑器保存回去就是 EF BF BD，原始字节不可逆丢失。
  const gbk = Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a]);
  fs.writeFileSync(target, gbk);

  const resolved = resolveGlobalInstructionFile('agents', home);
  assert.equal(resolved.exists, true);
  assert.equal(resolved.readable, false, '非 UTF-8 文件必须报不可读，不能伪装成可编辑的空文件');
  assert.equal(resolved.content, '');

  // 保存路径必须同样被关闭：contentHash 基于解码后的字符串，字节层面的
  // 变化它天然看不见，所以守卫在读取入口而不是保存处。
  const service = new InstructionsGuardService(new Context(), home);
  await assert.rejects(
    service.saveGlobalContent({ filename: 'AGENTS.md', content: '覆盖内容\n' }),
    /not readable|refuses/
  );
  assert.deepEqual(fs.readFileSync(target), gbk, '被拒后磁盘必须保持原始字节');
});

test('readInstructionFile 对 FIFO 先判类型再打开，不会永久挂起', { skip: process.platform === 'win32' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-fifo-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const fifo = path.join(dir, 'AGENTS.md');
  const mk = spawnSync('mkfifo', [fifo]);
  if (mk.error || mk.status !== 0) {
    t.skip('当前环境没有 mkfifo');
    return;
  }

  // readInstructionFile 是同步 API：修复前 openSync 会在无写端 FIFO 上永久
  // 阻塞，连测试进程都会挂死。放进带超时的子进程，才能把「挂起」变成可断言的失败。
  const moduleUrl = new URL('../lib/engine/files.js', import.meta.url).href;
  const script = `
    import { readInstructionFile } from ${JSON.stringify(moduleUrl)};
    const started = Date.now();
    const entry = readInstructionFile(${JSON.stringify(fifo)});
    process.stdout.write(JSON.stringify({ found: entry ?? null, elapsed: Date.now() - started }));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf-8',
    timeout: 5000
  });

  assert.equal(
    child.error,
    undefined,
    `读取 FIFO 必须在超时前返回（修复前会永久挂起）: ${child.error?.message ?? ''}`
  );
  assert.equal(child.status, 0, child.stderr);
  const out = JSON.parse(child.stdout);
  assert.equal(out.found, null, 'FIFO 不是普通文件，必须被丢弃');
});

test('保存全局指令文件写穿符号链接，不替换链接本身', async (t) => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-symlink-save-'));
  const home = path.join(outer, 'home');
  const dotfiles = path.join(outer, 'dotfiles');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(dotfiles, { recursive: true });
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));

  const realTarget = path.join(dotfiles, 'agents-global.md');
  fs.writeFileSync(realTarget, '旧内容\n', 'utf-8');
  const link = path.join(home, 'AGENTS.md');
  try {
    fs.symlinkSync(realTarget, link, 'file');
  } catch (error) {
    t.skip(`当前环境不能创建文件符号链接: ${error.code ?? error.message}`);
    return;
  }

  const res = await saveGlobalInstructionFile('AGENTS.md', '新内容\n', home);
  assert.equal(res.ok, true);
  assert.equal(res.path, link, '返回值必须是用户可见的链接路径');
  assert.ok(fs.lstatSync(link).isSymbolicLink(), '保存绝不能把符号链接替换成普通文件');
  assert.equal(fs.readFileSync(realTarget, 'utf-8'), '新内容\n', '必须写穿到链接目标');
});

test('回收陈旧锁时 rename 被权限拒绝必须立即抛错，而不是忙等到超时', { skip: process.platform === 'win32' }, async (t) => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    t.skip('root 不受目录权限限制');
    return;
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-lock-eacces-'));
  const lockPath = path.join(home, 'AGENTS.md.lock');
  fs.writeFileSync(lockPath, 'not-a-pid', 'utf-8');
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(lockPath, past, past);
  fs.chmodSync(home, 0o555);
  t.after(() => {
    try {
      fs.chmodSync(home, 0o755);
    } catch {
      // 恢复失败不掩盖测试结论
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  const startedAt = Date.now();
  let error;
  try {
    await saveGlobalInstructionFile('AGENTS.md', '内容\n', home);
  } catch (err) {
    error = err;
  }
  const elapsedMs = Date.now() - startedAt;

  assert.ok(error, '必须抛错');
  assert.match(error.message, /AGENTS\.md\.lock/, '错误必须点名锁路径');
  assert.doesNotMatch(error.message, /timed out after/, '必须是权限错误，而不是 10 秒超时兜底');
  assert.ok(elapsedMs < 5000, `必须在毫秒级返回，实际 ${elapsedMs}ms`);
});

test('discoverInstructionFiles: DSH_HOME 等于项目根时同一份 AGENTS.md 只注入一次', (t) => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-home-is-project-'));
  const project = path.join(outer, 'project');
  const agentsHome = path.join(outer, 'agents');
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  fs.mkdirSync(agentsHome, { recursive: true });
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));

  const agentsPath = path.join(project, 'AGENTS.md');
  fs.writeFileSync(agentsPath, '同一份文件\n', 'utf-8');

  // dshHome 与项目根是同一目录：global 与 project 两段会扫到同一个绝对路径。
  const files = discoverInstructionFiles(project, 'auto', project, agentsHome);
  const expected = fs.realpathSync(agentsPath);
  const samePath = files.filter((f) => {
    const resolved = fs.realpathSync(f.path);
    return process.platform === 'win32'
      ? resolved.toLowerCase() === expected.toLowerCase()
      : resolved === expected;
  });
  assert.equal(
    samePath.length,
    1,
    `同一 realpath 只能注入一次，实际: ${samePath.map((f) => f.category).join(', ')}`
  );
  assert.equal(samePath[0].category, 'global', '先发现的全局分类保留');
});

test('readInstructionFile 先判类型再打开：非普通文件不得进入 open', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-order-'));
  t.after(() => {
    clearInstructionFileCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, 'not-a-regular-file.md');
  fs.writeFileSync(file, 'data', 'utf-8');

  // 把类型判定 mock 成「非普通文件」并统计 open 次数：修复前是 open 之后才
  // fstat 判类型，这里会看到 1 次 open；修复后预 stat 直接丢弃，open 为 0。
  t.mock.method(fs, 'statSync', () => ({ isFile: () => false }));
  const realOpen = fs.openSync;
  let opened = 0;
  t.mock.method(fs, 'openSync', (...args) => {
    opened += 1;
    return realOpen.apply(fs, args);
  });

  assert.equal(readInstructionFile(file), undefined);
  assert.equal(opened, 0, '类型判定必须发生在 open 之前');
});

test('锁句柄关闭失败时清理锁文件，不让本进程后续保存卡到 10 秒超时', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-lock-close-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const lockPath = path.join(home, 'AGENTS.md.lock');

  // 先真关 fd 再抛错：模拟「close 报错但句柄已释放」。锁内容以本进程（存活）
  // PID 开头，陈旧锁判定永远不会回收它；实现若不防护 closeSync，锁文件就会
  // 留在此处，本进程后续每次保存都要等满 10 秒超时才失败。
  const realCloseSync = fs.closeSync;
  const closeMock = t.mock.method(fs, 'closeSync', (fd) => {
    realCloseSync(fd);
    throw new Error('EIO: simulated close failure');
  });

  await assert.rejects(saveGlobalInstructionFile('AGENTS.md', '第一次保存\n', home), /EIO/);
  assert.equal(fs.existsSync(lockPath), false, 'close 失败后锁文件必须被清理，不能永久占住');

  closeMock.mock.restore();
  const startedAt = Date.now();
  const second = await saveGlobalInstructionFile('AGENTS.md', '第二次保存\n', home);
  const elapsedMs = Date.now() - startedAt;
  assert.equal(second.ok, true, '第二次保存必须成功');
  assert.ok(elapsedMs < 5000, `第二次保存不得卡到 10 秒超时，实际 ${elapsedMs}ms`);
  assert.equal(fs.readFileSync(path.join(home, 'AGENTS.md'), 'utf-8'), '第二次保存\n');
});

test('回收陈旧锁时删除旧锁被权限拒绝立即抛错，不忙等到超时', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-lock-rename-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const lockPath = path.join(home, 'AGENTS.md.lock');
  fs.writeFileSync(lockPath, 'not-a-pid', 'utf-8');
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(lockPath, past, past);

  const realUnlink = fs.unlinkSync;
  t.mock.method(fs, 'unlinkSync', (p) => {
    // 只拦截回收路径删除旧锁的那一次 unlink：claim 文件清理与正常释放不受影响。
    if (typeof p === 'string' && path.resolve(p) === lockPath) {
      const err = new Error('EACCES: permission denied, unlink');
      err.code = 'EACCES';
      throw err;
    }
    return realUnlink.call(fs, p);
  });

  const startedAt = Date.now();
  let error;
  try {
    await saveGlobalInstructionFile('AGENTS.md', '内容\n', home);
  } catch (err) {
    error = err;
  }
  const elapsedMs = Date.now() - startedAt;

  assert.ok(error, '必须抛错');
  assert.match(error.message, /AGENTS\.md\.lock/, '错误必须点名锁路径');
  assert.doesNotMatch(error.message, /timed out after/, '必须是真实权限错误，而不是 10 秒超时兜底');
  assert.ok(elapsedMs < 5000, `必须在毫秒级返回，实际 ${elapsedMs}ms`);
});

test('A-F04 项目根探测仅认 .git：monorepo 子包 package.json 不截停，根与子包分层正确', (t) => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-monorepo-'));
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-mono-home-'));
  const emptyAgents = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-mono-agents-'));
  t.after(() => {
    for (const d of [outer, emptyHome, emptyAgents]) fs.rmSync(d, { recursive: true, force: true });
  });
  const root = path.join(outer, 'repo');
  const app = path.join(root, 'packages', 'app');
  const src = path.join(app, 'src');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'ROOT_RULE_MARKER\n', 'utf-8');
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'app' }), 'utf-8');
  fs.writeFileSync(path.join(app, 'AGENTS.md'), 'SUB_RULE_MARKER\n', 'utf-8');

  assert.equal(
    findProjectRoot(src),
    root,
    '子包 package.json 不得截停向上寻找 .git 仓库根'
  );
  const files = discoverInstructionFiles(src, 'auto', emptyHome, emptyAgents);
  const rootItem = files.find(
    (f) => f.category === 'project-agents' && f.displayPath === 'AGENTS.md'
  );
  const subItem = files.find(
    (f) => f.category === 'subdirectory' && f.displayPath === 'packages/app/AGENTS.md'
  );
  assert.ok(rootItem, '仓库根 AGENTS.md 必须被发现并归 project-agents');
  assert.equal(rootItem.content, 'ROOT_RULE_MARKER\n');
  assert.ok(subItem, '子包 AGENTS.md 必须归 subdirectory 且 displayPath 相对仓库根');
  assert.equal(subItem.content, 'SUB_RULE_MARKER\n');
});

test('A-F04 无 .git 仅上层 package.json/.dsh 时不上爬，回落 cwd', (t) => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-nogit-'));
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-nogit-home-'));
  const emptyAgents = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-nogit-agents-'));
  t.after(() => {
    for (const d of [outer, emptyHome, emptyAgents]) fs.rmSync(d, { recursive: true, force: true });
  });
  const top = path.join(outer, 'top');
  const deep = path.join(top, 'sub', 'deep');
  fs.mkdirSync(deep, { recursive: true });
  fs.writeFileSync(path.join(top, 'package.json'), JSON.stringify({ name: 'top' }), 'utf-8');
  fs.writeFileSync(path.join(top, 'AGENTS.md'), 'TOP_RULE_MUST_NOT_LOAD\n', 'utf-8');
  assert.equal(findProjectRoot(deep), path.resolve(deep), '无 .git 时最近 package.json 不构成项目根');
  const files = discoverInstructionFiles(deep, 'auto', emptyHome, emptyAgents);
  assert.equal(
    files.find((f) => f.content.includes('TOP_RULE_MUST_NOT_LOAD')),
    undefined,
    '仅上层 package.json 时不得上爬读取祖先 AGENTS.md'
  );

  const topDsh = path.join(outer, 'top-dsh');
  const deepDsh = path.join(topDsh, 'nested');
  fs.mkdirSync(path.join(topDsh, '.dsh'), { recursive: true });
  fs.mkdirSync(deepDsh, { recursive: true });
  fs.writeFileSync(path.join(topDsh, 'AGENTS.md'), 'DSH_MARKER_MUST_NOT_LOAD\n', 'utf-8');
  assert.equal(findProjectRoot(deepDsh), path.resolve(deepDsh), '.dsh 标记不再构成项目根');
  const dshFiles = discoverInstructionFiles(deepDsh, 'auto', emptyHome, emptyAgents);
  assert.equal(
    dshFiles.find((f) => f.content.includes('DSH_MARKER_MUST_NOT_LOAD')),
    undefined,
    '仅上层 .dsh 标记时不得加载祖先 AGENTS.md'
  );
});

test('B-F02 锁等待不阻塞事件循环：活锁超时期间定时器仍能触发', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-lock-liveness-'));
  t.after(() => {
    clearInstructionFileCache();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const lockPath = path.join(home, 'AGENTS.md.lock');
  // 锁内容以当前存活进程 PID 开头：陈旧锁判定永远不会回收它，必须等满 10 秒上限。
  fs.writeFileSync(lockPath, `${process.pid}-${Date.now()}-alive`, 'utf-8');

  let firedAt = 0;
  const startedAt = Date.now();
  const timer = setTimeout(() => {
    firedAt = Date.now() - startedAt;
  }, 50);
  let error;
  try {
    await saveGlobalInstructionFile('AGENTS.md', '等待活锁不应冻结事件循环\n', home);
  } catch (err) {
    error = err;
  }
  clearTimeout(timer);
  const elapsedMs = Date.now() - startedAt;

  assert.ok(error, '活锁必须超时抛错');
  assert.match(error.message, /timed out after/, '错误文案必须保留 10 秒超时说明');
  assert.ok(elapsedMs >= 9500, `必须等满 10 秒超时上限，实际 ${elapsedMs}ms`);
  assert.ok(
    firedAt > 0 && firedAt < elapsedMs,
    `等待期间 50ms 定时器必须触发，firedAt=${firedAt}ms elapsed=${elapsedMs}ms`
  );
  assert.equal(fs.existsSync(path.join(home, 'AGENTS.md')), false, '未拿到锁不得写入目标');
});

test('B-F03 领域层保存不传 baseHash 也拒绝覆盖超过 1 MiB 的目标', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-target-protect-'));
  t.after(() => {
    clearInstructionFileCache();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const target = path.join(home, 'AGENTS.md');
  const original = 'b'.repeat(MAX_SOURCE_BYTES + 1);
  fs.writeFileSync(target, original, 'utf-8');

  await assert.rejects(
    saveGlobalInstructionFile('AGENTS.md', 'tiny', home),
    /not a readable instruction file|larger than/,
    '不带 baseHash 的领域层保存也必须拒绝超限目标'
  );
  assert.equal(fs.statSync(target).size, original.length, '超限目标大小必须原样保留');
  assert.equal(fs.readFileSync(target, 'utf-8'), original, '超限目标必须逐字节不变');
  assert.deepEqual(fs.readdirSync(home), ['AGENTS.md'], '拒绝后不得残留临时文件或锁');

  // 正向对照：不带 baseHash 对不存在目标/普通小文件仍可正常创建与保存。
  const created = await saveGlobalInstructionFile('CLAUDE.md', 'new small content\n', home);
  assert.equal(created.ok, true);
  assert.equal(fs.readFileSync(path.join(home, 'CLAUDE.md'), 'utf-8'), 'new small content\n');
});

test('B-F05 领域层保存拒绝超过 1 MiB 的新内容，恰好 1 MiB 可保存并读回', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-content-limit-'));
  t.after(() => {
    clearInstructionFileCache();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const target = path.join(home, 'AGENTS.md');
  fs.writeFileSync(target, '原内容\n', 'utf-8');

  await assert.rejects(
    saveGlobalInstructionFile('AGENTS.md', 'x'.repeat(MAX_SOURCE_BYTES + 10), home),
    /larger than 1048576 bytes.*edit the file on disk/,
    '超过 1 MiB 的新内容必须在领域层被拒绝，而不是写出自己永远读不回的文件'
  );
  assert.equal(fs.readFileSync(target, 'utf-8'), '原内容\n', '被拒后目标必须逐字节不变');
  assert.deepEqual(fs.readdirSync(home), ['AGENTS.md'], '拒绝后不得残留锁或临时文件');

  const exact = 'a'.repeat(MAX_SOURCE_BYTES);
  const saved = await saveGlobalInstructionFile('AGENTS.md', exact, home);
  assert.equal(saved.ok, true);
  assert.equal(saved.sizeBytes, MAX_SOURCE_BYTES);
  const readBack = resolveGlobalInstructionFile('agents', home);
  assert.equal(readBack.readable, true, '恰好 1 MiB 必须仍被读取侧接受');
  assert.equal(readBack.content, exact, '恰好 1 MiB 保存后必须能原样读回');
});

test('B-F04 领域层保存成功后与冲突被拒后都在 finally 统一失效缓存', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxlift-domain-clear-cache-'));
  t.after(() => {
    clearInstructionFileCache();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const target = path.join(home, 'AGENTS.md');
  const fixed = new Date(Math.floor((Date.now() - 60000) / 1000) * 1000);
  fs.writeFileSync(target, 'AAAA', 'utf-8');
  fs.utimesSync(target, fixed, fixed);
  clearInstructionFileCache();
  assert.equal(readInstructionFile(target).content, 'AAAA', '前置：预热旧缓存');

  const saved = await saveGlobalInstructionFile('AGENTS.md', 'BBBB', home);
  assert.equal(saved.ok, true);
  fs.utimesSync(target, fixed, fixed);
  assert.equal(
    readInstructionFile(target).content,
    'BBBB',
    '领域层保存 finally 必须清缓存，不依赖 RPC 也能看到等长新内容'
  );

  // 冲突路径：外部已改成 CCCC，旧 baseHash 保存被拒；同一整秒 mtime/size 下
  // 若不从 finally 清缓存，下一次读取仍会返回旧缓存 BBBB。
  fs.writeFileSync(target, 'CCCC', 'utf-8');
  fs.utimesSync(target, fixed, fixed);
  const staleHash = createHash('sha1').update('BBBB', 'utf-8').digest('hex');
  const conflicted = await saveGlobalInstructionFile('AGENTS.md', 'DDDD', home, {
    baseHash: staleHash
  });
  assert.equal(conflicted.ok, false);
  assert.equal(conflicted.conflict, true);
  assert.equal(fs.readFileSync(target, 'utf-8'), 'CCCC', '冲突不得覆盖外部新内容');
  assert.equal(
    readInstructionFile(target).content,
    'CCCC',
    '冲突被拒路径的 finally 同样必须清掉旧缓存'
  );
  assert.deepEqual(fs.readdirSync(home), ['AGENTS.md'], '结束后不得残留锁或临时文件');
});
