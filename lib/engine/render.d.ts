/**
 * DSH 工作区指令渲染与 UTF-8 安全截断引擎
 */
import type { FilePolicyConfig, GranularInstructionsConfig } from '../config.js';
export type InstructionFileCategory = 'global' | 'project-claude' | 'project-agents' | 'subdirectory';
export interface InstructionFileItem {
    /** 文件完整路径 */
    path: string;
    /** 展示给大模型的引用标识，如 ~/.dsh/AGENTS.md */
    displayPath: string;
    /** 文件归属分类，用于匹配对应策略 */
    category: InstructionFileCategory;
    /** 文件全文内容 */
    content: string;
}
export interface TruncatedFileResult {
    path: string;
    displayPath: string;
    category: InstructionFileCategory;
    originalBytes: number;
    renderedBytes: number;
    isTruncated: boolean;
    content: string;
}
export interface RenderResult {
    files: TruncatedFileResult[];
    fullPromptText: string;
    totalBytes: number;
}
/**
 * 官方基线替换引导语（agent-instructions/src/render.ts:21-24）。
 *
 * 宿主在重铺基线时用它告诉模型「此前所有工作区指令基线都作废」，模型才会
 * 停止沿用历史里的旧指令。本插件整条替换基线消息的 content，必须保留它。
 */
export declare const BASELINE_REPLACEMENT_INTRO = "This complete workspace instruction baseline replaces all earlier workspace instruction baselines.";
/**
 * 转义一切会被解析成框架闭合标签的形态：大小写任意、标签名前后允许空白。
 *
 * 只替换精确小写字面量时，`</SYSTEM-REMINDER>`、`</system-reminder >`、
 * `</system-reminder\n>` 都会原样穿过，提前闭合外层框架，后续内容退化成
 * 普通用户消息。函数在模块级导出，是因为截断与拼装两处都要用它，且
 * 截断必须发生在转义之后（转义会改变字节数，先截断再转义必然超预算）。
 * 对已转义文本再次调用是幂等的（转义产物不再匹配该正则）。
 */
export declare function escapeInstructionFrameBody(text: string): string;
/**
 * 按 UTF-8 字符边界安全截断，避免切断多字节字符产生乱码
 * 当前固定保留开头、截断尾部；如需头部优先可在此扩展
 */
export declare function truncateUtf8Safe(text: string, maxBytes: number, notice?: string): {
    text: string;
    isTruncated: boolean;
};
/**
 * 按单层策略处理一个指令文件
 *
 * 转义先于截断：框架闭合标签的转义会把 16 到 22 字节的标签换成更长的实体，
 * 若先按 maxBytes 截断再在拼装处转义，最终注入量会显著超出用户设定的预算，
 * renderedBytes 也会低报。maxBytes 是对用户的预算承诺，必须约束最终产物。
 */
export declare function processFileWithPolicy(file: InstructionFileItem, policy: FilePolicyConfig): TruncatedFileResult | null;
/** 渲染选项 */
export interface RenderOptions {
    /**
     * 用官方「本基线替换此前全部基线」的引导语。
     *
     * 官方只在 replacePreviousBaseline 时使用它（agent-instructions/src/render.ts:307-321），
     * 但消息的 source.baseline 已足以标识「这是一条基线」；本插件对基线消息统一
     * 使用该引导语，让模型知道历史里的旧基线不再有效。
     */
    replacementBaseline?: boolean;
}
/**
 * 拼接渲染为 DSH 原生兼容的 system-reminder 结构
 */
export declare function renderGranularInstructionSet(files: InstructionFileItem[], config: GranularInstructionsConfig, options?: RenderOptions): RenderResult;
//# sourceMappingURL=render.d.ts.map