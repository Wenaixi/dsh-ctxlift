/**
 * 全局指令文件读写服务（宿主侧 Typert Remote）
 *
 * 为什么继承 TypertRemoteService：网关按服务上的 typertRemote 绑定自动发现端点，
 * 不需要任何手工 register 调用。类构造即向 Context 注册，随 fiber 卸载而消失。
 */

import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { Context } from '@deepseek-ai/cordis';
import type { FilePolicyConfig, GlobalFilePreference } from './config.js';
import {
  MAX_SOURCE_BYTES,
  engineInjectedGlobalFilenames,
  getDshHomeDir,
  resolveGlobalInstructionFile,
  saveGlobalInstructionFile,
  type GlobalFileResolution,
  type SaveGlobalFileResult
} from './engine/files.js';

export interface SaveGlobalPayload {
  filename: 'AGENTS.md' | 'CLAUDE.md';
  content: string;
  /**
   * 编辑器加载（或上次保存成功）时目标内容的 SHA-1，来自 GlobalFileResolution.contentHash。
   *
   * 提供时宿主在落盘前重读磁盘并比对：不一致说明另一个窗口已改过该文件，
   * 本次保存被拒绝（返回 conflict:true），磁盘保持对方版本，用户的草稿不丢。
    * 可选：不带它的旧客户端对普通可读目标仍按无条件写入处理；超限、非普通
    * 文件或不可读目标始终拒绝覆盖。
   */
  baseHash?: string;
}

export interface SwitchGlobalPayload {
  target: 'AGENTS.md' | 'CLAUDE.md';
}

export type SaveGlobalResult = SaveGlobalFileResult;

/**
 * 编辑器侧同时需要「引擎此刻的全局加载口径」。
 *
 * 修复前 switchGlobalFilename 按 target 反推 preference，等于自己编一个结论：
 * 用户点 CLAUDE.md 页签就断言偏好是 claude，而引擎实际按用户配置（默认 auto）
 * 只注入 AGENTS.md，界面照样提示「已保存」。这里把引擎的结论一并带回来，
 * 让界面能如实标注「这一页签当前未被引擎加载」。
 *
 * 只加字段、不改 typeSymbol：typeSymbol 变更会触发网关的严格 codec 校验。
 */
export interface GlobalInjectionInfo {
  /** 引擎此刻在 ~/.dsh 下实际注入的全局文件名，顺序即注入顺序。 */
  injectedFilenames: Array<'AGENTS.md' | 'CLAUDE.md'>;
}

export interface SwitchGlobalResult extends GlobalFileResolution, GlobalInjectionInfo {
  ok: boolean;
  /** 当前页签这份文件是否真的进了引擎的全局注入（偏好 + 实际存在性共同判定）。 */
  activeForEngine: boolean;
}

export interface GlobalInfoResult extends GlobalFileResolution, GlobalInjectionInfo {}

/**
 * 服务构造选项。
 *
 * 之所以用对象而非位置参数：cordis 的 `ctx.plugin(Service, config)` 只会
 * 把 `config` 交给构造函数的第二个参数，第三参恒为 `undefined`。
 */
export interface InstructionsGuardOptions {
  /** 自定义 DSH 用户目录；缺省时回落到 `$DSH_HOME` 或 `~/.dsh`。 */
  customDshHome?: string;
  /** 全局文件偏好读取器；必须在每次调用时现读，以跟随宿主的配置热更新。 */
  getPreference?: () => GlobalFilePreference;
  /**
   * 全局层策略读取器；同样现读。
   *
   * 编辑器判断「页签这份文件引擎加载了没有」必须与渲染层同口径：
   * 全局层 disabled（或 truncate 且预算非正）时，文件存在也不会被注入。
   * 缺省返回 undefined 表示不过滤，保持旧构造方式的行为。
   */
  getGlobalPolicy?: () => FilePolicyConfig | undefined;
}

/**
 * 指令守卫宿主服务。
 * 注意：signal 必须声明在业务参数之后（网关按方法签名反射，signal 非末位会直接拒绝）。
 */
export class InstructionsGuardService extends TypertRemoteService {
  private readonly customDshHome?: string;
  /** 全局文件偏好；由 apply 传入，供编辑器侧解析与引擎实际加载保持一致。 */
  private readonly getPreference: () => GlobalFilePreference;
  /** 全局层策略；由 apply 传入，判定注入清单时与渲染层同口径。 */
  private readonly getGlobalPolicy: () => FilePolicyConfig | undefined;

  constructor(
    ctx: Context,
    options?: InstructionsGuardOptions | string,
    getPreference?: () => GlobalFilePreference
  ) {
    super(ctx, 'instructionsGuard', { namespace: 'dsh-ctxlift' });
    // ctx.plugin(Service, config) 只把 config 交给构造函数的第二个参数，
    // 第三参恒为 undefined。因此这里同时接受 options 对象与旧的字符串传法，
    // 否则 getPreference 会静默退化成 'auto'，编辑器显示的文件与引擎实际
    // 加载的不一致（偏好 claude 且两份都在时，auto 会选 AGENTS.md）。
    const opts: InstructionsGuardOptions =
      typeof options === 'string' ? { customDshHome: options, getPreference } : (options ?? {});
    this.customDshHome = opts.customDshHome;
    this.getPreference = opts.getPreference ?? getPreference ?? (() => 'auto');
    this.getGlobalPolicy = opts.getGlobalPolicy ?? (() => undefined);
  }

  /**
   * 读取全局指令文件元数据与内容
   */
  @Remote('getGlobalInfo')
  async getGlobalInfo(): Promise<GlobalInfoResult> {
    const dshHome = this.customDshHome ?? getDshHomeDir();
    // 必须使用用户的 globalPreference：硬编码 'auto' 会让编辑器显示的文件
    // 与引擎实际加载的不一致（偏好 claude 但两份都在时，auto 选 AGENTS.md）
    const preference = this.getPreference();
    return {
      ...resolveGlobalInstructionFile(preference, dshHome),
      // S1-2：both 偏好下引擎注入两份，而编辑器一次只能展开一份。
      // 把份数如实报给界面，用户才知道「还有另一份正在生效」。
      // 全局层被禁用时这个清单必须为空（与渲染层同口径）。
      injectedFilenames: engineInjectedGlobalFilenames(preference, dshHome, this.getGlobalPolicy())
    };
  }

  /**
   * 原子保存全局指令文件
   * 先写临时文件再 rename，杜绝写入中途失败留下半截文件
   */
  @Remote('saveGlobalContent')
  async saveGlobalContent(payload: SaveGlobalPayload): Promise<SaveGlobalResult> {
    if (typeof payload?.content !== 'string') {
      throw new Error('saveGlobalContent requires a string "content" field; refusing to write');
    }
    // RPC 是跨进程 JSON，运行时类型不受 TypeScript 联合类型约束。这里显式拒绝
    // 非法 filename，避免「前端传了小写 claude.md、用户以为改了 CLAUDE.md、
    // 实际覆盖了 AGENTS.md」这类静默误写。领域层（saveGlobalInstructionFile）
    // 对同一白名单做第二道严格校验，同样拒绝而不是兜底。
    if (payload?.filename !== 'AGENTS.md' && payload?.filename !== 'CLAUDE.md') {
      throw new Error(
        'saveGlobalContent requires "filename" to be "AGENTS.md" or "CLAUDE.md"; refusing to write'
      );
    }
    // baseHash 是并发保护开关：非字符串值若被静默忽略，等于悄悄退回无条件覆盖。
    if (payload?.baseHash !== undefined && typeof payload.baseHash !== 'string') {
      throw new Error('saveGlobalContent requires "baseHash" to be a string when provided');
    }
    const dshHome = this.customDshHome ?? getDshHomeDir();
    // 写入上限与读取侧同源（files.ts 的 MAX_SOURCE_BYTES）：超过上限的文件
    // 编辑器根本读不到（界面显示为空），若还允许保存，就会把它静默覆盖成
    // 一小段新内容。超限直接拒绝，让用户去磁盘上编辑。
    if (Buffer.byteLength(payload.content, 'utf-8') > MAX_SOURCE_BYTES) {
      throw new Error(
        `saveGlobalContent refuses content larger than ${MAX_SOURCE_BYTES} bytes; edit the file on disk instead`
      );
    }
    // 目标存在但不可读（超限、目录、被占用）：这里保留快速失败提示，但最终保护
    // 在领域层锁内无条件重验，不能把锁外预检当作唯一防线。content 此时可能只是
    // 编辑器里的一份小草稿，写下去就是数据丢失。
    const target = resolveGlobalInstructionFile(
      payload.filename === 'CLAUDE.md' ? 'claude' : 'agents',
      dshHome
    );
    if (target.exists && !target.readable) {
      throw new Error(
        `saveGlobalContent refuses to overwrite ${target.primaryPath}: the file is not readable by the editor ` +
          `(larger than ${MAX_SOURCE_BYTES} bytes or unreadable); edit it on disk instead`
      );
    }
    const saved = await saveGlobalInstructionFile(payload.filename, payload.content, dshHome, {
      baseHash: payload.baseHash
    });
    // 保存尝试（成功/冲突/抛错）后的缓存失效已统一由领域层
    // saveGlobalInstructionFile 的 finally 负责（先清缓存再释放锁）。
    return saved;
  }

  /**
   * 选择要查看/编辑的全局文件名（AGENTS.md <-> CLAUDE.md），并返回该文件的状态与内容。
   * 只读，不落盘：目标文件不存在时 content 为空字符串，由用户在编辑器里写好内容后
   * 调用 saveGlobalContent 自动创建（写入临时文件再 rename，不需要目标预先存在）。
   */
  @Remote('switchGlobalFilename')
  async switchGlobalFilename(payload: SwitchGlobalPayload): Promise<SwitchGlobalResult> {
    if (!payload || (payload.target !== 'AGENTS.md' && payload.target !== 'CLAUDE.md')) {
      throw new Error('switchGlobalFilename requires a "target" of "AGENTS.md" or "CLAUDE.md"');
    }
    const dshHome = this.customDshHome ?? getDshHomeDir();
    // 展示用偏好仍然由页签决定（编辑器要能独立读写任意一份，这是本插件的卖点）；
    // 但「引擎加载了没有」必须问引擎的真实口径，不能靠页签反推。
    const viewPreference =
      payload.target === 'CLAUDE.md' ? 'claude' : 'agents';
    const enginePreference = this.getPreference();
    const resolution = resolveGlobalInstructionFile(viewPreference, dshHome);
    const injectedFilenames = engineInjectedGlobalFilenames(
      enginePreference,
      dshHome,
      this.getGlobalPolicy()
    );
    return {
      ok: true,
      ...resolution,
      injectedFilenames,
      activeForEngine: resolution.exists && injectedFilenames.includes(resolution.activeFilename)
    };
  }
}
