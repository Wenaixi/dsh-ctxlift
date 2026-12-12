/**
 * 全局指令文件读写服务（宿主侧 Typert Remote）
 *
 * 为什么继承 TypertRemoteService：网关按服务上的 typertRemote 绑定自动发现端点，
 * 不需要任何手工 register 调用。类构造即向 Context 注册，随 fiber 卸载而消失。
 */
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { Context } from '@deepseek-ai/cordis';
import type { GlobalFilePreference } from './config.js';
import { type GlobalFileResolution, type SaveGlobalFileResult } from './engine/files.js';
export interface SaveGlobalPayload {
    filename: 'AGENTS.md' | 'CLAUDE.md';
    content: string;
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
export interface GlobalInfoResult extends GlobalFileResolution, GlobalInjectionInfo {
}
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
}
/**
 * 指令守卫宿主服务。
 * 注意：signal 必须声明在业务参数之后（网关按方法签名反射，signal 非末位会直接拒绝）。
 */
export declare class InstructionsGuardService extends TypertRemoteService {
    private readonly customDshHome?;
    /** 全局文件偏好；由 apply 传入，供编辑器侧解析与引擎实际加载保持一致。 */
    private readonly getPreference;
    constructor(ctx: Context, options?: InstructionsGuardOptions | string, getPreference?: () => GlobalFilePreference);
    /**
     * 读取全局指令文件元数据与内容
     */
    getGlobalInfo(): Promise<GlobalInfoResult>;
    /**
     * 原子保存全局指令文件
     * 先写临时文件再 rename，杜绝写入中途失败留下半截文件
     */
    saveGlobalContent(payload: SaveGlobalPayload): Promise<SaveGlobalResult>;
    /**
     * 选择要查看/编辑的全局文件名（AGENTS.md <-> CLAUDE.md），并返回该文件的状态与内容。
     * 只读，不落盘：目标文件不存在时 content 为空字符串，由用户在编辑器里写好内容后
     * 调用 saveGlobalContent 自动创建（写入临时文件再 rename，不需要目标预先存在）。
     */
    switchGlobalFilename(payload: SwitchGlobalPayload): Promise<SwitchGlobalResult>;
}
//# sourceMappingURL=remote.d.ts.map