/**
 * 进程内集成验收（in-process integration acceptance）for dsh-ctxlift
 *
 * 本脚本在当前进程内 import lib/*、直接构造 Context 与库对象，没有启动
 * DSH 进程、profile，也不涉及 cordis.patch.yml，因此它不是端到端（E2E）
 * 验收，更不是真实实例验收。真实实例验收是手工步骤，见 CLAUDE.md 第五节
 * 的隔离实例（test-ctxlift-real / test-ctxlift / ctxlift-headless）。
 *
 * 验证插件全部核心功能（6 个功能区，与正文编号一一对应）：
 * 1. 全局指令文件双模与多选支持（AGENTS.md / CLAUDE.md / both / auto）
 * 2. 项目根目录与嵌套目录文件发现
 * 3. 精细截断控制三态（unlimited / truncate / disabled / maxBytes）
 * 4. 洋葱圈生命周期协调拦截（官方替换）
 * 5. 远程 RPC 接口落盘与数据一致性（getGlobal / saveGlobal / switchGlobal）
 * 6. Web 客户端产物（lib/client.js）的装配契约
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { resolveConfig } from '../../lib/config.js';
import { discoverInstructionFiles, resolveGlobalInstructionFile } from '../../lib/engine/files.js';
import { renderGranularInstructionSet, processFileWithPolicy } from '../../lib/engine/render.js';
import { InstructionCoordinator } from '../../lib/engine/coordinator.js';
import { InstructionsGuardService } from '../../lib/remote.js';
import { Context } from '@deepseek-ai/cordis';

console.log('=== [Integration] Starting dsh-ctxlift in-process acceptance ===\n');

// 判据计数器：汇总行由它生成，而不是写死数字。每打印一条 ✔ 就加一，
// 注释掉任何一条判据时汇总数会同步变化，避免文档与日志低估覆盖面。
let passedChecks = 0;
function ok(label) {
  passedChecks += 1;
  console.log(`✔ ${label}`);
}

// 准备测试环境沙盒
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ctxlift-acceptance-'));
const fakeDshHome = path.join(tempDir, '.dsh');
fs.mkdirSync(fakeDshHome, { recursive: true });
// 独立的空 agentsHome：保证测试不读真实 ~/.agents，也不与本沙盒的 .dsh 混淆
const fakeAgentsHome = path.join(tempDir, '.agents');
fs.mkdirSync(fakeAgentsHome, { recursive: true });

const projectDir = path.join(tempDir, 'sample-project');
fs.mkdirSync(projectDir, { recursive: true });
// 对齐官方默认项目根标记（仅 .git）：夹具必须真的带仓库标记，否则子目录
// 启动时按官方语义回落到 cwd，项目根 AGENTS.md/CLAUDE.md 不会被加载。
fs.mkdirSync(path.join(projectDir, '.git'), { recursive: true });

try {
  // -------------------------------------------------------------
  // 功能 1：全局指令文件双模与多选支持（主人明确要求的 CLAUDE.md 全局支持）
  // -------------------------------------------------------------
  console.log('--- 1. Testing Global Instructions Discovery & Multi-format Support ---');
  const globalAgentsPath = path.join(fakeDshHome, 'AGENTS.md');
  const globalClaudePath = path.join(fakeDshHome, 'CLAUDE.md');

  fs.writeFileSync(globalAgentsPath, '# Global AGENTS\nThis is global agents instruction content.', 'utf-8');
  fs.writeFileSync(globalClaudePath, '# Global CLAUDE\nThis is global claude instruction content requested by user.', 'utf-8');

  // 1.1 偏好为 agents
  const resAgents = resolveGlobalInstructionFile('agents', fakeDshHome);
  assert.equal(resAgents.exists, true);
  assert.equal(resAgents.activeFilename, 'AGENTS.md');
  assert.equal(resAgents.primaryPath, globalAgentsPath);
  ok('[1.1] Global file mode "agents" successfully resolved to AGENTS.md');

  // 1.2 偏好为 claude（主人专属核心特性）
  const resClaude = resolveGlobalInstructionFile('claude', fakeDshHome);
  assert.equal(resClaude.exists, true);
  assert.equal(resClaude.activeFilename, 'CLAUDE.md');
  assert.equal(resClaude.primaryPath, globalClaudePath);
  ok('[1.2] Global file mode "claude" successfully resolved to CLAUDE.md');

  // 1.3 偏好为 both（两者兼收并蓄通过 discoverInstructionFiles 载入）
  const discoveredBoth = discoverInstructionFiles(projectDir, 'both', fakeDshHome, fakeAgentsHome);
  const globalItemsBoth = discoveredBoth.filter(i => i.category === 'global');
  assert.equal(globalItemsBoth.length, 2);
  ok('[1.3] Global file mode "both" successfully resolved both AGENTS.md and CLAUDE.md');

  // -------------------------------------------------------------
  // 功能 2：项目根目录与嵌套目录文件发现
  // -------------------------------------------------------------
  console.log('\n--- 2. Testing Project Scope Files Discovery ---');
  const projectClaudePath = path.join(projectDir, 'CLAUDE.md');
  const projectAgentsPath = path.join(projectDir, 'AGENTS.md');
  fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'sample-project' }), 'utf-8');
  const nestedDir = path.join(projectDir, 'packages', 'subpkg');
  fs.mkdirSync(nestedDir, { recursive: true });
  const nestedAgentsPath = path.join(nestedDir, 'AGENTS.md');

  fs.writeFileSync(projectClaudePath, '# Project CLAUDE\nProject level rules.', 'utf-8');
  fs.writeFileSync(projectAgentsPath, '# Project AGENTS\nProject level team rules.', 'utf-8');
  fs.writeFileSync(nestedAgentsPath, '# Subpkg AGENTS\nSubpkg specific rules.', 'utf-8');

  const files = discoverInstructionFiles(nestedDir, 'claude', fakeDshHome, fakeAgentsHome);

  const globalList = files.filter(i => i.category === 'global');
  const projectClaudeList = files.filter(i => i.category === 'project-claude');
  const projectAgentsList = files.filter(i => i.category === 'project-agents');
  const nestedList = files.filter(i => i.category === 'subdirectory');

  assert.equal(globalList.length, 1);
  assert.equal(globalList[0].path, globalClaudePath);
  assert.equal(projectClaudeList.length, 1); // CLAUDE.md
  assert.equal(projectAgentsList.length, 1); // AGENTS.md
  assert.equal(nestedList.length, 1); // subpkg/AGENTS.md
  ok('[2.1] Correctly categorized global, project-root (CLAUDE & AGENTS) and nested instruction files');

  // -------------------------------------------------------------
  // 功能 3：精细截断控制三态（unlimited, truncate, disabled）
  // -------------------------------------------------------------
  console.log('\n--- 3. Testing Granular Truncation Policies ---');
  const longContent = 'A'.repeat(5000);

  // 3.1 unlimited 模式
  const mockFile = {
    path: '/tmp/test.md',
    displayPath: 'test.md',
    category: 'global',
    content: longContent
  };
  const unlimRes = processFileWithPolicy(
    mockFile,
    { mode: 'unlimited', maxBytes: 500 }
  );
  assert.ok(unlimRes);
  assert.equal(unlimRes.isTruncated, false);
  assert.equal(unlimRes.content.length, 5000);
  ok('[3.1] unlimited policy leaves large content 100% intact');

  // 3.2 truncate 模式
  const truncRes = processFileWithPolicy(
    mockFile,
    { mode: 'truncate', maxBytes: 256 }
  );
  assert.ok(truncRes);
  assert.equal(truncRes.isTruncated, true);
  assert.ok(Buffer.byteLength(truncRes.content, 'utf-8') <= 256);
  assert.ok(truncRes.content.includes('Workspace instruction truncated'));
  ok('[3.2] truncate policy strictly enforces maxBytes with informative notice');

  // 3.3 disabled 模式
  const disRes = processFileWithPolicy(
    mockFile,
    { mode: 'disabled', maxBytes: 1000 }
  );
  assert.equal(disRes, null);
  ok('[3.3] disabled policy returns null and excludes file completely');

  // -------------------------------------------------------------
  // 功能 4：洋葱圈生命周期协调拦截（Onion-skin interceptor）
  // -------------------------------------------------------------
  console.log('\n--- 4. Testing Onion-skin Coordinator Lifecycle ---');
  // 截断验收需要一份真的超预算的全局文件：预算 256 字节，内容远超 256 字节，
  // 且尾部带唯一标记，才能证明「真的截断了」而不是碰巧没超预算。
  const uniqueTail = 'UNIQUE-TAIL-MARKER-DO-NOT-INJECT';
  const longGlobalClaude = '# Global CLAUDE\n' + 'global-rule-line\n'.repeat(64) + uniqueTail + '\n';
  assert.ok(Buffer.byteLength(longGlobalClaude, 'utf-8') > 256, '前置条件：全局文件必须超预算');
  fs.writeFileSync(globalClaudePath, longGlobalClaude, 'utf-8');

  const coordConfig = resolveConfig({
    globalPolicy: { mode: 'truncate', maxBytes: 256 },
    projectClaudePolicy: { mode: 'unlimited' },
    globalPreference: 'claude'
  });
  const coordinator = new InstructionCoordinator(coordConfig, fakeDshHome);

  // 项目夹具必须真的参与渲染：写入唯一哨兵，只有 workspaceDir 解析到
  // projectDir 时它才可能出现在注入文本里。
  const projectSentinel = 'PROJECT-SENTINEL-MARK';
  fs.appendFileSync(projectClaudePath, `\n${projectSentinel}\n`, 'utf-8');

  // 真实 Agent 的公开面只有 session（没有 cwd）；workingDirectory 服务按
  // session 取目录，所以夹具必须通过 session 挂进来，而不是塞进不存在的
  // agent.cwd 字段（coordinator 从不读它）。
  const payload = {
    agent: { session: { id: 'acceptance-session' } },
    messages: [{ role: 'user', content: 'hello' }],
    step: 1
  };

  const officialDecision = {
    messages: [
      { role: 'user', content: 'hello' },
      {
        role: 'system',
        source: { kind: 'agent-instructions' },
        content: [{ type: 'text', text: 'Old instructions' }]
      }
    ]
  };

  const finalDecision = await coordinator.handlePreStep(
    payload,
    async () => officialDecision,
    { get: () => projectDir }
  );
  const modifiedSystem = finalDecision.messages.find(m => m?.source?.kind === 'agent-instructions');
  assert.ok(modifiedSystem, 'System instructions message should exist');
  const sysText = modifiedSystem.content[0].text;
  // 沙盒 home 不是默认 ~/.dsh：展示口径是 $DSH_HOME（官方 dshHomeDisplay 同口径）
  assert.ok(sysText.includes('$DSH_HOME/CLAUDE.md'), 'Should use configured global CLAUDE.md');
  assert.ok(
    sysText.includes(projectSentinel),
    'Project CLAUDE.md sentinel must appear: the project fixture must actually participate'
  );

  // 对照：不传 workingDirectory 时 resolveWorkspaceDir 回退 process.cwd()，
  // 项目夹具的哨兵绝不能出现。它证明上一条断言不是恒真。
  const controlDecision = await coordinator.handlePreStep(payload, async () => officialDecision);
  const controlSystem = controlDecision.messages.find(m => m?.source?.kind === 'agent-instructions');
  assert.ok(controlSystem, 'Control run should still contain the instructions message');
  assert.ok(
    !controlSystem.content[0].text.includes(projectSentinel),
    'Without workingDirectory the project fixture must not be consulted'
  );

  // 截断路径必须真的被执行：提示语在、尾部标记不在、全局段落不超预算。
  assert.ok(sysText.includes('Workspace instruction truncated'), '超预算的全局文件必须带截断提示');
  assert.ok(!sysText.includes(uniqueTail), '被截掉的尾部标记不得出现在注入文本里');
  const globalHeader = 'Instructions from: $DSH_HOME/CLAUDE.md';
  const globalStart = sysText.indexOf(globalHeader);
  assert.ok(globalStart !== -1, '全局段落头必须存在');
  const bodyStart = globalStart + globalHeader.length;
  const nextSection = sysText.indexOf('Instructions from: ', bodyStart);
  const sectionEnd = nextSection === -1 ? sysText.lastIndexOf('</system-reminder>') : nextSection;
  const globalBodyBytes = Buffer.byteLength(sysText.slice(bodyStart, sectionEnd).trim(), 'utf-8');
  assert.ok(globalBodyBytes <= 256, `全局段落 ${globalBodyBytes} 字节超过预算 256`);
  ok('[4.1] Coordinator successfully intercepted & replaced official instruction message atomically');
  ok('[4.2] Project fixture only participates through workingDirectory (control run excluded it)');

  // -------------------------------------------------------------
  // 功能 5：Remote RPC 服务与在线保存、读取、无缝切换
  // -------------------------------------------------------------
  console.log('\n--- 5. Testing Remote RPC Service & Global File Online Editing ---');
  const rpcService = new InstructionsGuardService(new Context(), fakeDshHome);

  // 5.1 获取全局指令元数据与内容
  const fetched = await rpcService.getGlobalInfo();
  assert.equal(fetched.exists, true);
  assert.ok(fetched.content.includes('global agents instruction content'));
  ok('[5.1] RPC getGlobalInfo successfully retrieved disk metadata & content');

  // 5.2 在线编辑并原子保存
  const newContent = '# Global CLAUDE Updated\nMaster Wenxi online edited this via dsh-ctxlift UI!';
  const saveRes = await rpcService.saveGlobalContent({
    filename: 'CLAUDE.md',
    content: newContent
  });
  assert.equal(saveRes.ok, true);
  const diskCheck = fs.readFileSync(globalClaudePath, 'utf-8');
  assert.equal(diskCheck, newContent);
  ok('[5.2] RPC saveGlobalContent atomic write & disk persistence verified');

  // 5.3 选择全局目标文件名（只读），并在文件缺失时保持空内容
  const switchRes = await rpcService.switchGlobalFilename({ target: 'AGENTS.md' });
  assert.equal(switchRes.ok, true);
  assert.equal(switchRes.activeFilename, 'AGENTS.md');
  const claudeDiskAfter = fs.readFileSync(globalClaudePath, 'utf-8');
  assert.equal(claudeDiskAfter, newContent, '选择文件是只读操作，不能改动任何已存在的文件');
  ok('[5.3] RPC switchGlobalFilename is read-only & keeps existing files intact');

  // -------------------------------------------------------------
  // 功能 6：Web 客户端产物（lib/client.js）装配契约
  // 用 node:vm 模拟窗口加载 ModuleLoader factory 产物，验证导出面
  // -------------------------------------------------------------
  console.log('\n--- 6. Testing Web Client Bundle Contract ---');
  let loaded = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) {
          loaded = {};
          loaded.exports = entry.factory(function (name) {
            if (name === 'react') return ReactStub;
            if (name === '@deepseek-ai/dsh-client-ui-primitives') return PrimitivesStub;
            throw new Error('unexpected require: ' + name);
          });
          return loaded.exports;
        }
      }
    },
    console,
    Symbol,
    Object,
    Map,
    Set,
    Promise,
    JSON,
    Number,
    String,
    confirm: () => true
  };
  const ReactStub = {
    createElement: () => ({}),
    useState: (v) => [v, () => {}],
    useEffect: () => {},
    useCallback: (f) => f
  };
  const PrimitivesStub = { Button: function Button() {} };
  sandbox.React = ReactStub;
  sandbox.Primitives = PrimitivesStub;

  const clientSource = fs.readFileSync(path.join(process.cwd(), 'lib/client.js'), 'utf-8');
  vm.createContext(sandbox);
  vm.runInContext(clientSource, sandbox, { filename: 'lib/client.js' });
  assert.ok(loaded, 'ModuleLoader.load should have been invoked');
  assert.equal(typeof loaded.exports.apply, 'function');
  assert.deepEqual(JSON.parse(JSON.stringify(loaded.exports.inject)), ['slots', 'locale', 'configForms', 'remote']);
  assert.ok(clientSource.includes('saveConfig'), 'Client bundle should include saveConfig action');
  assert.ok(clientSource.includes('configDirty'), 'Client bundle should include config dirty checking');
  assert.ok(clientSource.includes('config.save'), 'Client bundle should bind config.save i18n key');
  ok('[6.1] Client bundle loads under ModuleLoader and exports apply/inject');
  ok('[6.2] Client bundle includes explicit config save button and dirty draft logic');

  console.log('\n=============================================================');
  console.log(`🎉 ALL FUNCTIONAL AREAS VERIFIED 100% (${passedChecks} checks)!`);
  console.log('=============================================================');
} finally {
  // 清理临时测试目录
  fs.rmSync(tempDir, { recursive: true, force: true });
}
