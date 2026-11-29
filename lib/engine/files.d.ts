/**
 * DSH Workspace Instructions File Discovery and Multi-Mode Global File Manager
 */
import type { InstructionFileItem } from './render.js';
import type { GlobalFilePreference } from '../config.js';
export interface GlobalFileResolution {
    primaryPath: string;
    alternatePath?: string;
    activeFilename: 'AGENTS.md' | 'CLAUDE.md';
    exists: boolean;
    content: string;
    sizeBytes: number;
    lastModifiedMs: number;
}
/**
 * 获取 DSH 全局配置目录 (~/.dsh 或 $DSH_HOME)
 */
export declare function getDshHomeDir(): string;
/**
 * 获取共享 agent 配置目录 (~/.agents 或 $DSH_AGENTS_HOME)
 *
 * 官方 dsh-agent-instructions 把 <dshHome>/AGENTS.md 与 <agentsHome>/AGENTS.md
 * 当作两个独立的全局根一并加载（其余 .agents 目录的用途是跨 agent 工具共享配置）。
 * 本插件此前只认 dshHome，于是 ~/.agents/AGENTS.md 的内容在整条替换时会被静默丢弃。
 */
export declare function getAgentsHomeDir(): string;
/**
 * 解析全局指令文件状态与内容
 */
export declare function resolveGlobalInstructionFile(preference?: GlobalFilePreference, customDshHome?: string): GlobalFileResolution;
export interface SaveGlobalFileResult {
    ok: boolean;
    path: string;
    sizeBytes: number;
    lastModifiedMs: number;
}
/**
 * 原子落盘保存全局指令文件
 * 先写带随机后缀的隐藏临时文件，再原子 renameSync 替换目标文件
 */
export declare function saveGlobalInstructionFile(filename: 'AGENTS.md' | 'CLAUDE.md', content: string, customDshHome?: string): SaveGlobalFileResult;
/**
 * 寻找工作区或项目根目录（通过向上探测 .git、package.json 等特征文件）
 */
export declare function findProjectRoot(startDir: string): string;
/**
 * 扫描并搜集从全局到项目的所有指令文件列表
 */
export declare function discoverInstructionFiles(workspaceDir: string, preference?: GlobalFilePreference, customDshHome?: string, customAgentsHome?: string): InstructionFileItem[];
//# sourceMappingURL=files.d.ts.map