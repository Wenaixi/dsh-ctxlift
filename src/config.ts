/**
 * DSH 工作区指令精细化截断插件配置定义
 *
 * 这里同时导出两套东西，职责不同：
 * - Config（Schemastery Schema）交给宿主：决定设置命名空间长什么样、哪些字段可写。
 * - GranularInstructionsConfig / resolveConfig 交给引擎：归一成确定值，引擎不必关心缺省。
 *
 * 为什么所有字段都标 .volatile() 且不设 Schema 默认值：
 * 1. 宿主设置通道只允许写 volatile 字段，非 volatile 字段前端提交会被拒。
 * 2. 不设默认值才能区分"用户没配过"和"用户显式配了"，未配置时回落到 DEFAULT_CONFIG。
 */

import Schema from '@deepseek-ai/schemastery';

/** 单层指令文件的处理模式 */
export type TruncateMode = 'unlimited' | 'truncate' | 'disabled';

/** 全局指令文件选择偏好 */
export type GlobalFilePreference = 'auto' | 'agents' | 'claude' | 'both';

/** 单层指令文件策略 */
export interface FilePolicyConfig {
  /**
   * 处理模式：
   * - unlimited: 完全不截断，完整保留全文
   * - truncate: 超出字节上限时按 UTF-8 安全边界截断
   * - disabled: 禁用该层文件，不注入上下文
   */
  mode: TruncateMode;
  /**
   * 截断字节上限，仅在 mode 为 truncate 时生效
   */
  maxBytes?: number;
}

/** 插件完整配置 */
export interface GranularInstructionsConfig {
  /**
   * 全局指令文件名偏好：
   * - auto: 使用当前已存在的全局文件，两者都在时优先 AGENTS.md
   * - agents: 全局固定使用 AGENTS.md
   * - claude: 全局固定使用 CLAUDE.md
   * - both: 两者都加载，按 AGENTS.md 到 CLAUDE.md 的顺序拼接
   */
  globalPreference: GlobalFilePreference;
  /** 全局工作区指令策略 */
  globalPolicy: FilePolicyConfig;
  /** 项目根目录 CLAUDE.md 策略 */
  projectClaudePolicy: FilePolicyConfig;
  /** 项目根目录 AGENTS.md 策略 */
  projectAgentsPolicy: FilePolicyConfig;
  /** 子目录嵌套指令策略 */
  subdirectoriesPolicy: FilePolicyConfig;
}

/** 默认配置：全局不截断，项目层按 64KB / 32KB 截断 */
export const DEFAULT_CONFIG: GranularInstructionsConfig = {
  globalPreference: 'auto',
  globalPolicy: {
    mode: 'unlimited',
    maxBytes: 131072
  },
  projectClaudePolicy: {
    mode: 'truncate',
    maxBytes: 65536
  },
  projectAgentsPolicy: {
    mode: 'truncate',
    maxBytes: 65536
  },
  subdirectoriesPolicy: {
    mode: 'truncate',
    maxBytes: 32768
  }
};

/**
 * 合法值白名单与字节下限只在这里定义一次。
 *
 * 客户端构建脚本（scripts/build-client.mjs）会把这些常量原样内嵌进
 * lib/client.js 的面板归一化逻辑：面板展示的值必须与宿主引擎 resolveConfig
 * 实际采用的值一致，否则界面会把一个引擎并不使用的非法值当成生效值展示。
 * 两侧共用同一份常量，任何一侧想加值都必须同时改到这里。
 */
export const VALID_MODES: readonly TruncateMode[] = ['unlimited', 'truncate', 'disabled'];
export const VALID_PREFERENCES: readonly GlobalFilePreference[] = ['auto', 'agents', 'claude', 'both'];
/** 截断预算的最小值：低于它连提示语都放不下（渲染层最小可用预算）。 */
export const MIN_MAX_BYTES = 128;

/**
 * 宿主可见的配置 Schema：五个字段一律用 Schema.any() 做纯类型宽容声明。
 *
 * 为什么不在这里内嵌 union / natural() 的数值下限校验：宿主 Loader 在插件激活前
 * 就会拿这份 Schema 校验 cordis.patch.yml 里的值，非法值直接抛 ValidationError，
 * 插件连同错误处理与配置卡片一起消失，resolveConfig 的逐层回退根本不可达。
 * 这些字段都是可被用户手改的跨端 volatile 数据，Schema 只负责声明「存在这些
 * 可写字段」，合法性判定与归一化统一由 resolveConfig 承担（config.md 第九节）。
 *
 * 不使用 Schema.transform 做自愈：跨端 Schema 序列化会丢掉 transform 回调
 * （dsh-superpower 已实测），浏览器侧拿到的 Schema 就失去自愈语义。
 */
export const Config = Schema.object({
  globalPreference: Schema.any().required(false).volatile(),
  globalPolicy: Schema.any().required(false).volatile(),
  projectClaudePolicy: Schema.any().required(false).volatile(),
  projectAgentsPolicy: Schema.any().required(false).volatile(),
  subdirectoriesPolicy: Schema.any().required(false).volatile()
});

/**
 * apply 收到的配置类型。运行时 volatile 字段实际是带 .get() 的访问器对象，
 * 所以读取一律走 readVolatile，这里的类型只是"用户写下的形状"。
 */
export type Config = GranularInstructionsConfig;

/** volatile 字段在宿主里是带 get() 的访问器，单测里也可能直接传裸值 */
export interface VolatileRef<T> {
  get(): T;
}

/**
 * 解开一个 volatile 字段：有 get() 就调用，否则原样返回。
 * 单测与 headless 宿主可能传裸值，两种形态都要认。
 */
export function readVolatile<T>(value: VolatileRef<T> | T | undefined): T | undefined {
  if (value && typeof value === 'object' && typeof (value as VolatileRef<T>).get === 'function') {
    return (value as VolatileRef<T>).get();
  }
  return value as T | undefined;
}

/**
 * 校验并合并默认配置，保证每个字段类型健全。
 * 深模块设计：原生吸收 volatile 访问器或普通对象，调用方无需在外部手动解包。
 */
export function resolveConfig(rawConfig?: unknown): GranularInstructionsConfig {
  if (!rawConfig || typeof rawConfig !== 'object') {
    return structuredClone(DEFAULT_CONFIG);
  }

  const raw = rawConfig as Record<string, unknown>;

  const resolvePolicy = (
    rawPolicyInput: unknown,
    fallback: FilePolicyConfig
  ): FilePolicyConfig => {
    const policy = readVolatile(rawPolicyInput as any) as Partial<FilePolicyConfig> | undefined;
    if (!policy || typeof policy !== 'object') {
      return { ...fallback };
    }

    const rawMode = readVolatile(policy.mode as any);
    const mode = VALID_MODES.includes(rawMode as TruncateMode) ? (rawMode as TruncateMode) : fallback.mode;

    const rawMaxBytes = readVolatile(policy.maxBytes as any);
    // Config Schema 只声明字段、不做数值校验；这里的 >=MIN_MAX_BYTES 守卫是唯一兜底下限，
    // 128 是渲染层最小可用预算（低于它连提示语都放不下）。Schema 之外的入口
    // （headless 配置、手写配置、单测裸值）都经过这里，低于下限的值回退默认档。
    const maxBytes =
      typeof rawMaxBytes === 'number' && Number.isFinite(rawMaxBytes) && rawMaxBytes >= MIN_MAX_BYTES
        ? Math.floor(rawMaxBytes)
        : fallback.maxBytes;

    return { mode, maxBytes };
  };

  const rawPref = readVolatile(raw.globalPreference as any);
  const globalPreference = VALID_PREFERENCES.includes(rawPref as GlobalFilePreference)
    ? (rawPref as GlobalFilePreference)
    : DEFAULT_CONFIG.globalPreference;

  return {
    globalPreference,
    globalPolicy: resolvePolicy(raw.globalPolicy, DEFAULT_CONFIG.globalPolicy),
    projectClaudePolicy: resolvePolicy(raw.projectClaudePolicy, DEFAULT_CONFIG.projectClaudePolicy),
    projectAgentsPolicy: resolvePolicy(raw.projectAgentsPolicy, DEFAULT_CONFIG.projectAgentsPolicy),
    subdirectoriesPolicy: resolvePolicy(raw.subdirectoriesPolicy, DEFAULT_CONFIG.subdirectoriesPolicy)
  };
}

/**
 * 兼容旧入口：统一委托给具备深层解包能力的 resolveConfig
 */
export const resolvePluginConfig = resolveConfig;
