/**
 * DSH Workspace Instructions Onion-Skin Step Interceptor Coordinator
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { clearInstructionFileCache, discoverInstructionFiles } from './files.js';
import { renderGranularInstructionSet, type RenderResult } from './render.js';
import type { GranularInstructionsConfig } from '../config.js';

export interface PreStepEventPayload {
  /** 0.2.2-rc.1 的 agent/pre-step payload 携带 agent 实体（无 cwd 字段） */
  agent?: {
    cwd?: string;
    workspace?: { root?: string };
    inbox?: { nextStep?: any[] };
  };
  cwd?: string;
  workspaceDir?: string;
  messages: any[];
  step: number;
  signal?: AbortSignal;
}

export interface DecisionResult {
  messages: any[];
  [key: string]: any;
}

/**
 * 解析当前步的工作目录。
 *
 * 0.2.2-rc.1 起 `agent/pre-step` 的 payload 不再提供 `agent.cwd`（`Agent`
 * 公开面只有 id，增强面也无 cwd），所以优先通过宿主 workingDirectory 服务
 * 取会话真实目录；服务缺失或调用失败时回退 payload 与 process.cwd()。
 */
async function resolveWorkspaceDir(
  payload: PreStepEventPayload,
  workingDirectory: {
    get?: (session: any) => string;
    ensure?: (agent: any, signal?: AbortSignal) => Promise<string>;
  } | undefined
): Promise<string> {
  const agent = payload?.agent;
  if (workingDirectory !== undefined && agent !== undefined) {
    const session = (agent as { session?: any }).session;
    try {
      // get 优先：宿主自己每 step 就 ensure 两次（dsh-agent-instructions 与
      // dsh-working-directory 各一次），这里再 ensure 就是第三次。目录已就绪时直接取
      // get 的结果，省一次 stat + resolve。
      if (typeof workingDirectory.get === 'function' && session !== undefined) {
        const current = workingDirectory.get(session);
        // get 可能返回一个已被删除的旧路径——ensure 的「目录消失自动恢复」正是为此存在。
        // 所以只接受真实存在的目录，否则落 ensure 兜底：拿失效路径继续读文件会让所有
        // existsSync 全 false，指令静默消失。
        if (typeof current === 'string' && current.length > 0 && fs.existsSync(current)) return current;
      }
      // get 为空（目录尚未建立）才用 ensure 兜底
      if (typeof workingDirectory.ensure === 'function') {
        const ensured = await workingDirectory.ensure(agent, payload?.signal);
        if (typeof ensured === 'string' && ensured.length > 0) return ensured;
      }
      if (typeof workingDirectory.get === 'function' && session !== undefined) {
        const current = workingDirectory.get(session);
        if (typeof current === 'string' && current.length > 0) return current;
      }
    } catch (err) {
      // 用户中断必须继续向上传播：payload.signal 已传进 ensure，中断时抛
      // AbortError；吞掉它会让取消信号失效，长任务无法中止。
      if ((err as { name?: string } | undefined)?.name === 'AbortError') throw err;
      // 其余服务失败静默回退，避免阻断 pre-step 主流程
    }
  }

  const legacy =
    payload?.agent?.cwd ?? payload?.cwd ?? payload?.workspaceDir;
  return typeof legacy === 'string' && legacy.length > 0 ? legacy : process.cwd();
}

/**
 * 拦截协调器
 */
export class InstructionCoordinator {
  private config: GranularInstructionsConfig;
  private customDshHome?: string;
  private cachedRenderResult?: {
    signature: string;
    result: RenderResult;
  };

  constructor(config: GranularInstructionsConfig, customDshHome?: string) {
    this.config = config;
    this.customDshHome = customDshHome;
  }

  updateConfig(newConfig: GranularInstructionsConfig): void {
    this.config = newConfig;
    this.cachedRenderResult = undefined;
    clearInstructionFileCache();
  }

  /**
   * 显式使渲染缓存失效，保留当前正在生效的运行时配置
   */
  invalidateCache(): void {
    this.cachedRenderResult = undefined;
    // 外部已声明「文件被动过」，stat 门缓存同样不可再信任，否则 mtime/size 恰好
    // 没变的改写会被旧的读取结果掩盖。
    clearInstructionFileCache();
  }

  /**
   * 刷新并获取精细化渲染的提示词
   */
  getRenderedInstructions(workspaceDir: string): RenderResult {
    const files = discoverInstructionFiles(
      workspaceDir,
      this.config.globalPreference,
      this.customDshHome
    );

    // 构建精准指纹，包含目录、文件路径、文件内容摘要以及四层策略参数
    const fileSignatures = files.map((f) => {
      const digest = crypto.createHash('sha1').update(f.content).digest('hex').slice(0, 8);
      return `${f.path}:${f.content.length}:${digest}`;
    }).join('|');

    const configSignature = `pref:${this.config.globalPreference}` +
      `|global:${this.config.globalPolicy.mode}:${this.config.globalPolicy.maxBytes}` +
      `|claude:${this.config.projectClaudePolicy.mode}:${this.config.projectClaudePolicy.maxBytes}` +
      `|agents:${this.config.projectAgentsPolicy.mode}:${this.config.projectAgentsPolicy.maxBytes}` +
      `|sub:${this.config.subdirectoriesPolicy.mode}:${this.config.subdirectoriesPolicy.maxBytes}`;

    const signature = `${workspaceDir}|${fileSignatures}|${configSignature}`;

    if (this.cachedRenderResult && this.cachedRenderResult.signature === signature) {
      return this.cachedRenderResult.result;
    }

    const result = renderGranularInstructionSet(files, this.config);
    this.cachedRenderResult = { signature, result };
    return result;
  }

  /**
   * 洋葱圈拦截处理函数（合体方案：接管全部 agent-instructions 消息）
   *
   * 注册在 pre-step 洋葱最外层（见 src/index.ts `prepend`），`await next()`
   * 之后决策已包含官方注入的全部指令消息（基线 + 增量 delta）。
   * 这里把每一条 `source.kind === 'agent-instructions'` 的 content 替换为
   * 按四层策略渲染后的文本；`source` 原样保留（baseline/baselineIdentity/
   * changes 是官方的状态账本，改动会触发基线重铺）。去重闸保证相同文本
   * 不重复替换，杜绝历史累积导致的 token 膨胀。
   */
  async handlePreStep(
    payload: PreStepEventPayload,
    next: () => Promise<DecisionResult>,
    workingDirectory?: {
      get?: (session: any) => string;
      ensure?: (agent: any, signal?: AbortSignal) => Promise<string>;
    }
  ): Promise<DecisionResult> {
    // 1. 等待下游与内层插件执行完毕（官方与 defaultFn 都已跑完）
    const decision = await next();

    // 决策被 reject 时没有 messages 字段（对齐官方 PreStepDecision 类型：
    // `{kind:'enter', messages} | {kind:'reject'}`）。官方 agent-instructions
    // 在 lib/index.js:1486-1488 专门守卫该分支，这里必须同样守卫，否则
    // decision.messages.map 对 undefined 抛 TypeError 让驱动崩溃。
    if (decision?.kind === 'reject' || !Array.isArray(decision.messages)) {
      return decision;
    }

    const workspaceDir = await resolveWorkspaceDir(payload, workingDirectory);
    const rendered = this.getRenderedInstructions(workspaceDir);

    // 指令为空（四层全 disabled 或无文件）：替换为最小提示，不移除消息
    // （移除会让官方判定基线消失并重铺）、不用空 content（部分 provider 拒绝）。
    const replacementText = rendered.fullPromptText
      || '<system-reminder>\nNo workspace instructions are active.\n</system-reminder>';

    // 2. 逐条遍历替换 agent-instructions 消息（基线 + delta 全覆盖）
    //    幂等闸只认「本条消息已是替换后的文本」这一种情况：
    //    - 消息 content 已是 replacementText → 跳过，重复处理无副作用
    //    - 其余情况（官方原文 / 增量 delta / 未替换基线）→ 一律替换为截断文本
    //    不能按「原文是否已出现在会话表面」来决定跳过：原文进过表面恰恰说明
    //    模型已经看到过未截断内容，本轮若沿用原文就等于四层截断完全失效。
    let changed = false;
    const newMessages = decision.messages.map((m: any) => {
      if (m?.source?.kind !== 'agent-instructions') return m;
      const currentText = m?.content?.[0]?.type === 'text'
        ? m.content[0].text
        : undefined;
      if (currentText === replacementText) return m;   // 已替换过 → 幂等跳过
      changed = true;
      return {
        ...m,
        content: [
          {
            type: 'text',
            text: replacementText
          }
        ],
        // source 除 changes 外原样保留：baseline / baselineIdentity 是官方状态账本，
        // 改了就触发基线重铺。
        //
        // changes 必须满足官方的 isAgentInstructionsSource 契约
        // （dsh-agent-instructions 判定 `"changes" in source && Array.isArray(source.changes)`）：
        // 缺了它，本插件替换后的消息会被官方当成「不是指令消息」，状态机认不出上一条基线，
        // 于是重新铺一份基线，把本插件刚截断的内容覆盖回原文 —— 截断静默失效。
        source: {
          ...m.source,
          changes: Array.isArray(m?.source?.changes) ? m.source.changes : []
        }
      };
    });

    if (!changed) return decision;
    return {
      ...decision,
      messages: newMessages
    };
  }
}
