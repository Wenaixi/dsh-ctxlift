import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { InstructionCoordinator } from '../lib/engine/coordinator.js';
import { clearInstructionFileCache, instructionFileCacheEntries } from '../lib/engine/files.js';
import { BASELINE_REPLACEMENT_INTRO } from '../lib/engine/render.js';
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
      agent: { session: { id: 'test-session' } },
      messages: [],
      step: 1
    };

    const next = async () => ({
      messages: [{ role: 'user', content: '用户提问' }, officialMsg]
    });

    const result = await coordinator.handlePreStep(payload, next, { get: () => tempProject });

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

test('2. InstructionCoordinator: 无官方指令消息但存在全局 CLAUDE.md 时自主投递替换基线', async () => {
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
      agent: { session: { id: 'claude-only-session' } },
      messages: [],
      step: 1
    };

    const next = async () => ({
      messages: [{ role: 'user', content: '你好' }]
    });

    const result = await coordinator.handlePreStep(payload, next);
    // 官方只跟踪 AGENTS.md；仅全局 CLAUDE.md 时官方没有任何指令消息，
    // 插件必须用自己的独立 kind 追加替换基线，模型才收得到规则。
    assert.equal(result.messages.length, 2, '无官方消息时插件必须追加一条自有替换基线');
    assert.equal(result.messages[0].content, '你好');
    const own = result.messages[1];
    assert.equal(own.source.kind, 'ctxlift-instructions', '插件自有消息必须使用独立 kind');
    assert.equal(own.source.baseline, true);
    assert.ok(own.content[0].text.includes('全局 CLAUDE 指令'));
    assert.ok(
      own.content[0].text.includes(
        'This complete workspace instruction baseline replaces all earlier workspace instruction baselines.'
      ),
      '替换基线必须带替换引导语'
    );
    const again = await coordinator.handlePreStep(payload, next);
    assert.equal(again.messages.length, 1, '同签名无变化下一步不得重复追加');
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
      { agent: { session: { id: 'flatmap-baseline' } }, messages: [], step: 1 },
      async () => ({
        messages: [{ role: 'user', content: [{ type: 'text', text: '官方原文' }], source: baselineSource }]
      }),
      { get: () => tempProject }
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
      { agent: { session: { id: 'flatmap-delta' } }, messages: [], step: 1 },
      async () => ({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'delta 原文全文未截断' }], source: deltaSource }]
      }),
      { get: () => tempProject }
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

test('4b. InstructionCoordinator: invalidateCache 真正清空 stat 门缓存（等长改写且 mtime 未变）', async () => {
  // 上面用例 4 只验证「invalidateCache 不回滚动态配置」：它写文件后外部 mtime 已变，
  // 且 disabled 策略本就渲染为空，即使 invalidateCache 什么都不做也照样通过。
  // 真正只有 invalidateCache 能覆盖的场景是：等长改写且 (mtimeMs, size) 都没变。
  const tempHome = createTempDir('home-inval-stat');
  const tempProject = createTempDir('proj-inval-stat');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    const globalPath = path.join(tempHome, 'AGENTS.md');
    // 整秒时间戳：跨平台都能精确还原，保证 stat 门一定命中旧条目
    const fixed = new Date(Math.floor((Date.now() - 60000) / 1000) * 1000);
    fs.writeFileSync(globalPath, 'AAAA', 'utf-8');
    fs.utimesSync(globalPath, fixed, fixed);

    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome
    );

    const render = () => coordinator.getRenderedInstructions(tempProject).fullPromptText;
    assert.ok(render().includes('AAAA'), '首次渲染必须读到第一版');

    // 等长改写 + 还原同一 mtime：stat 门的 (mtimeMs, size) 双等判定「未变」
    fs.writeFileSync(globalPath, 'BBBB', 'utf-8');
    fs.utimesSync(globalPath, fixed, fixed);
    assert.ok(render().includes('AAAA'), '对照：未显式失效时 stat 门必须命中旧缓存');

    coordinator.invalidateCache();
    assert.ok(render().includes('BBBB'), 'invalidateCache 后必须重新读盘，看到等长改写');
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
      { agent: {}, messages: [], step: 1 },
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
      { agent: { session }, messages: [{ role: 'user', content: 'hi' }], step: 2 },
      async () => ({
        kind: 'enter',
        messages: [
          { role: 'user', content: 'hi' },
          { role: 'user', content: [{ type: 'text', text: 'Updated instructions from: CLAUDE.md\n\n这是官方原文全文很长' }], source: { kind: 'agent-instructions', changes: [{ action: 'replace' }] } }
        ]
      }),
      { get: () => tempProject }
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
    // surface / eventAt 对现行实现是死参数（只读 agent.session 的 id），
    // 但对旧闸门正是判据：它靠表面节点与 eventAt 读出原文并跳过替换。
    // 保留这两个夹具，这条用例才能对「原文已在表面就跳过」的回归类缺陷变红；
    // 删掉它们后旧实现同样能通过，回归锁等于失效。
    const session = {
      id: 'surface-dup-session',
      surface: { nodes: [0] },
      eventAt: () => ({
        type: 'user/message',
        data: {
          source: { kind: 'agent-instructions' },
          content: [{ type: 'text', text: rawText }]
        }
      })
    };
    const res = await coordinator.handlePreStep(
      { agent: { session }, messages: [{ role: 'user', content: 'hi' }], step: 3 },
      async () => ({
        kind: 'enter',
        messages: [
          { role: 'user', content: 'hi' },
          { role: 'user', content: [{ type: 'text', text: rawText }], source: { kind: 'agent-instructions' } }
        ]
      }),
      { get: () => tempProject }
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
      { agent: { session: { id: 'changes-guard-1' } }, messages: [], step: 1 },
      async () => ({
        messages: [
          { role: 'user', content: [{ type: 'text', text: '官方原文' }], source: { kind: 'agent-instructions' } }
        ]
      }),
      { get: () => tempProject }
    );

    const msg = res.messages.find(m => m?.source?.kind === 'agent-instructions');
    assert.ok(msg, '应保留 agent-instructions 消息');
    assert.notEqual(msg.content[0].text, '官方原文', 'content 应被替换');
    assert.ok(Array.isArray(msg.source.changes), 'changes 必须兜底为数组');
    assert.deepEqual(msg.source.changes, [], '缺失时兜底为空数组，不得伪造内容');

    // 已有 changes 时必须原样保留，不能被兜底覆盖
    const realChanges = [{ action: 'set', scope: 'user-global', path: 'AGENTS.md', digest: 'd1' }];
    const res2 = await coordinator.handlePreStep(
      { agent: { session: { id: 'changes-guard-2' } }, messages: [], step: 2 },
      async () => ({
        messages: [
          { role: 'user', content: [{ type: 'text', text: '官方原文' }], source: { kind: 'agent-instructions', changes: realChanges } }
        ]
      }),
      { get: () => tempProject }
    );
    const msg2 = res2.messages.find(m => m?.source?.kind === 'agent-instructions');
    assert.deepEqual(msg2.source.changes, realChanges, '已有 changes 必须原样保留');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('9. InstructionCoordinator: delta 只渲染本次变更的文件，匹配不上回退全量', async () => {
  const tempHome = createTempDir('home-delta-narrow');
  const tempProject = createTempDir('proj-delta-narrow');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局根\n', 'utf-8');
    fs.writeFileSync(path.join(tempProject, 'CLAUDE.md'), '# 项目 CLAUDE 内容\n'.repeat(8), 'utf-8');
    fs.writeFileSync(path.join(tempProject, 'AGENTS.md'), '# 项目 AGENTS 内容\n'.repeat(8), 'utf-8');

    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome
    );

    const run = async (source) => {
      const res = await coordinator.handlePreStep(
        { agent: { session: { id: 'delta-narrow' } }, messages: [], step: 1 },
        async () => ({
          messages: [
            { role: 'user', content: [{ type: 'text', text: '官方原文' }], source }
          ]
        }),
        // 宿主 workingDirectory 服务：新版 payload 不再带 cwd 字段，
        // 不传这个服务时协调器会回退到 process.cwd()（即本仓库自身）。
        { get: () => tempProject }
      );
      const msg = res.messages.find((m) => m?.source?.kind === 'agent-instructions');
      return { text: msg.content[0].text, source: msg.source };
    };

    // 基线：两份项目文件都在
    const baselineSource = {
      kind: 'agent-instructions',
      baseline: true,
      baselineIdentity: 'id-1',
      changes: [
        { action: 'set', scope: '.', path: 'CLAUDE.md', digest: 'd1' },
        { action: 'set', scope: '.', path: 'AGENTS.md', digest: 'd2' }
      ]
    };
    const baseline = await run(baselineSource);
    assert.ok(baseline.text.includes('项目 CLAUDE 内容'));
    assert.ok(baseline.text.includes('项目 AGENTS 内容'));

    // 指向其中一份的 delta：只含 CLAUDE.md，且字节数明显小于基线
    const deltaSource = {
      kind: 'agent-instructions',
      changes: [{ action: 'replace', scope: '.', path: 'CLAUDE.md', digest: 'd3' }]
    };
    const delta = await run(deltaSource);
    assert.ok(delta.text.includes('项目 CLAUDE 内容'), '变更文件必须保留');
    assert.ok(!delta.text.includes('项目 AGENTS 内容'), '未变更文件不得出现在 delta 里');
    assert.ok(
      Buffer.byteLength(delta.text, 'utf-8') < Buffer.byteLength(baseline.text, 'utf-8'),
      'delta 必须明显小于全量基线'
    );
    assert.deepEqual(delta.source, deltaSource, 'source 账本原样保留');

    // 路径匹配不上：保守回退全量。未解析项的语义是「旧基线不可信」，
    // 所以回退文本必须带「替换此前全部基线」引导语，而不是普通全量。
    const unmatched = await run({
      kind: 'agent-instructions',
      changes: [{ action: 'replace', scope: '.', path: 'nonexistent.md', digest: 'd4' }]
    });
    assert.ok(unmatched.text.includes('项目 CLAUDE 内容'));
    assert.ok(unmatched.text.includes('项目 AGENTS 内容'));
    assert.ok(
      unmatched.text.includes(BASELINE_REPLACEMENT_INTRO),
      '未解析回退必须声明旧基线失效'
    );
    assert.equal(
      unmatched.text.replace(`${BASELINE_REPLACEMENT_INTRO} `, ''),
      coordinator.getRenderedInstructions(tempProject).fullPromptText,
      '除替换引导语外必须与全量渲染逐字一致'
    );

    // 含 remove 的 delta：不再整条回退全量，而是删除说明（旧指令作废）
    const withRemove = await run({
      kind: 'agent-instructions',
      changes: [{ action: 'remove', scope: '.', path: 'AGENTS.md', digest: 'd5' }]
    });
    assert.ok(withRemove.text.includes('Instructions removed: AGENTS.md'));
    assert.ok(!withRemove.text.includes('项目 AGENTS 内容'), '被删文件不得再以旧内容出现');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('10. InstructionCoordinator: 远程执行主机下原样放行官方消息', async () => {
  const tempHome = createTempDir('home-remote-host');
  const tempProject = createTempDir('proj-remote-host');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 本机全局指令\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome
    );

    // 官方在远程执行主机下注入的消息：内容来自远端 checkout，本机磁盘没有。
    const original = {
      role: 'user',
      content: [{ type: 'text', text: '<system-reminder>\n远端 checkout 的原文\n</system-reminder>' }],
      source: { kind: 'agent-instructions', baseline: true }
    };
    const payload = { agent: { session: { id: 'remote-session' } }, messages: [], step: 1 };
    const next = async () => ({ kind: 'enter', messages: [original] });

    // 执行主机存在：本机发现逻辑读的是错误目录，必须原样放行官方消息
    const remote = await coordinator.handlePreStep(payload, next, {
      get: () => tempProject,
      host: () => ({ id: 'ssh-1', cwd: '/remote' })
    });
    assert.deepEqual(
      remote.messages,
      [original],
      '远程主机下 messages 必须逐字等于官方原文，不得被本机内容替换'
    );

    // 执行主机不存在（本机执行）：同一条消息仍必须被替换（可失败检验的另一半）
    const local = await coordinator.handlePreStep(payload, next, {
      get: () => tempProject,
      host: () => undefined
    });
    assert.notEqual(
      local.messages[0].content[0].text,
      original.content[0].text,
      '本机执行时仍必须替换官方消息'
    );
    assert.ok(local.messages[0].content[0].text.includes('本机全局指令'));
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('11. InstructionCoordinator: delta 无有效变更项时回退最小提示，不生成空文本消息', async () => {
  const tempHome = createTempDir('home-empty-delta');
  const tempProject = createTempDir('proj-empty-delta');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局内容\n', 'utf-8');

    // 四层全 disabled：文件都被发现，但没有任何内容能进入上下文
    const coordinator = new InstructionCoordinator(
      {
        ...DEFAULT_CONFIG,
        globalPolicy: { mode: 'disabled' },
        projectClaudePolicy: { mode: 'disabled' },
        projectAgentsPolicy: { mode: 'disabled' },
        subdirectoriesPolicy: { mode: 'disabled' }
      },
      tempHome
    );

    const res = await coordinator.handlePreStep(
      { agent: { session: { id: 'empty-delta' } }, messages: [], step: 1 },
      async () => ({
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: '官方 delta 原文' }],
            source: {
              kind: 'agent-instructions',
              // 没有 path 的异常条目：既无可渲染文件，也不算「未解析路径」，
              // 对应 sections.length === 0 的普通回退分支。
              changes: [{ action: 'replace', scope: '.', digest: 'd1' }]
            }
          }
        ]
      }),
      { get: () => tempProject }
    );

    const msg = res.messages[0];
    assert.equal(
      msg.content[0].text,
      '<system-reminder>\nNo workspace instructions are active.\n</system-reminder>',
      '收窄结果为空时必须回退最小提示'
    );
    assert.notEqual(msg.content[0].text, '', '绝不能生成空文本消息');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('12. InstructionCoordinator: changes 点名的 cwd 之下目录指令不被丢弃', async () => {
  const tempHome = createTempDir('home-descendant');
  const tempProject = createTempDir('proj-descendant');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局根\n', 'utf-8');
    fs.writeFileSync(path.join(tempProject, 'AGENTS.md'), '# 项目根指令\n', 'utf-8');
    const nestedDir = path.join(tempProject, 'packages', 'core');
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(nestedDir, 'AGENTS.md'), '# 后代独特文本\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome
    );

    // 旧行为：cwd 就是项目根，后代目录本来不在扫描范围
    const baseline = coordinator.getRenderedInstructions(tempProject);
    assert.ok(baseline.fullPromptText.includes('项目根指令'));
    assert.ok(!baseline.fullPromptText.includes('后代独特文本'), '不传 extra 时保持旧行为');

    // 官方 changes 账本点名后代文件：delta 必须包含它，而不是回退祖先全量
    const deltaSource = {
      kind: 'agent-instructions',
      changes: [{ action: 'replace', scope: '.', path: 'packages/core/AGENTS.md', digest: 'd9' }]
    };
    const res = await coordinator.handlePreStep(
      { agent: { session: { id: 'descendant' } }, messages: [], step: 1 },
      async () => ({
        messages: [
          { role: 'user', content: [{ type: 'text', text: '官方 delta 原文' }], source: deltaSource }
        ]
      }),
      { get: () => tempProject }
    );
    const msg = res.messages.find((m) => m?.source?.kind === 'agent-instructions');
    assert.ok(msg.content[0].text.includes('后代独特文本'), '后代指令必须被纳入渲染');
    assert.ok(!msg.content[0].text.includes('项目根指令'), 'delta 不得回退成祖先全量');
    assert.deepEqual(msg.source, deltaSource, 'source 账本原样保留');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('13. InstructionCoordinator: 已中止的 signal 在文件发现前抛 AbortError', async () => {
  const tempHome = createTempDir('home-abort');
  const tempProject = createTempDir('proj-abort');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局指令\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome
    );

    const controller = new AbortController();
    controller.abort();

    // 与宿主 agent-instructions 一致：compose 之后发现已中止就抛 AbortError，
    // 而不是继续扫描并读取整条指令链（纯浪费 I/O）。
    await assert.rejects(
      coordinator.handlePreStep(
        { agent: { session: { id: 'aborted' } }, messages: [], step: 1, signal: controller.signal },
        async () => ({
          kind: 'enter',
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: '官方原文' }],
              source: { kind: 'agent-instructions', baseline: true }
            }
          ]
        }),
        { get: () => tempProject }
      ),
      (err) => err?.name === 'AbortError'
    );
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('14. InstructionCoordinator: 官方 displayPath 的前导 ./ 不破坏 delta 收窄', async () => {
  const tempHome = createTempDir('home-escape');
  const tempProject = createTempDir('proj-escape');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局根\n', 'utf-8');
    // 首段撞上保留作用域名 user-global：官方 escapeProjectDisplayPath 会给
    // 相对路径加 './' 前缀（agent-instructions/src/render.ts:234-239）。
    const reservedDir = path.join(tempProject, 'user-global');
    const nestedDir = path.join(reservedDir, 'nested');
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(reservedDir, 'AGENTS.md'), '# 保留目录指令 X\n', 'utf-8');
    fs.writeFileSync(path.join(nestedDir, 'AGENTS.md'), '# 另一子目录指令 Y\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome
    );

    const res = await coordinator.handlePreStep(
      { agent: { session: { id: 'escape' } }, messages: [], step: 1 },
      async () => ({
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: '官方 delta 原文' }],
            source: {
              kind: 'agent-instructions',
              changes: [{ action: 'replace', scope: '.', path: './user-global/AGENTS.md', digest: 'd1' }]
            }
          }
        ]
      }),
      // cwd 在 user-global/nested：user-global 与 nested 两层都在祖先链上，
      // 不收窄而回退全量时会同时渲染 X 与 Y，断言因此能区分两条路径。
      { get: () => nestedDir }
    );

    const msg = res.messages.find((m) => m?.source?.kind === 'agent-instructions');
    assert.ok(msg.content[0].text.includes('保留目录指令 X'), '变更文件必须被保留');
    assert.ok(
      !msg.content[0].text.includes('另一子目录指令 Y'),
      '未变更文件不得出现：./ 前缀必须被归一化，否则 delta 静默回退全量'
    );
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('15. InstructionCoordinator: 基线消息带官方「替换此前全部基线」引导语', async () => {
  const tempHome = createTempDir('home-baseline-intro');
  const tempProject = createTempDir('proj-baseline-intro');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局基线指令\n', 'utf-8');
    fs.writeFileSync(path.join(tempProject, 'CLAUDE.md'), '# 项目基线指令\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome
    );

    const res = await coordinator.handlePreStep(
      { agent: { session: { id: 'baseline-intro' } }, messages: [], step: 1 },
      async () => ({
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: '官方基线原文' }],
            source: {
              kind: 'agent-instructions',
              baseline: true,
              baselineIdentity: 'id-1',
              changes: [{ action: 'set', scope: '.', path: 'CLAUDE.md', digest: 'd1' }]
            }
          }
        ]
      }),
      { get: () => tempProject }
    );

    const msg = res.messages.find((m) => m?.source?.kind === 'agent-instructions');
    assert.ok(
      msg.content[0].text.includes(
        'This complete workspace instruction baseline replaces all earlier workspace instruction baselines.'
      ),
      '基线消息必须带替换引导语，否则模型会继续沿用历史旧基线'
    );
    assert.ok(msg.content[0].text.includes('项目基线指令'));
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('16. InstructionCoordinator: replace delta 保留官方「旧指令失效」语义', async () => {
  const tempHome = createTempDir('home-delta-replace');
  const tempProject = createTempDir('proj-delta-replace');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局根\n', 'utf-8');
    fs.writeFileSync(path.join(tempProject, 'CLAUDE.md'), '# 变更后的新内容 v2\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome
    );

    const res = await coordinator.handlePreStep(
      { agent: { session: { id: 'delta-replace' } }, messages: [], step: 1 },
      async () => ({
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: '官方 delta 原文' }],
            source: {
              kind: 'agent-instructions',
              changes: [{ action: 'replace', scope: '.', path: 'CLAUDE.md', digest: 'd2' }]
            }
          }
        ]
      }),
      { get: () => tempProject }
    );

    const msg = res.messages.find((m) => m?.source?.kind === 'agent-instructions');
    assert.ok(
      msg.content[0].text.includes(
        'This file changed after it was loaded. Use the following content instead of the previously loaded instructions from this file.'
      ),
      'replace delta 必须说明旧内容不再有效'
    );
    assert.ok(msg.content[0].text.includes('变更后的新内容 v2'), '同时给出新内容');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('17. InstructionCoordinator: remove delta 不回退全量，并说明旧指令作废', async () => {
  const tempHome = createTempDir('home-delta-remove');
  const tempProject = createTempDir('proj-delta-remove');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局根\n', 'utf-8');
    // 仍在的其它指令：旧实现把含 remove 的 delta 整条回退全量时会带上它。
    fs.writeFileSync(path.join(tempProject, 'CLAUDE.md'), '# 其它仍在的指令\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome
    );

    const res = await coordinator.handlePreStep(
      { agent: { session: { id: 'delta-remove' } }, messages: [], step: 1 },
      async () => ({
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: '官方 delta 原文' }],
            source: {
              kind: 'agent-instructions',
              changes: [{ action: 'remove', scope: '.', path: 'AGENTS.md', digest: 'd3' }]
            }
          }
        ]
      }),
      { get: () => tempProject }
    );

    const msg = res.messages.find((m) => m?.source?.kind === 'agent-instructions');
    assert.ok(msg.content[0].text.includes('Instructions removed: AGENTS.md'), '必须点名被删文件');
    assert.ok(
      msg.content[0].text.includes('The previously loaded instructions from this file no longer apply.'),
      '必须说明旧指令作废'
    );
    assert.ok(
      !msg.content[0].text.includes('其它仍在的指令'),
      '含 remove 时不得整条回退全量'
    );
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('18. InstructionCoordinator: resolveWorkspaceDir 挂起期间卸载后不得回填共享缓存', async () => {
  const tempHome = createTempDir('home-inflight');
  const tempProject = createTempDir('proj-inflight');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局在途指令\n', 'utf-8');
    fs.writeFileSync(path.join(tempProject, 'CLAUDE.md'), '# 项目在途指令\n', 'utf-8');
    clearInstructionFileCache();

    let active = true;
    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome,
      () => active
    );

    // workingDirectory.ensure 挂起：pre-step 停在 await 上，尚未读取任何文件。
    let releaseEnsure;
    const gate = new Promise((resolve) => {
      releaseEnsure = resolve;
    });
    const pending = coordinator.handlePreStep(
      { agent: { session: { id: 'inflight' } }, messages: [], step: 1 },
      async () => ({
        kind: 'enter',
        messages: [
          { role: 'user', content: 'hi' },
          {
            role: 'user',
            content: [{ type: 'text', text: '官方基线原文' }],
            source: { kind: 'agent-instructions', baseline: true, changes: [] }
          }
        ]
      }),
      { ensure: () => gate }
    );
    // 让在途步骤真正走到 await ensure 的挂起点。
    await new Promise((resolve) => setImmediate(resolve));

    // 模拟卸载 disposer：置非活性并清空模块级缓存。
    active = false;
    clearInstructionFileCache();
    assert.equal(instructionFileCacheEntries(), 0, '卸载时缓存必须被清空');

    releaseEnsure(tempProject);
    await pending;
    assert.equal(
      instructionFileCacheEntries(),
      0,
      'await 期间卸载后，恢复的 pre-step 不得把指令文件重新读进共享缓存'
    );
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('19. InstructionCoordinator: set delta 用官方 Additional instructions 与适用范围句', async () => {
  // 官方 changedSectionText（agent-instructions/src/render.ts:323-336）对 set 走
  // additionalSectionText（:291-305）：Additional instructions 开头、适用范围句、
  // 优先级提示。旧实现一律输出 Instructions from:，丢掉了作用域语义。
  const tempHome = createTempDir('home-delta-set');
  const tempProject = createTempDir('proj-delta-set');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局新增指令\n', 'utf-8');
    fs.writeFileSync(path.join(tempProject, 'CLAUDE.md'), '# 项目根新增指令\n', 'utf-8');
    const nestedDir = path.join(tempProject, 'packages', 'core');
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(nestedDir, 'AGENTS.md'), '# 子目录新增指令\n', 'utf-8');

    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPolicy: { mode: 'unlimited' } },
      tempHome
    );

    const run = async (changes) => {
      const res = await coordinator.handlePreStep(
        { agent: { session: { id: 'delta-set' } }, messages: [], step: 1 },
        async () => ({
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: '官方原文' }],
              source: { kind: 'agent-instructions', changes }
            }
          ]
        }),
        { get: () => nestedDir }
      );
      return res.messages.find((m) => m?.source?.kind === 'agent-instructions').content[0].text;
    };

    // 项目根文件：scope 为项目根，官方写作 `.`
    const rootText = await run([{ action: 'set', scope: '.', path: 'CLAUDE.md', digest: 'd1' }]);
    assert.ok(
      rootText.includes('Additional instructions from: CLAUDE.md'),
      'set 必须以官方的 Additional instructions 开头'
    );
    assert.ok(
      rootText.includes('These instructions apply to work under `.`.'),
      '项目根文件必须带项目根适用范围句'
    );
    assert.ok(
      rootText.includes('Use them as guidance when relevant; more specific instructions take precedence.'),
      '必须带官方优先级提示'
    );
    assert.ok(
      rootText.includes('They do not override system, developer, or direct user instructions.'),
      '必须带官方不可覆盖提示'
    );
    assert.ok(
      !rootText.includes('\nInstructions from: CLAUDE.md'),
      'set 不得退回旧的 Instructions from 文案'
    );

    // 子目录文件：scope 是相对目录
    const subText = await run([{ action: 'set', scope: 'packages/core', path: 'packages/core/AGENTS.md', digest: 'd2' }]);
    assert.ok(subText.includes('Additional instructions from: packages/core/AGENTS.md'));
    assert.ok(
      subText.includes('These instructions apply to work under `packages/core`.'),
      '子目录文件必须点名相对目录'
    );

    // 全局文件：官方的 user-global 句
    const globalText = await run([{ action: 'set', scope: 'user-global', path: '$DSH_HOME/AGENTS.md', digest: 'd3' }]);
    assert.ok(
      globalText.includes('These user-global instructions apply to all work.'),
      '全局文件必须用 user-global 适用范围句'
    );

    // 对照：replace 分支保持官方 replace 文案，不得混入 set 的句子
    const replaceText = await run([{ action: 'replace', scope: '.', path: 'CLAUDE.md', digest: 'd4' }]);
    assert.ok(replaceText.includes('Updated instructions from: CLAUDE.md'));
    assert.ok(!replaceText.includes('Additional instructions from:'), 'replace 不走 set 文案');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('A-F01 全局 CLAUDE 热更新、volatile 禁用/收紧与官方 delta 提升替换基线', async () => {
  const tempHome = createTempDir('home-plugin-state');
  const tempProject = createTempDir('proj-plugin-state');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'CLAUDE.md'), '# 全局 CLAUDE v1\n', 'utf-8');
    fs.writeFileSync(
      path.join(tempProject, 'AGENTS.md'),
      '# 项目 AGENTS 规则 v1\n' + '规'.repeat(300) + '\n',
      'utf-8'
    );
    const coordinator = new InstructionCoordinator(
      {
        ...DEFAULT_CONFIG,
        globalPreference: 'claude',
        globalPolicy: { mode: 'unlimited' },
        projectAgentsPolicy: { mode: 'unlimited', maxBytes: 65536 }
      },
      tempHome
    );
    const agent = { session: { id: 'plugin-state-session' } };
    const workingDirectory = { get: () => tempProject };
    const run = async (messages) => {
      const res = await coordinator.handlePreStep(
        { agent, messages: [], step: 1 },
        async () => ({ kind: 'enter', messages }),
        workingDirectory
      );
      return res.messages;
    };
    const userOnly = [{ role: 'user', content: '继续' }];
    const officialBaseline = {
      role: 'user',
      content: [{ type: 'text', text: '官方基线原文' }],
      source: {
        kind: 'agent-instructions',
        baseline: true,
        baselineIdentity: 'b1',
        changes: [{ action: 'set', scope: '.', path: 'AGENTS.md', digest: 'd1' }]
      }
    };

    // 首步官方基线：替换为同时含全局 CLAUDE v1 与项目 AGENTS v1 的基线。
    const first = await run([...userOnly, officialBaseline]);
    const firstMsg = first.find((m) => m?.source?.kind === 'agent-instructions');
    assert.ok(firstMsg.content[0].text.includes('全局 CLAUDE v1'));
    assert.ok(firstMsg.content[0].text.includes('项目 AGENTS 规则 v1'));

    // 插件级无变化：官方 delta 仍按 changes 收窄，不得误提升为全量。
    const deltaSource = {
      kind: 'agent-instructions',
      changes: [{ action: 'replace', scope: '.', path: 'AGENTS.md', digest: 'd2' }]
    };
    const narrow = await run([
      ...userOnly,
      { role: 'user', content: [{ type: 'text', text: '官方 delta 原文' }], source: deltaSource }
    ]);
    const narrowMsg = narrow.find((m) => m?.source?.kind === 'agent-instructions');
    assert.ok(narrowMsg.content[0].text.includes('项目 AGENTS 规则 v1'));
    assert.ok(!narrowMsg.content[0].text.includes('全局 CLAUDE v1'), '插件级未变化时 delta 必须保持收窄');
    assert.deepEqual(narrowMsg.source, deltaSource);

    // 只改全局 CLAUDE.md v2：官方不产消息，插件下一步追加新的替换基线。
    fs.writeFileSync(path.join(tempHome, 'CLAUDE.md'), '# 全局 CLAUDE v2\n', 'utf-8');
    const refreshed = await run(userOnly);
    const ownV2 = refreshed.find((m) => m?.source?.kind === 'ctxlift-instructions');
    assert.ok(ownV2, '改全局 CLAUDE 后必须追加插件自有替换基线');
    assert.ok(ownV2.content[0].text.includes('全局 CLAUDE v2'));
    assert.ok(!ownV2.content[0].text.includes('全局 CLAUDE v1'));
    assert.ok(
      ownV2.content[0].text.includes(
        'This complete workspace instruction baseline replaces all earlier workspace instruction baselines.'
      )
    );
    assert.equal((await run(userOnly)).length, 1, '签名未再变化时不得重复追加');

    // 同时改全局 CLAUDE v3 且官方只给 AGENTS.md delta：必须提升为完整替换基线，source 原样保留。
    fs.writeFileSync(path.join(tempHome, 'CLAUDE.md'), '# 全局 CLAUDE v3\n', 'utf-8');
    const promoted = await run([
      ...userOnly,
      { role: 'user', content: [{ type: 'text', text: '官方 delta 原文' }], source: deltaSource }
    ]);
    const promotedMsg = promoted.find((m) => m?.source?.kind === 'agent-instructions');
    assert.ok(promotedMsg.content[0].text.includes('全局 CLAUDE v3'), '官方 delta 步骤必须带上变更后的全局 CLAUDE');
    assert.ok(promotedMsg.content[0].text.includes('项目 AGENTS 规则 v1'));
    assert.ok(
      promotedMsg.content[0].text.includes(
        'This complete workspace instruction baseline replaces all earlier workspace instruction baselines.'
      ),
      '插件级签名变化时须把官方增量提升为替换基线'
    );
    assert.deepEqual(promotedMsg.source, deltaSource, '提升文本不得改动官方 source 账本');

    // volatile 收紧项目 AGENTS 预算：无文件改动下一步也按新策略刷新（截断并带提示）。
    coordinator.updateConfig({
      ...DEFAULT_CONFIG,
      globalPreference: 'claude',
      globalPolicy: { mode: 'unlimited' },
      projectAgentsPolicy: { mode: 'truncate', maxBytes: 128 }
    });
    const tightened = await run(userOnly);
    const tightMsg = tightened.find((m) => m?.source?.kind === 'ctxlift-instructions');
    assert.ok(tightMsg, '配置热更新后下一步必须追加新策略替换基线');
    assert.ok(tightMsg.content[0].text.includes('全局 CLAUDE v3'));
    assert.ok(tightMsg.content[0].text.includes('Workspace instruction truncated'));
    assert.ok(
      tightMsg.content[0].text.includes(
        'This complete workspace instruction baseline replaces all earlier workspace instruction baselines.'
      )
    );

    // volatile 全禁用：无文件改动下一步收到替换引导 + 无活跃最小提示，不再出现旧规则。
    coordinator.updateConfig({
      ...DEFAULT_CONFIG,
      globalPreference: 'claude',
      globalPolicy: { mode: 'disabled' },
      projectClaudePolicy: { mode: 'disabled' },
      projectAgentsPolicy: { mode: 'disabled' },
      subdirectoriesPolicy: { mode: 'disabled' }
    });
    const disabled = await run(userOnly);
    const disabledMsg = disabled.find((m) => m?.source?.kind === 'ctxlift-instructions');
    assert.ok(disabledMsg, '全禁用后下一步必须收到作废替换基线');
    assert.ok(disabledMsg.content[0].text.includes('No workspace instructions are active.'));
    assert.ok(
      disabledMsg.content[0].text.includes(
        'This complete workspace instruction baseline replaces all earlier workspace instruction baselines.'
      )
    );
    assert.ok(!disabledMsg.content[0].text.includes('全局 CLAUDE v3'));
    assert.ok(!disabledMsg.content[0].text.includes('项目 AGENTS 规则 v1'));
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('A-F01 空渲染且首次无官方指令消息时不追加噪音', async () => {
  const tempHome = createTempDir('home-empty-instr');
  const tempProject = createTempDir('proj-empty-instr');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPreference: 'claude', globalPolicy: { mode: 'unlimited' } },
      tempHome
    );
    const res = await coordinator.handlePreStep(
      { agent: { session: { id: 'empty-session' } }, messages: [], step: 1 },
      async () => ({ messages: [{ role: 'user', content: '你好' }] }),
      { get: () => tempProject }
    );
    assert.equal(res.messages.length, 1, '没有可注入指令时首次不得追加空基线');
    assert.equal(res.messages[0].content, '你好');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('A-F02 delta 三分法：清空/禁用输出轻量作废，remove 混合不吞活跃或未解析项', async () => {
  const tempHome = createTempDir('home-delta-three-way');
  const tempProject = createTempDir('proj-delta-three-way');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局活跃规则\nGLOBAL_ACTIVE\n', 'utf-8');
    fs.writeFileSync(path.join(tempProject, 'AGENTS.md'), '# 项目 AGENTS 规则\nAGENTS_ACTIVE\n', 'utf-8');
    fs.writeFileSync(path.join(tempProject, 'CLAUDE.md'), '# 项目 CLAUDE 规则\nCLAUDE_HIDDEN\n', 'utf-8');
    const baseConfig = {
      ...DEFAULT_CONFIG,
      globalPreference: 'agents',
      globalPolicy: { mode: 'unlimited' },
      projectClaudePolicy: { mode: 'unlimited' },
      projectAgentsPolicy: { mode: 'unlimited' }
    };
    const coordinator = new InstructionCoordinator(baseConfig, tempHome);
    const workingDirectory = { get: () => tempProject };
    const run = async (changes, sessionId = 'three-way') => {
      const res = await coordinator.handlePreStep(
        { agent: { session: { id: sessionId } }, messages: [], step: 1 },
        async () => ({
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: '官方 delta 原文' }],
              source: { kind: 'agent-instructions', changes }
            }
          ]
        }),
        workingDirectory
      );
      return res.messages.find((m) => m?.source?.kind === 'agent-instructions').content[0].text;
    };

    // 1. 清空 CLAUDE.md：官方发 replace，文件已空不再是活跃项但必须明确作废旧指令，
    //    只给轻量说明，不得回退成含其它活跃文件全文的完整基线。
    fs.writeFileSync(path.join(tempProject, 'CLAUDE.md'), '', 'utf-8');
    const cleared = await run([{ action: 'replace', scope: '.', path: 'CLAUDE.md', digest: 'd1' }]);
    assert.ok(cleared.includes('Updated instructions from: CLAUDE.md'));
    assert.ok(
      cleared.includes(
        'This file changed after it was loaded. Use the following content instead of the previously loaded instructions from this file.'
      ),
      '清空文件必须带旧指令失效说明'
    );
    assert.ok(!cleared.includes('GLOBAL_ACTIVE'), '不得借机回退全量重复其它活跃指令');
    assert.ok(!cleared.includes('AGENTS_ACTIVE'), '不得回退全量重复其它活跃文件');

    // set 动作命中已知非活跃同样输出轻量作废说明（不带正文、不重复全量）。
    const setInactive = await run([{ action: 'set', scope: '.', path: 'CLAUDE.md', digest: 'd1s' }]);
    assert.ok(setInactive.includes('Updated instructions from: CLAUDE.md'));
    assert.ok(setInactive.includes('no longer apply') || setInactive.includes('changed after it was loaded'));

    // 2. 禁用 CLAUDE.md：连续两次 replace 都只输出轻量作废句，不重复全量其它活跃文件。
    fs.writeFileSync(path.join(tempProject, 'CLAUDE.md'), '# 项目 CLAUDE 规则\nCLAUDE_HIDDEN\n', 'utf-8');
    const disabledCoordinator = new InstructionCoordinator(
      { ...baseConfig, projectClaudePolicy: { mode: 'disabled' } },
      tempHome
    );
    const runDisabled = async (changes, sessionId = 'three-way-disabled') => {
      const res = await disabledCoordinator.handlePreStep(
        { agent: { session: { id: sessionId } }, messages: [], step: 1 },
        async () => ({
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: '官方 delta 原文' }],
              source: { kind: 'agent-instructions', changes }
            }
          ]
        }),
        workingDirectory
      );
      return res.messages.find((m) => m?.source?.kind === 'agent-instructions').content[0].text;
    };
    const replaceClaude = [{ action: 'replace', scope: '.', path: 'CLAUDE.md', digest: 'd2' }];
    const firstDisabled = await runDisabled(replaceClaude);
    const secondDisabled = await runDisabled(replaceClaude);
    for (const text of [firstDisabled, secondDisabled]) {
      assert.ok(text.includes('Updated instructions from: CLAUDE.md'));
      assert.ok(text.includes('This file changed after it was loaded.'));
      assert.ok(!text.includes('GLOBAL_ACTIVE'));
      assert.ok(!text.includes('AGENTS_ACTIVE'), '禁用文件每次编辑只给轻量作废说明，不重复全量');
    }
    assert.equal(firstDisabled, secondDisabled);

    // 3. 混合 remove + replace 空：两者说明都要在（remove 不得把空 replace 项吞掉）。
    fs.writeFileSync(path.join(tempProject, 'CLAUDE.md'), '', 'utf-8');
    const mixed = await run([
      { action: 'remove', scope: '.', path: 'AGENTS.md', digest: 'd3' },
      { action: 'replace', scope: '.', path: 'CLAUDE.md', digest: 'd4' }
    ]);
    assert.ok(mixed.includes('Instructions removed: AGENTS.md'), '必须说明被删文件作废');
    assert.ok(mixed.includes('Updated instructions from: CLAUDE.md'), '同批空 replace 也必须保留更新说明');
    assert.ok(mixed.includes('This file changed after it was loaded.'));
    assert.ok(!mixed.includes('GLOBAL_ACTIVE'));

    // 4. 混合 remove + 未解析路径：整条回退全量，不能只输出 remove 而把未知活跃内容静默吞掉。
    const unresolved = await run([
      { action: 'remove', scope: '.', path: 'AGENTS.md', digest: 'd5' },
      { action: 'replace', scope: '.', path: 'UNKNOWN.md', digest: 'd6' }
    ]);
    assert.ok(unresolved.includes('GLOBAL_ACTIVE'), '存在未解析项时必须回退全量保留活跃指令');
    assert.ok(unresolved.includes('项目 AGENTS 规则'), '回退全量必须包含仍在活跃的项目 AGENTS');
    assert.ok(unresolved.includes('AGENTS_ACTIVE'), '回退全量必须包含仍在活跃的项目 AGENTS 正文');
    assert.ok(
      unresolved.includes(
        'This complete workspace instruction baseline replaces all earlier workspace instruction baselines.'
      ),
      '未解析回退必须是带替换引导语的基线：模型据此丢弃历史旧基线，而不是继续沿用'
    );
    assert.ok(!unresolved.includes('Instructions removed:'), '不能只输出 remove 而吞掉未解析项');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('A-F05 渲染缓存签名纳入 category/displayPath：裸改根标记后无需 tools/result 也重渲染', async (t) => {
  const outer = createTempDir('cache-signature');
  const home = path.join(outer, 'home');
  fs.mkdirSync(home, { recursive: true });
  t.after(() => {
    clearInstructionFileCache();
    cleanTempDir(outer);
  });
  clearInstructionFileCache();

  // 1. category 变化：pkg 起初属于 repo 的子目录，禁用子目录策略时渲染为空；
  //    裸创建 pkg/.git 后项目根变为 pkg，同一文件同内容变为 project-agents。
  const repo = path.join(outer, 'repo');
  const pkg = path.join(repo, 'pkg');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'AGENTS.md'), 'PKG_RULE_SIGNATURE\n', 'utf-8');
  const coordinator1 = new InstructionCoordinator(
    {
      ...DEFAULT_CONFIG,
      globalPreference: 'agents',
      globalPolicy: { mode: 'unlimited' },
      subdirectoriesPolicy: { mode: 'disabled' },
      projectAgentsPolicy: { mode: 'unlimited' }
    },
    home
  );
  const first = coordinator1.getRenderedInstructions(pkg);
  assert.equal(first.files.length, 0, '前置：pkg 是子目录且 subdirectoriesPolicy disabled');
  fs.mkdirSync(path.join(pkg, '.git'), { recursive: true });
  const second = coordinator1.getRenderedInstructions(pkg);
  assert.equal(second.files.length, 1, '根标记变化导致 category 变化后不得复用旧空缓存');
  assert.equal(second.files[0].category, 'project-agents');
  assert.equal(second.files[0].displayPath, 'AGENTS.md');
  assert.ok(second.fullPromptText.includes('PKG_RULE_SIGNATURE'));

  // 2. displayPath 变化：repo2/pkg2/sub 起初相对 repo2 显示 pkg2/sub/AGENTS.md；
  //    裸创建 pkg2/.git 后项目根变为 pkg2，同一文件显示 sub/AGENTS.md。
  const repo2 = path.join(outer, 'repo2');
  const pkg2 = path.join(repo2, 'pkg2');
  const sub = path.join(pkg2, 'sub');
  fs.mkdirSync(path.join(repo2, '.git'), { recursive: true });
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'AGENTS.md'), 'SUB_SIGNATURE_RULE\n', 'utf-8');
  const coordinator2 = new InstructionCoordinator(
    {
      ...DEFAULT_CONFIG,
      globalPreference: 'agents',
      globalPolicy: { mode: 'unlimited' },
      subdirectoriesPolicy: { mode: 'unlimited' }
    },
    home
  );
  const before = coordinator2.getRenderedInstructions(sub);
  assert.equal(before.files[0].displayPath, 'pkg2/sub/AGENTS.md');
  fs.mkdirSync(path.join(pkg2, '.git'), { recursive: true });
  const after = coordinator2.getRenderedInstructions(sub);
  assert.equal(after.files.length, 1);
  assert.equal(
    after.files[0].displayPath,
    'sub/AGENTS.md',
    'displayPath 变化也必须改变渲染缓存签名，不得沿用旧标题'
  );
  assert.equal(after.files[0].category, 'subdirectory');
});

test('A-F07 工作目录解析失败/普通文件路径不回退启动目录，AbortError 照常上抛', async () => {
  const outer = createTempDir('wd-guard');
  const tempHome = path.join(outer, 'home');
  const hostStart = path.join(outer, 'host-start');
  const projectB = path.join(outer, 'project-b');
  const dirX = path.join(outer, 'dir-x');
  fs.mkdirSync(tempHome, { recursive: true });
  fs.mkdirSync(path.join(hostStart, '.git'), { recursive: true });
  fs.mkdirSync(path.join(projectB, '.git'), { recursive: true });
  fs.mkdirSync(path.join(dirX, '.git'), { recursive: true });
  fs.writeFileSync(path.join(hostStart, 'AGENTS.md'), '# 宿主启动目录规则 HOST_SECRET\n', 'utf-8');
  fs.writeFileSync(path.join(dirX, 'AGENTS.md'), '# 父目录规则 PARENT_RULE\n', 'utf-8');
  const plainFile = path.join(dirX, 'not-a-dir.txt');
  fs.writeFileSync(plainFile, '普通文件\n', 'utf-8');
  const coordinator = new InstructionCoordinator(
    { ...DEFAULT_CONFIG, globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } },
    tempHome
  );
  const officialText = '<system-reminder>\n官方原文\n</system-reminder>';
  const officialMessage = {
    role: 'user',
    content: [{ type: 'text', text: officialText }],
    source: {
      kind: 'agent-instructions',
      baseline: true,
      baselineIdentity: 'wd-official',
      changes: [{ action: 'set', path: 'AGENTS.md', digest: 'd1' }]
    }
  };
  const nextWithOfficial = async () => ({
    kind: 'enter',
    messages: [{ role: 'user', content: 'hi' }, officialMessage]
  });

  const originalCwd = process.cwd();
  process.chdir(hostStart);
  try {
    // 1. 有 agent/session、服务存在但 get 路径缺失且 ensure 非 Abort 失败：
    //    不得回退到进程启动目录 hostStart，官方消息必须原样透传（不读缓存、不替换）。
    const failed = await coordinator.handlePreStep(
      { agent: { session: { id: 'a07-fail' } }, messages: [], step: 1 },
      nextWithOfficial,
      {
        get: () => path.join(projectB, 'missing'),
        ensure: async () => {
          throw new Error('WORKING_DIRECTORY_UNAVAILABLE');
        }
      }
    );
    assert.equal(failed.messages.length, 2, '失败时原样透传官方决策，不追加自有基线');
    const failedMsg = failed.messages.find((m) => m?.source?.kind === 'agent-instructions');
    assert.equal(failedMsg.content[0].text, officialText, '官方消息必须原文透传');
    assert.ok(!textOfDecision(failed).includes('HOST_SECRET'), '不得注入启动目录的规则');

    // 2. get 返回普通文件路径：必须校验为目录并走 ensure，不得把文件路径当工作目录。
    let ensureCalls = 0;
    const plainFileResult = await coordinator.handlePreStep(
      { agent: { session: { id: 'a07-plain-file' } }, messages: [], step: 1 },
      nextWithOfficial,
      {
        get: () => plainFile,
        ensure: async () => {
          ensureCalls += 1;
          return projectB;
        }
      }
    );
    assert.ok(ensureCalls >= 1, 'get 返回普通文件时必须调用 ensure 恢复真实目录');
    assert.ok(!textOfDecision(plainFileResult).includes('PARENT_RULE'), '不得把普通文件所在父目录规则注入');

    // 3. 无官方消息 + ensure 非 Abort 失败：只保留用户消息，不得追加启动目录基线。
    const noOfficial = await coordinator.handlePreStep(
      { agent: { session: { id: 'a07-no-official' } }, messages: [], step: 1 },
      async () => ({ kind: 'enter', messages: [{ role: 'user', content: 'hi' }] }),
      {
        get: () => path.join(projectB, 'missing'),
        ensure: async () => {
          throw new Error('WORKING_DIRECTORY_UNAVAILABLE');
        }
      }
    );
    assert.equal(noOfficial.messages.length, 1);
    assert.equal(noOfficial.messages[0].content, 'hi');
    assert.ok(!textOfDecision(noOfficial).includes('HOST_SECRET'));

    // 4. 服务存在、agent 存在但 session 未定义、ensure 失败：同样不得回退启动目录。
    const noSession = await coordinator.handlePreStep(
      { agent: { id: 'agent-without-session' }, messages: [], step: 1 },
      nextWithOfficial,
      {
        get: () => undefined,
        ensure: async () => {
          throw new Error('WORKING_DIRECTORY_UNAVAILABLE');
        }
      }
    );
    assert.equal(noSession.messages.length, 2);
    assert.equal(noSession.messages[1].content[0].text, officialText);
    assert.ok(!textOfDecision(noSession).includes('HOST_SECRET'));

    // 5. AbortError 必须继续向上传播，不能被吞成回退。
    await assert.rejects(
      coordinator.handlePreStep(
        { agent: { session: { id: 'a07-abort' } }, messages: [], step: 1 },
        nextWithOfficial,
        {
          get: () => path.join(projectB, 'missing'),
          ensure: async () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            throw err;
          }
        }
      ),
      (err) => err?.name === 'AbortError'
    );
  } finally {
    process.chdir(originalCwd);
    cleanTempDir(outer);
  }
});

test('A-F06 sessionPluginState 有界：300 个不同会话后不超过上限', async () => {
  const tempHome = createTempDir('home-session-state-bound');
  const tempProject = createTempDir('proj-session-state-bound');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局规则\n', 'utf-8');
    const coordinator = new InstructionCoordinator(
      { ...DEFAULT_CONFIG, globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } },
      tempHome
    );
    for (let i = 0; i < 300; i += 1) {
      await coordinator.handlePreStep(
        { agent: { session: { id: `bounded-session-${i}` } }, messages: [], step: 1 },
        async () => ({ kind: 'enter', messages: [] }),
        { get: () => tempProject }
      );
    }
    assert.ok(
      coordinator.sessionPluginStateEntries() <= 256,
      `会话状态必须被上限约束，实际 ${coordinator.sessionPluginStateEntries()}`
    );
  } finally {
    clearInstructionFileCache();
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

function textOfDecision(decision) {
  return decision.messages
    .map((m) =>
      m?.content?.[0]?.type === 'text' && typeof m.content[0].text === 'string'
        ? m.content[0].text
        : typeof m?.content === 'string'
          ? m.content
          : ''
    )
    .join('\n');
}

test('A-F08 保留作用域目录前缀与 scope 对齐官方平台口径（基线/set/replace）', async () => {
  const tempHome = createTempDir('home-reserved-scope');
  const tempProject = createTempDir('proj-reserved-scope');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    const userDir = path.join(tempProject, 'user-global');
    const agentsDir = path.join(tempProject, 'agents-global');
    fs.mkdirSync(userDir, { recursive: true });
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(path.join(userDir, 'AGENTS.md'), '# 保留作用域用户规则 USER_SCOPE_RULE\n', 'utf-8');
    fs.writeFileSync(path.join(agentsDir, 'AGENTS.md'), '# 保留作用域代理规则 AGENTS_SCOPE_RULE\n', 'utf-8');

    const sep = path.sep;
    const userDisplay = `.${sep}user-global${sep}AGENTS.md`;
    const agentsDisplay = `.${sep}agents-global${sep}AGENTS.md`;
    const userScope = `.${sep}user-global`;
    const agentsScope = `.${sep}agents-global`;

    const coordinator = new InstructionCoordinator(
      {
        ...DEFAULT_CONFIG,
        globalPreference: 'agents',
        globalPolicy: { mode: 'unlimited' },
        subdirectoriesPolicy: { mode: 'unlimited' }
      },
      tempHome
    );
    const run = async (source, messageText) => {
      const res = await coordinator.handlePreStep(
        { agent: { session: { id: 'reserved-scope' } }, messages: [], step: 1 },
        async () => ({
          messages: [{ role: 'user', content: [{ type: 'text', text: messageText }], source }]
        }),
        { get: () => tempProject }
      );
      return res.messages.find((m) => m?.source?.kind === 'agent-instructions').content[0].text;
    };

    // 1. 基线：两份保留作用域目录的 heading 都必须带平台防歧义前缀。
    //    基线消息的 changes 账本点名这两个子目录路径，发现逻辑才会把根级 cwd
    //    之下的它们纳入扫描（与官方 descendantDirsBetween 语义一致）。
    const baseline = await run(
      {
        kind: 'agent-instructions',
        baseline: true,
        baselineIdentity: 'scope-b1',
        changes: [
          { action: 'set', scope: userScope, path: userDisplay, digest: 'd1' },
          { action: 'set', scope: agentsScope, path: agentsDisplay, digest: 'd1b' }
        ]
      },
      '官方基线原文'
    );
    assert.ok(baseline.includes(`Instructions from: ${userDisplay}`), `基线 user-global heading 必须带前缀 ${userDisplay}`);
    assert.ok(baseline.includes(`Instructions from: ${agentsDisplay}`), `基线 agents-global heading 必须带前缀 ${agentsDisplay}`);
    assert.ok(!baseline.includes('Instructions from: user-global'), '不得输出无前缀 user-global（可能被误读为全局作用域）');
    assert.ok(!baseline.includes('Instructions from: agents-global'), '不得输出无前缀 agents-global');

    // 2. set 增量：Additional instructions heading 与 scope 适用范围句都用平台前缀。
    const setText = await run(
      {
        kind: 'agent-instructions',
        changes: [{ action: 'set', scope: userScope, path: userDisplay, digest: 'd2' }]
      },
      '官方 delta 原文'
    );
    assert.ok(setText.includes(`Additional instructions from: ${userDisplay}`));
    assert.ok(
      setText.includes(`These instructions apply to work under \`${userScope}\`.`),
      `set 的 scope 必须保留前缀，实际期望 ${userScope}`
    );
    assert.ok(!setText.includes('AGENTS_SCOPE_RULE'), 'delta 只应包含本次变更文件');

    // 3. replace 增量：Updated instructions heading 必须带平台前缀。
    const replaceText = await run(
      {
        kind: 'agent-instructions',
        changes: [{ action: 'replace', scope: agentsScope, path: agentsDisplay, digest: 'd3' }]
      },
      '官方 delta 原文'
    );
    assert.ok(replaceText.includes(`Updated instructions from: ${agentsDisplay}`));
    assert.ok(!replaceText.includes('Instructions from: agents-global'), 'replace 不得丢掉消歧前缀');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});
