/**
 * DSH Workspace Instructions Onion-Skin Step Interceptor Coordinator
 */
import { type RenderResult } from './render.js';
import type { GranularInstructionsConfig } from '../config.js';
export interface PreStepEventPayload {
    agent?: {
        /** 真实 Agent 公开面之一（runtime-types.ts:190-203）；只取会话标识交给 workingDirectory。 */
        session?: {
            id: string;
        };
        /** 真实 Inbox 形状（runtime-types.ts:75-79）：readonly nextStep。 */
        inbox?: {
            readonly nextStep?: readonly any[];
        };
    };
    messages: any[];
    step: number;
    signal?: AbortSignal;
}
export interface DecisionResult {
    messages: any[];
    [key: string]: any;
}
/**
 * 宿主 workingDirectory 服务在本插件用到的面。
 *
 * host(session) 返回会话当前绑定的执行主机；返回 undefined 表示就在本机
 * 执行。官方 agent-instructions 正是用它区分「项目指令链该读哪台机器的
 * 文件系统」（deepseek-harness/packages/context/agent-instructions/src/index.ts:244-259）。
 */
export interface WorkingDirectoryService {
    get?: (session: any) => string;
    ensure?: (agent: any, signal?: AbortSignal) => Promise<string>;
    host?: (session: any) => {
        id: string;
        cwd: string;
    } | undefined;
}
/**
 * 拦截协调器
 */
export declare class InstructionCoordinator {
    private config;
    private customDshHome?;
    /**
     * 宿主实例是否仍然存活。卸载 disposer 执行后返回 false：
     * 在途的 pre-step 恢复时不得再读写跨实例共享的指令文件缓存。
     */
    private isActive;
    private cachedRenderResult?;
    /**
     * 当前渲染对应的插件级状态签名：配置签名 + 插件扩展投递的全局 CLAUDE.md 摘要。
     *
     * 绝不能包含官方跟踪文件的内容：官方每个 delta 改变这些内容，参与签名会把
     * 普通增量误提升为全量基线。仅全局 CLAUDE.md 由插件独家扩展投递。
     */
    private pluginStateSignature;
    /** 每个会话上次见到的插件级签名；键优先用 session.id，缺失时退回 agent 对象。 */
    private readonly sessionPluginState;
    constructor(config: GranularInstructionsConfig, customDshHome?: string, isActive?: () => boolean);
    updateConfig(newConfig: GranularInstructionsConfig): void;
    /** 只读诊断：当前记录的会话数（测试用，不暴露任何签名内容）。 */
    sessionPluginStateEntries(): number;
    /**
     * 显式使渲染缓存失效，保留当前正在生效的运行时配置
     */
    invalidateCache(): void;
    /**
     * 刷新并获取精细化渲染的提示词
     *
     * @param extraDisplayPaths 官方 changes 账本点名的额外路径：官方会把 cwd 之下
     *   的后代目录一并发现并投递，本插件必须把同一份清单交给发现逻辑。
     */
    getRenderedInstructions(workspaceDir: string, extraDisplayPaths?: string[], inactiveDisplayPaths?: Set<string>): RenderResult;
    /**
     * 把一条增量消息收窄为「只渲染本次变更涉及的文件」。
     *
     * 每条 delta 都替换成完整指令集，会让历史每步追加一份全量副本，token 线性
     * 膨胀。这里按官方 changes 的 path 与本插件发现项的 displayPath 做保守匹配，
     * 并按 action 保留官方 delta 的固定语义句：
     * - replace：说明这份文件已变化，旧内容不再有效；
     * - remove：即使文件已不存在，也要明确告诉模型旧指令作废；
     * - set：作为新增指令渲染。
     *
     * 三分法：活跃文件按 changes 渲染；remove 始终说明旧指令作废；已知非活跃
     * （清空/禁用/不可读）只给轻量失效说明而不重复其它活跃全文；出现未解析项时
     * 整条回退全量（即使同批含 remove 也不能只输出 remove 而吞掉别的变更）。
     *
     * 返回值必须区分两种空结局：`unresolved` 为真时空文本是「回退全量」的信号，
     * 调用方要改用带基线替换引导语的全量文本；`unresolved` 为假时空文本只是
     * 「本批变更全被策略过滤」，普通最小提示即可。
     */
    private renderDeltaText;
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
    handlePreStep(payload: PreStepEventPayload, next: () => Promise<DecisionResult>, workingDirectory?: WorkingDirectoryService): Promise<DecisionResult>;
}
//# sourceMappingURL=coordinator.d.ts.map