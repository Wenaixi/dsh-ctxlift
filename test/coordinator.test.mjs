import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { InstructionCoordinator } from '../lib/engine/coordinator.js';
import { DEFAULT_CONFIG } from '../lib/config.js';

function createTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-coord-test-${prefix}-`));
}

function cleanTempDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // 忽略清理异常
  }
}

test('1. InstructionCoordinator: 精准替换官方插件的消息', async () => {
  const tempHome = createTempDir('home');
  const tempProject = createTempDir('proj');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局守护规则\n不可丢失的内容！', 'utf-8');
    fs.writeFileSync(path.join(tempProject, 'CLAUDE.md'), '# 项目规范\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      {
        ...DEFAULT_CONFIG,
        globalPolicy: { mode: 'unlimited' }
      },
      tempHome
    );

    // 模拟官方插件生成的粗暴消息
    const officialMsg = {
      role: 'user',
      content: [{ type: 'text', text: '<system-reminder>\n只有项目规范\n</system-reminder>' }],
      source: { kind: 'agent-instructions', baseline: true }
    };

    const payload = {
      agent: { cwd: tempProject },
      messages: [],
      step: 1
    };

    const next = async () => ({
      messages: [{ role: 'user', content: '用户提问' }, officialMsg]
    });

    const result = await coordinator.handlePreStep(payload, next);

    assert.equal(result.messages.length, 2);
    const replaced = result.messages[1];
    assert.equal(replaced.source.kind, 'agent-instructions');
    assert.ok(replaced.content[0].text.includes('全局守护规则'));
    assert.ok(replaced.content[0].text.includes('不可丢失的内容！'));
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('2. InstructionCoordinator: 无 agent-instructions 消息时不注入（不自主投递）', async () => {
  const tempHome = createTempDir('home-syn');
  const tempProject = createTempDir('proj-syn');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'CLAUDE.md'), '# 全局 CLAUDE 指令\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      {
        ...DEFAULT_CONFIG,
        globalPreference: 'claude',
        globalPolicy: { mode: 'unlimited' }
      },
      tempHome
    );

    const payload = {
      agent: { cwd: tempProject },
      messages: [],
      step: 1
    };

    const next = async () => ({
      messages: [{ role: 'user', content: '你好' }]
    });

    const result = await coordinator.handlePreStep(payload, next);

    // 合体方案：注入通道归官方，ctxlift 只接管官方消息。
    // 无 agent-instructions 消息时不自主投递 → 原样返回。
    assert.equal(result.messages.length, 1);
    assert.equal(result.messages[0].content, '你好');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('3. InstructionCoordinator: 接管替换基线+delta，source 原样保留（杜绝 state 账本破坏）', async () => {
  const tempHome = createTempDir('home-flatmap');
  const tempProject = createTempDir('proj-flatmap');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局指令\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      {
        ...DEFAULT_CONFIG,
        globalPolicy: { mode: 'unlimited' }
      },
      tempHome
    );

    // 场景 A: 官方注入基线消息 → 替换 content、source 原样保留
    const baselineSource = { kind: 'agent-instructions', baseline: true, baselineIdentity: 'abc', changes: [{ action: 'set', scope: 'user-global', path: '~/.dsh/AGENTS.md', digest: 'd1' }] };
    const resA = await coordinator.handlePreStep(
      { agent: { cwd: tempProject }, messages: [], step: 1 },
      async () => ({
        messages: [{ role: 'user', content: [{ type: 'text', text: '官方原文' }], source: baselineSource }]
      })
    );
    const msgA = resA.messages.find(m => m?.source?.kind === 'agent-instructions');
    assert.ok(msgA, '应保留 agent-instructions 消息');
    assert.notEqual(msgA.content[0].text, '官方原文', 'content 应被替换');
    assert.ok(msgA.content[0].text.includes('全局指令'));
    assert.deepEqual(msgA.source, baselineSource, 'source 必须原样保留（state 账本不可改）');
    assert.ok(Array.isArray(msgA.source.changes), 'changes 仍为数组');
    assert.doesNotThrow(() => {
      msgA.source.changes.flatMap(c => [c]);
    });

    // 场景 B: 官方注入 delta 增量消息（无 baseline）→ 同样被接管替换
    const deltaSource = { kind: 'agent-instructions', changes: [{ action: 'replace', scope: '.', path: 'CLAUDE.md', digest: 'd2' }] };
    const resB = await coordinator.handlePreStep(
      { agent: { cwd: tempProject }, messages: [], step: 1 },
      async () => ({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'delta 原文全文未截断' }], source: deltaSource }]
      })
    );
    const msgB = resB.messages.find(m => m?.source?.kind === 'agent-instructions');
    assert.ok(msgB);
    assert.notEqual(msgB.content[0].text, 'delta 原文全文未截断', 'delta content 也应被接管替换');
    assert.ok(msgB.content[0].text.includes('全局指令'));
    assert.deepEqual(msgB.source, deltaSource, 'delta source 原样保留');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('4. InstructionCoordinator: invalidateCache 显式失效缓存并保留活动配置', async () => {
  const tempHome = createTempDir('home-inval');
  const tempProject = createTempDir('proj-inval');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    const globalPath = path.join(tempHome, 'AGENTS.md');
    fs.writeFileSync(globalPath, '# 全局原始版本\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      {
        ...DEFAULT_CONFIG,
        globalPolicy: { mode: 'unlimited', maxBytes: 1024 }
      },
      tempHome
    );

    const firstRender = coordinator.getRenderedInstructions(tempProject);
    assert.ok(firstRender.fullPromptText.includes('全局原始版本'));

    // 动态更新配置（例如改为 disabled）
    coordinator.updateConfig({
      ...DEFAULT_CONFIG,
      globalPolicy: { mode: 'disabled' }
    });
    const secondRender = coordinator.getRenderedInstructions(tempProject);
    assert.equal(secondRender.fullPromptText, '', 'disabled 模式下应为空');

    // 此时外部修改了文件并触发 invalidateCache
    fs.writeFileSync(globalPath, '# 全局修改后版本\n', 'utf-8');
    coordinator.invalidateCache();

    // 再次渲染：验证仍然保持 disabled 配置，未被错误回滚
    const thirdRender = coordinator.getRenderedInstructions(tempProject);
    assert.equal(thirdRender.fullPromptText, '', 'invalidateCache 必须保留当前动态配置');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('5. InstructionCoordinator: reject 决策守卫（无 messages 不崩溃）', async () => {
  const tempHome = createTempDir('home-reject');
  const tempProject = createTempDir('proj-reject');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局指令\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome
    );

    // 模拟用户审批拒绝：官方 PreStepDecision kind=reject 无 messages
    const result = await coordinator.handlePreStep(
      { agent: { cwd: tempProject }, messages: [], step: 1 },
      async () => ({ kind: 'reject' })
    );

    assert.deepEqual(result, { kind: 'reject' }, 'reject 决策原样返回，不崩溃');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('6. InstructionCoordinator: 增量消息不被去重闸误伤（官方原文被替换为截断文本）', async () => {
  const tempHome = createTempDir('home-delta');
  const tempProject = createTempDir('proj-delta');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局截断版\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome
    );

    // 场景：本轮消息是官方增量（带原文全文），必须被替换为截断文本。
    // coordinator 全文只读 agent.session，从不读 surface.nodes / eventAt：旧版挂在这里的
    // surface 与 eventAt 是死参数，看着像「锁住了表面已在该场景」，实际没喂进任何判定。
    const session = { id: 'delta-session' };
    const res = await coordinator.handlePreStep(
      { agent: { cwd: tempProject, session }, messages: [{ role: 'user', content: 'hi' }], step: 2 },
      async () => ({
        kind: 'enter',
        messages: [
          { role: 'user', content: 'hi' },
          { role: 'user', content: [{ type: 'text', text: 'Updated instructions from: CLAUDE.md\n\n这是官方原文全文很长' }], source: { kind: 'agent-instructions', changes: [{ action: 'replace' }] } }
        ]
      })
    );

    const delta = res.messages.find(m => m?.source?.kind === 'agent-instructions');
    assert.ok(delta, 'delta 消息存在');
    assert.notEqual(delta.content[0].text, 'Updated instructions from: CLAUDE.md\n\n这是官方原文全文很长', 'delta 官方原文应被替换');
    assert.ok(delta.content[0].text.includes('全局截断版'), 'delta 替换为截断文本');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('7. InstructionCoordinator: 表面已含同一原文时仍必须替换为截断文本', async () => {
  const tempHome = createTempDir('home-surface-dup');
  const tempProject = createTempDir('proj-surface-dup');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局截断版\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome
    );

    // 回归场景：会话表面里躺着的就是本轮这条消息的原文。
    // 旧实现把「原文已在表面」当成跳过条件，于是未截断原文原样进入决策，
    // 四层截断彻底失效。判定跳过的正确依据只能是「本条已是替换后文本」。
    const rawText = 'Updated instructions from: CLAUDE.md\n\n官方原文全文很长';
    // 同上：只有 agent.session 进入判定，surface / eventAt 是死参数，已删。
    const session = { id: 'surface-dup-session' };
    const res = await coordinator.handlePreStep(
      { agent: { cwd: tempProject, session }, messages: [{ role: 'user', content: 'hi' }], step: 3 },
      async () => ({
        kind: 'enter',
        messages: [
          { role: 'user', content: 'hi' },
          { role: 'user', content: [{ type: 'text', text: rawText }], source: { kind: 'agent-instructions' } }
        ]
      })
    );

    const injected = res.messages.find(m => m?.source?.kind === 'agent-instructions');
    assert.ok(injected, '指令消息仍然存在');
    assert.notEqual(injected.content[0].text, rawText, '原文已在表面时也必须被替换');
    assert.ok(injected.content[0].text.includes('全局截断版'), '应替换为截断文本');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('8. InstructionCoordinator: source 缺 changes 时必须补成数组（官方 isAgentInstructionsSource 契约）', async () => {
  // 官方 dsh-agent-instructions 的 isAgentInstructionsSource 判定为
  // `"changes" in source && Array.isArray(source.changes)`。上游消息若缺 changes，
  // 本插件替换 content 后若不补，官方状态机认不出这条消息，会重新铺基线并把
  // 截断内容覆盖回原文 —— 截断静默失效。这条断言锁住该兜底。
  const tempHome = createTempDir('home-changes-guard');
  const tempProject = createTempDir('proj-changes-guard');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局指令\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome
    );

    // 上游消息的 source 只有 kind：既无 changes，也无 baseline
    const res = await coordinator.handlePreStep(
      { agent: { cwd: tempProject }, messages: [], step: 1 },
      async () => ({
        messages: [
          { role: 'user', content: [{ type: 'text', text: '官方原文' }], source: { kind: 'agent-instructions' } }
        ]
      })
    );

    const msg = res.messages.find(m => m?.source?.kind === 'agent-instructions');
    assert.ok(msg, '应保留 agent-instructions 消息');
    assert.notEqual(msg.content[0].text, '官方原文', 'content 应被替换');
    assert.ok(Array.isArray(msg.source.changes), 'changes 必须兜底为数组');
    assert.deepEqual(msg.source.changes, [], '缺失时兜底为空数组，不得伪造内容');

    // 已有 changes 时必须原样保留，不能被兜底覆盖
    const realChanges = [{ action: 'set', scope: 'user-global', path: 'AGENTS.md', digest: 'd1' }];
    const res2 = await coordinator.handlePreStep(
      { agent: { cwd: tempProject }, messages: [], step: 2 },
      async () => ({
        messages: [
          { role: 'user', content: [{ type: 'text', text: '官方原文' }], source: { kind: 'agent-instructions', changes: realChanges } }
        ]
      })
    );
    const msg2 = res2.messages.find(m => m?.source?.kind === 'agent-instructions');
    assert.deepEqual(msg2.source.changes, realChanges, '已有 changes 必须原样保留');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});
