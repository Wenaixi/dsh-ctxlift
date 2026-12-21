/**
 * A-F10 真实宿主状态机组合验证（官方 dsh-agent-instructions + 本插件）。
 *
 * 真实官方包从 DSH_APP_BOOT 或本机 DSH 安装伴随目录动态解析，版本不硬编码；
 * 环境没有宿主包时默认受控跳过，CI 设 CTXLIFT_REQUIRE_HOST_BOOT=1 时直接失败。
 * 另附不依赖宿主包的忠实假状态机用例，保证 CI 始终运行核心投递/刷新路径。
 * 所有临时目录与 DSH_HOME 都是隔离的，不启动 DSH 进程、不触碰真实 ~/.dsh。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Context } from '@deepseek-ai/cordis';

import { InstructionCoordinator } from '../lib/engine/coordinator.js';
import {
  clearInstructionFileCache,
  engineInjectedGlobalFilenames
} from '../lib/engine/files.js';
import { DEFAULT_CONFIG } from '../lib/config.js';
import { InstructionsGuardService } from '../lib/remote.js';

const PLUGIN_CONFIG_KEYS = [
  'globalPreference',
  'globalPolicy',
  'projectClaudePolicy',
  'projectAgentsPolicy',
  'subdirectoriesPolicy'
];

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ctxlift-hsm-${prefix}-`));
}

function put(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf-8');
}

function bumpWrite(file, content) {
  put(file, content);
  const future = new Date(Date.now() + 5000 + Math.floor(Math.random() * 3000));
  fs.utimesSync(file, future, future);
}

function rm(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // 清理失败不影响结论
  }
}

function makeFixture(prefix, setup) {
  const outer = mkTmp(prefix);
  const dshHome = path.join(outer, '.dsh');
  const agentsHome = path.join(outer, '.agents');
  const project = path.join(outer, 'project');
  fs.mkdirSync(dshHome, { recursive: true });
  fs.mkdirSync(agentsHome, { recursive: true });
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  setup?.({ outer, dshHome, agentsHome, project });
  return { outer, dshHome, agentsHome, project };
}

/**
 * 按 DSH_APP_BOOT 或本机 DSH 安装位置动态解析官方状态机包与 cosmokit；不硬编码个人路径。
 * 版本只用于测试输出，绝不作为可用性判据：宿主升版后这里必须继续跑，而不是静默跳过。
 */
function findOfficialRuntime() {
  const bootCandidates = [];
  if (process.env.DSH_APP_BOOT) bootCandidates.push(process.env.DSH_APP_BOOT);
  const dshRoots = [];
  if (process.platform === 'win32' && process.env.APPDATA) {
    dshRoots.push(path.join(process.env.APPDATA, 'npm', 'node_modules', '@deepseek-ai', 'dsh'));
  }
  dshRoots.push('/usr/lib/node_modules/@deepseek-ai/dsh', '/usr/local/lib/node_modules/@deepseek-ai/dsh');
  for (const root of dshRoots) {
    bootCandidates.push(
      path.join(root, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')
    );
  }
  for (const bootPath of bootCandidates) {
    if (!fs.existsSync(bootPath)) continue;
    const nm = path.resolve(path.dirname(bootPath), '..', '..', '..');
    const officialPkg = path.join(nm, '@deepseek-ai', 'dsh-agent-instructions');
    const cosmokitPkg = path.join(nm, '@deepseek-ai', 'cosmokit');
    const officialIndex = path.join(officialPkg, 'lib', 'index.js');
    const cosmokitIndex = path.join(cosmokitPkg, 'lib', 'index.js');
    if (!fs.existsSync(officialIndex) || !fs.existsSync(cosmokitIndex)) continue;
    let officialVersion = 'unknown';
    try {
      officialVersion = JSON.parse(
        fs.readFileSync(path.join(officialPkg, 'package.json'), 'utf-8')
      ).version;
    } catch {
      // 版本只用于输出；package.json 读不到也不影响用例执行
    }
    return { officialIndex, cosmokitIndex, officialVersion };
  }
  return undefined;
}

/**
 * 真实官方用例的统一入口：有运行时正常跑；没有时按环境决定失败还是受控跳过。
 * CI 设 CTXLIFT_REQUIRE_HOST_BOOT=1，缺宿主必须 assert.fail（不能 t.skip），
 * 否则宿主安装步骤坏掉时整组用例会以「跳过」冒充绿色。
 */
function requireOfficialRuntime(t) {
  const runtime = findOfficialRuntime();
  if (runtime) {
    t.diagnostic(`真实官方状态机包版本: ${runtime.officialVersion}`);
    return runtime;
  }
  if (process.env.CTXLIFT_REQUIRE_HOST_BOOT === '1') {
    assert.fail(
      'CTXLIFT_REQUIRE_HOST_BOOT=1 但找不到官方 @deepseek-ai/dsh-agent-instructions 与 cosmokit，真实状态机用例不得跳过'
    );
  }
  t.skip('本机没有官方 @deepseek-ai/dsh-agent-instructions 与 cosmokit，真实状态机用例跳过');
  return undefined;
}

/** 最小真实本机 fs provider：实现官方 InstructionFileSystem 的 resolve/stat/streamText。 */
function createNodeFsProvider() {
  const notFound = (p) => {
    const err = new Error(`FS_NOT_FOUND: ${p}`);
    err.code = 'FS_NOT_FOUND';
    return err;
  };
  return {
    async resolve(p) {
      try {
        const st = fs.statSync(p);
        return {
          displayPath: p,
          targetKey: p,
          path: p,
          kind: st.isFile() ? 'file' : st.isDirectory() ? 'directory' : 'other'
        };
      } catch (err) {
        if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) throw notFound(p);
        throw err;
      }
    },
    async stat(target) {
      try {
        const st = fs.statSync(target.targetKey, { bigint: true });
        return {
          type: st.isFile() ? 'file' : st.isDirectory() ? 'directory' : 'other',
          version: `${st.mtimeNs}:${st.size}:${st.ino}`,
          size: Number(st.size)
        };
      } catch (err) {
        if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return undefined;
        throw err;
      }
    },
    streamText(target) {
      return (async function* () {
        yield fs.readFileSync(target.targetKey, 'utf8');
      })();
    }
  };
}

/** 组合真实官方 apply 与本插件 apply 的进程内宿主夹具。 */
async function createCombinedHost(options) {
  const runtime = findOfficialRuntime();
  if (!runtime) return null;
  const { dshHome, agentsHome, cwd, pluginConfig = {} } = options;
  const prevDsh = process.env.DSH_HOME;
  const prevAgents = process.env.DSH_AGENTS_HOME;
  process.env.DSH_HOME = dshHome;
  process.env.DSH_AGENTS_HOME = agentsHome;

  const official = await import(pathToFileURL(runtime.officialIndex).href);
  const cosmokit = await import(pathToFileURL(runtime.cosmokitIndex).href);
  const pluginEntry = await import('../lib/index.js');
  const fsProvider = createNodeFsProvider();

  const listeners = new Map();
  const effects = [];
  const ctx = {
    workingDirectory: { host: () => undefined, get: () => cwd, ensure: async () => cwd },
    on(name, listener, opts) {
      const prepend = opts === true || (opts && opts.prepend === true);
      if (!listeners.has(name)) listeners.set(name, []);
      if (prepend) listeners.get(name).unshift(listener);
      else listeners.get(name).push(listener);
      return () => {};
    },
    effect(runner) {
      const disposer = runner();
      effects.push(disposer);
      return () => {};
    },
    plugin() {
      return {};
    },
    inject() {
      return () => {};
    },
    get(name) {
      if (name === 'fs') return fsProvider;
      if (name === 'workingDirectory') return ctx.workingDirectory;
      return undefined;
    },
    logger: { debug() {}, warn() {}, info() {}, error() {} }
  };

  await official.apply(ctx, { maxBytes: 65536 });

  const state = {
    globalPreference: 'agents',
    globalPolicy: { mode: 'unlimited', maxBytes: 131072 },
    projectClaudePolicy: { mode: 'unlimited', maxBytes: 65536 },
    projectAgentsPolicy: { mode: 'unlimited', maxBytes: 65536 },
    subdirectoriesPolicy: { mode: 'unlimited', maxBytes: 32768 },
    ...pluginConfig
  };
  const rawConfig = {};
  for (const key of PLUGIN_CONFIG_KEYS) rawConfig[key] = cosmokit.createVolatile(state[key]);
  pluginEntry.apply(ctx, rawConfig);

  function makeAgent(sessionId) {
    const events = [];
    const agent = {
      id: `agent-${sessionId}`,
      session: {
        id: sessionId,
        get surface() {
          return { nodes: events.map((_, i) => i) };
        },
        eventAt(seq) {
          return events[seq];
        }
      },
      inbox: { nextStep: [], remove() {}, prepend() {}, replace() {} }
    };
    return {
      agent,
      commit(decision) {
        for (const m of decision.messages) events.push({ type: 'user/message', data: m });
      }
    };
  }

  async function runPreStep({ agent, userText = 'hello' }) {
    const userMsg = { role: 'user', content: [{ type: 'text', text: userText }], source: { kind: 'user' } };
    const payload = { agent, messages: [userMsg], step: 1, signal: new AbortController().signal };
    let next = async () => ({ kind: 'enter', messages: [userMsg] });
    const chain = listeners.get('agent/pre-step') ?? [];
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const listener = chain[i];
      const downstream = next;
      next = () => listener(payload, downstream);
    }
    return { decision: await next() };
  }

  function updatePluginConfig(patch) {
    Object.assign(state, patch);
    for (const key of Object.keys(patch)) {
      cosmokit.updateVolatile(rawConfig[key], cosmokit.createVolatile(state[key]));
    }
    const paths = Object.keys(patch).map((key) => [key]);
    for (const listener of listeners.get('loader/volatile-update') ?? []) listener(paths);
  }

  function dispose() {
    for (const disposer of effects) {
      if (typeof disposer === 'function') disposer();
    }
    if (prevDsh === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevDsh;
    if (prevAgents === undefined) delete process.env.DSH_AGENTS_HOME;
    else process.env.DSH_AGENTS_HOME = prevAgents;
  }

  return { state, makeAgent, runPreStep, updatePluginConfig, dispose };
}

function messageText(message) {
  return message?.content?.[0]?.text ?? '';
}

function instructionTexts(decision) {
  return (decision.messages ?? [])
    .filter(
      (m) => m?.source?.kind === 'agent-instructions' || m?.source?.kind === 'ctxlift-instructions'
    )
    .map((m) => ({ kind: m.source.kind, text: messageText(m), source: m.source }));
}

const BASELINE_INTRO =
  'This complete workspace instruction baseline replaces all earlier workspace instruction baselines.';
const UPDATED_NOTICE =
  'This file changed after it was loaded. Use the following content instead of the previously loaded instructions from this file.';

// ===================== 真实官方组合链 =====================

test('A-F10 真实官方：仅全局 CLAUDE.md 冷启动投递正文且界面清单一致', async (t) => {
  if (!requireOfficialRuntime(t)) return;
  const f = makeFixture('cold-claude', ({ dshHome }) => {
    put(path.join(dshHome, 'CLAUDE.md'), '# 全局 CLAUDE 规则 v1\n仅此一份全局指令\n');
  });
  const host = await createCombinedHost({ ...f, cwd: f.project, pluginConfig: { globalPreference: 'claude' } });
  try {
    const a = host.makeAgent('cold-claude');
    const { decision } = await host.runPreStep({ agent: a.agent });
    const official = instructionTexts(decision).filter((m) => m.kind === 'agent-instructions');
    assert.equal(official.length, 0, '仅全局 CLAUDE.md 不在官方跟踪范围，官方不应产出指令消息');
    const own = instructionTexts(decision).find((m) => m.kind === 'ctxlift-instructions');
    assert.ok(own, '插件必须追加自有 ctxlift-instructions 替换基线');
    assert.ok(own.text.includes('全局 CLAUDE 规则 v1'));
    assert.ok(own.text.includes(BASELINE_INTRO));

    assert.deepEqual(
      engineInjectedGlobalFilenames('claude', f.dshHome, { mode: 'unlimited' }),
      ['CLAUDE.md'],
      '引擎注入清单与真实投递一致'
    );
    const service = new InstructionsGuardService(new Context(), {
      customDshHome: f.dshHome,
      getPreference: () => 'claude',
      getGlobalPolicy: () => ({ mode: 'unlimited' })
    });
    const info = await service.getGlobalInfo();
    const switched = await service.switchGlobalFilename({ target: 'CLAUDE.md' });
    assert.deepEqual(info.injectedFilenames, ['CLAUDE.md']);
    assert.equal(switched.activeForEngine, true);
  } finally {
    host?.dispose();
    rm(f.outer);
  }
});

test('A-F10 真实官方：仅修改全局 CLAUDE.md 后下一步刷新为 v2 替换基线', async (t) => {
  if (!requireOfficialRuntime(t)) return;
  const f = makeFixture('update-claude', ({ dshHome, project }) => {
    put(path.join(dshHome, 'CLAUDE.md'), '# 全局 CLAUDE 规则 v1\n');
    put(path.join(project, 'AGENTS.md'), '# 项目 AGENTS 规则\n');
  });
  const host = await createCombinedHost({ ...f, cwd: f.project, pluginConfig: { globalPreference: 'claude' } });
  try {
    const a = host.makeAgent('update-claude');
    const first = await host.runPreStep({ agent: a.agent });
    const firstOfficial = instructionTexts(first.decision).find((m) => m.kind === 'agent-instructions');
    assert.ok(firstOfficial, '首步官方应产出项目 AGENTS 基线');
    assert.ok(firstOfficial.text.includes('全局 CLAUDE 规则 v1'));
    assert.ok(firstOfficial.text.includes('项目 AGENTS 规则'));
    a.commit(first.decision);

    bumpWrite(path.join(f.dshHome, 'CLAUDE.md'), '# 全局 CLAUDE 规则 v2\n');
    const second = await host.runPreStep({ agent: a.agent });
    const texts = instructionTexts(second.decision);
    const all = texts.map((m) => m.text).join('\n');
    assert.ok(all.includes('全局 CLAUDE 规则 v2'), '改全局 CLAUDE.md 后下一步必须收到 v2');
    assert.ok(!all.includes('全局 CLAUDE 规则 v1'), '旧 v1 不应再出现在新替换基线');
    assert.ok(all.includes(BASELINE_INTRO), '纯外部全局文件变化必须补一条替换基线');
  } finally {
    host?.dispose();
    rm(f.outer);
  }
});

test('A-F10 真实官方：volatile 禁用项目层后无文件改动下一步按新策略刷新', async (t) => {
  if (!requireOfficialRuntime(t)) return;
  const f = makeFixture('volatile-refresh', ({ project }) => {
    put(path.join(project, 'AGENTS.md'), '# 项目 AGENTS 规则 v1\n真实项目正文\n');
  });
  const host = await createCombinedHost({ ...f, cwd: f.project });
  try {
    const a = host.makeAgent('volatile-refresh');
    const first = await host.runPreStep({ agent: a.agent });
    const firstText = instructionTexts(first.decision).map((m) => m.text).join('\n');
    assert.ok(firstText.includes('项目 AGENTS 规则 v1'));
    a.commit(first.decision);

    host.updatePluginConfig({ projectAgentsPolicy: { mode: 'disabled', maxBytes: 65536 } });
    assert.equal(host.state.projectAgentsPolicy.mode, 'disabled');
    const second = await host.runPreStep({ agent: a.agent });
    const secondText = instructionTexts(second.decision).map((m) => m.text).join('\n');
    assert.ok(secondText.includes(BASELINE_INTRO), '配置更新后下一步必须收到替换基线');
    assert.ok(secondText.includes('No workspace instructions are active.'));
    assert.ok(!secondText.includes('项目 AGENTS 规则 v1'), '被禁用的旧正文不得继续出现');
  } finally {
    host?.dispose();
    rm(f.outer);
  }
});

test('A-F10 真实官方：清空 CLAUDE.md 的 replace delta 输出轻量作废且不重复全量', async (t) => {
  if (!requireOfficialRuntime(t)) return;
  const f = makeFixture('clear-claude', ({ project }) => {
    put(path.join(project, 'AGENTS.md'), '# 项目 AGENTS 规则\nOTHER_ACTIVE_RULE\n');
    put(path.join(project, 'CLAUDE.md'), '# 项目 CLAUDE 规则\nCLAUDE_OLD_RULE\n');
  });
  const host = await createCombinedHost({ ...f, cwd: f.project });
  try {
    const a = host.makeAgent('clear-claude');
    const first = await host.runPreStep({ agent: a.agent });
    assert.ok(instructionTexts(first.decision).map((m) => m.text).join('\n').includes('CLAUDE_OLD_RULE'));
    a.commit(first.decision);

    bumpWrite(path.join(f.project, 'CLAUDE.md'), '');
    const second = await host.runPreStep({ agent: a.agent });
    const texts = instructionTexts(second.decision);
    const officialDelta = texts.find((m) => m.kind === 'agent-instructions');
    assert.ok(officialDelta, '清空文件时官方应发 replace delta');
    assert.ok(
      officialDelta.source.changes?.some((c) => c.action === 'replace' && c.path === 'CLAUDE.md'),
      `官方 changes 应含 replace CLAUDE.md，实际 ${JSON.stringify(officialDelta.source.changes)}`
    );
    assert.ok(officialDelta.text.includes('Updated instructions from: CLAUDE.md'));
    assert.ok(officialDelta.text.includes(UPDATED_NOTICE));
    assert.ok(!officialDelta.text.includes('OTHER_ACTIVE_RULE'), '清空只给轻量作废，不得重复其它活跃文件全文');
  } finally {
    host?.dispose();
    rm(f.outer);
  }
});

test('A-F10 真实官方：禁用 CLAUDE.md 连续两次编辑仅轻量作废且不重复全量', async (t) => {
  if (!requireOfficialRuntime(t)) return;
  const f = makeFixture('disabled-claude', ({ project }) => {
    put(path.join(project, 'AGENTS.md'), '# 项目 AGENTS 规则\nAGENTS_ACTIVE_RULE\n');
    put(path.join(project, 'CLAUDE.md'), '# 项目 CLAUDE 规则\nCLAUDE_HIDDEN_V1\n');
  });
  const host = await createCombinedHost({
    ...f,
    cwd: f.project,
    pluginConfig: { projectClaudePolicy: { mode: 'disabled', maxBytes: 65536 } }
  });
  try {
    const a = host.makeAgent('disabled-claude');
    const first = await host.runPreStep({ agent: a.agent });
    assert.ok(instructionTexts(first.decision).map((m) => m.text).join('\n').includes('AGENTS_ACTIVE_RULE'));
    a.commit(first.decision);

    for (const version of ['CLAUDE_HIDDEN_V2', 'CLAUDE_HIDDEN_V3']) {
      bumpWrite(path.join(f.project, 'CLAUDE.md'), `# 项目 CLAUDE 规则\n${version}\n`);
      const step = await host.runPreStep({ agent: a.agent });
      const officialDelta = instructionTexts(step.decision).find((m) => m.kind === 'agent-instructions');
      assert.ok(officialDelta, '编辑被禁用文件时官方仍会发 replace delta');
      assert.ok(officialDelta.text.includes('Updated instructions from: CLAUDE.md'));
      assert.ok(officialDelta.text.includes(UPDATED_NOTICE));
      assert.ok(!officialDelta.text.includes('AGENTS_ACTIVE_RULE'), '不得回退全量重复活跃 AGENTS');
      a.commit(step.decision);
    }
  } finally {
    host?.dispose();
    rm(f.outer);
  }
});

test('A-F10 真实官方：remove 与清空 replace 混合 delta 两者说明都在', async (t) => {
  if (!requireOfficialRuntime(t)) return;
  const f = makeFixture('mixed-remove-empty', ({ project }) => {
    put(path.join(project, 'AGENTS.md'), '# 项目 AGENTS 规则\nAGENTS_TO_REMOVE\n');
    put(path.join(project, 'CLAUDE.md'), '# 项目 CLAUDE 规则\nCLAUDE_TO_CLEAR\n');
  });
  const host = await createCombinedHost({ ...f, cwd: f.project });
  try {
    const a = host.makeAgent('mixed-remove-empty');
    const first = await host.runPreStep({ agent: a.agent });
    assert.ok(instructionTexts(first.decision).map((m) => m.text).join('\n').includes('AGENTS_TO_REMOVE'));
    a.commit(first.decision);

    fs.rmSync(path.join(f.project, 'AGENTS.md'));
    bumpWrite(path.join(f.project, 'CLAUDE.md'), '');
    const second = await host.runPreStep({ agent: a.agent });
    const official = instructionTexts(second.decision).find((m) => m.kind === 'agent-instructions');
    assert.ok(official, '混合变更时官方应发 delta');
    const actions = (official.source.changes ?? []).map((c) => `${c.action}:${c.path}`);
    assert.ok(actions.includes('remove:AGENTS.md'), `官方 changes 应含 remove AGENTS.md，实际 ${actions.join(',')}`);
    assert.ok(actions.includes('replace:CLAUDE.md'), `官方 changes 应含 replace CLAUDE.md，实际 ${actions.join(',')}`);
    assert.ok(official.text.includes('Instructions removed: AGENTS.md'));
    assert.ok(official.text.includes('Updated instructions from: CLAUDE.md'));
  } finally {
    host?.dispose();
    rm(f.outer);
  }
});

test('A-F10 真实官方：保留作用域目录输出平台官方前缀与 scope', async (t) => {
  if (!requireOfficialRuntime(t)) return;
  const f = makeFixture('reserved-scope', ({ project }) => {
    put(path.join(project, 'user-global', 'AGENTS.md'), '# 保留作用域规则\nRESERVED_USER_RULE\n');
  });
  const nested = path.join(f.project, 'user-global', 'nested');
  fs.mkdirSync(nested, { recursive: true });
  const host = await createCombinedHost({ ...f, cwd: nested });
  try {
    const expected = `.${path.sep}user-global${path.sep}AGENTS.md`;
    const a = host.makeAgent('reserved-scope');
    const first = await host.runPreStep({ agent: a.agent });
    const text = instructionTexts(first.decision).map((m) => m.text).join('\n');
    assert.ok(text.includes('RESERVED_USER_RULE'), '嵌套 cwd 应发现上层 user-global/AGENTS.md');
    assert.ok(text.includes(`Instructions from: ${expected}`), `真实官方链输出必须带平台前缀 ${expected}`);
    assert.ok(!text.includes('Instructions from: user-global/'));
  } finally {
    host?.dispose();
    rm(f.outer);
  }
});

// ===================== 忠实假状态机（CI 常跑） =====================

/**
 * 忠实模拟官方 rc.4 的投递边界：只跟踪项目根 AGENTS.md/CLAUDE.md；
 * 首次只对有内容的跟踪文件产基线，之后只在跟踪文件内容变化时产 set/replace/remove delta；
 * 配置变化与全局 CLAUDE.md 变化不产任何官方消息。
 */
function createFaithfulOfficial(projectDir) {
  const tracked = new Map();
  let initialized = false;
  const read = (name) => {
    const p = path.join(projectDir, name);
    try {
      const st = fs.statSync(p);
      if (st.isFile()) return { exists: true, content: fs.readFileSync(p, 'utf-8') };
    } catch {
      // 不存在按不存在处理
    }
    return { exists: false, content: '' };
  };
  return async () => {
    const changes = [];
    const baseline = !initialized;
    for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      const cur = read(name);
      const prev = tracked.get(name);
      if (baseline) {
        if (cur.exists) changes.push({ action: 'set', scope: '.', path: name, digest: 'fake' });
      } else if (cur.exists && (!prev || !prev.exists)) {
        changes.push({ action: 'set', scope: '.', path: name, digest: 'fake' });
      } else if (cur.exists && prev.exists && cur.content !== prev.content) {
        changes.push({ action: 'replace', scope: '.', path: name, digest: 'fake' });
      } else if (!cur.exists && prev && prev.exists) {
        changes.push({ action: 'remove', scope: '.', path: name, digest: 'fake' });
      }
      tracked.set(name, cur);
    }
    initialized = true;
    const user = { role: 'user', content: 'hi' };
    if (baseline) {
      const messages = [user];
      if (changes.length > 0) {
        messages.push({
          role: 'user',
          content: [{ type: 'text', text: '<system-reminder>官方基线原文</system-reminder>' }],
          source: { kind: 'agent-instructions', baseline: true, baselineIdentity: 'fake-baseline', changes }
        });
      }
      return { kind: 'enter', messages };
    }
    if (changes.length > 0) {
      return {
        kind: 'enter',
        messages: [
          user,
          {
            role: 'user',
            content: [{ type: 'text', text: '<system-reminder>官方 delta 原文</system-reminder>' }],
            source: { kind: 'agent-instructions', changes }
          }
        ]
      };
    }
    return { kind: 'enter', messages: [user] };
  };
}

test('A-F10 忠实假状态机：仅全局 CLAUDE.md 冷启动与热更新（CI 常跑）', async (t) => {
  const outer = mkTmp('fake-cold');
  t.after(() => {
    clearInstructionFileCache();
    rm(outer);
  });
  const home = path.join(outer, 'home');
  const project = path.join(outer, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  put(path.join(home, 'CLAUDE.md'), '# 假状态机全局 CLAUDE v1\n');
  const coordinator = new InstructionCoordinator(
    { ...DEFAULT_CONFIG, globalPreference: 'claude', globalPolicy: { mode: 'unlimited' } },
    home
  );
  const next = createFaithfulOfficial(project);
  const agent = { session: { id: 'fake-cold-session' } };
  const run = async () =>
    coordinator.handlePreStep({ agent, messages: [], step: 1 }, next, { get: () => project });

  const first = await run();
  const own1 = instructionTexts(first).find((m) => m.kind === 'ctxlift-instructions');
  assert.ok(own1?.text.includes('假状态机全局 CLAUDE v1'), '官方不跟踪全局 CLAUDE 时插件必须自主投递');
  assert.equal((await run()).messages.length, 1, '无变化下一步不重复追加');

  bumpWrite(path.join(home, 'CLAUDE.md'), '# 假状态机全局 CLAUDE v2\n');
  const third = await run();
  const own3 = instructionTexts(third).find((m) => m.kind === 'ctxlift-instructions');
  assert.ok(own3?.text.includes('假状态机全局 CLAUDE v2'), '仅改全局 CLAUDE 后下一步收到 v2 替换基线');
  assert.ok(own3.text.includes(BASELINE_INTRO));
});

test('A-F10 忠实假状态机：volatile 禁用后无文件改动下一步刷新（CI 常跑）', async (t) => {
  const outer = mkTmp('fake-volatile');
  t.after(() => {
    clearInstructionFileCache();
    rm(outer);
  });
  const home = path.join(outer, 'home');
  const project = path.join(outer, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  put(path.join(project, 'AGENTS.md'), '# 假状态机项目规则\nFAKE_PROJECT_RULE\n');
  const coordinator = new InstructionCoordinator(
    {
      ...DEFAULT_CONFIG,
      globalPreference: 'agents',
      globalPolicy: { mode: 'unlimited' },
      projectAgentsPolicy: { mode: 'unlimited', maxBytes: 65536 }
    },
    home
  );
  const next = createFaithfulOfficial(project);
  const agent = { session: { id: 'fake-volatile-session' } };
  const run = async () =>
    coordinator.handlePreStep({ agent, messages: [], step: 1 }, next, { get: () => project });

  const first = await run();
  assert.ok(instructionTexts(first).map((m) => m.text).join('\n').includes('FAKE_PROJECT_RULE'));
  coordinator.updateConfig({
    ...DEFAULT_CONFIG,
    globalPreference: 'agents',
    globalPolicy: { mode: 'unlimited' },
    projectAgentsPolicy: { mode: 'disabled', maxBytes: 65536 }
  });
  const second = await run();
  const text = instructionTexts(second).map((m) => m.text).join('\n');
  assert.ok(text.includes(BASELINE_INTRO), '配置热更新后无文件改动也必须刷新替换基线');
  assert.ok(text.includes('No workspace instructions are active.'));
  assert.ok(!text.includes('FAKE_PROJECT_RULE'), '旧被禁用规则不得继续出现在新替换基线');
});

test('A-F10 忠实假状态机：清空 CLAUDE 的官方 replace delta 输出轻量作废（CI 常跑）', async (t) => {
  const outer = mkTmp('fake-clear');
  t.after(() => {
    clearInstructionFileCache();
    rm(outer);
  });
  const home = path.join(outer, 'home');
  const project = path.join(outer, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  put(path.join(project, 'AGENTS.md'), '# 假状态机活跃 AGENTS\nFAKE_OTHER_ACTIVE\n');
  put(path.join(project, 'CLAUDE.md'), '# 假状态机 CLAUDE\nFAKE_CLAUDE_OLD\n');
  const coordinator = new InstructionCoordinator(
    { ...DEFAULT_CONFIG, globalPreference: 'agents', globalPolicy: { mode: 'unlimited' } },
    home
  );
  const next = createFaithfulOfficial(project);
  const agent = { session: { id: 'fake-clear-session' } };
  const run = async () =>
    coordinator.handlePreStep({ agent, messages: [], step: 1 }, next, { get: () => project });

  await run();
  bumpWrite(path.join(project, 'CLAUDE.md'), '');
  const cleared = await run();
  const delta = instructionTexts(cleared).find((m) => m.kind === 'agent-instructions');
  assert.ok(delta, '状态机对清空文件发 replace delta');
  assert.ok(delta.text.includes('Updated instructions from: CLAUDE.md'));
  assert.ok(delta.text.includes(UPDATED_NOTICE));
  assert.ok(!delta.text.includes('FAKE_OTHER_ACTIVE'), '清空只输出轻量作废，不重复其它活跃文件');
});
