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
interface InstructionFileCacheEntry {
    mtimeMs: number;
    size: number;
    content: string;
}
/**
 * 按需读取指令文件：stat 门命中则零 I/O 复用，否则整读并缓存。
 * 文件不存在、不是常规文件、不可读时返回 undefined（与原 existsSync+read 的组合等价）。
 */
export declare function readInstructionFile(filePath: string): InstructionFileCacheEntry | undefined;
/** 显式清空 stat 门缓存：外部已声明「文件被动过」时不能继续信任任何旧内容。 */
export declare function clearInstructionFileCache(): void;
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
 * 引擎此刻在 ~/.dsh 下实际会注入哪几份全局文件（不含 ~/.agents 那个根）。
 *
 * 为什么单独抽成一个函数：编辑器侧（remote.ts）要回答「当前页签这份文件引擎到底
 * 加载了没有」，而唯一可信的答案来自引擎自己的发现逻辑。若让 RPC 按 target 反推
 * 偏好自行判断（修复前的行为），两条路径会各自演化并再次漂移——本插件的 S1-1 正是
 * 这样产生的。这里把判定下沉到唯一出口，discoverInstructionFiles 与 RPC 共用它。
 *
 * 返回顺序即注入顺序，与 discoverInstructionFiles 的 global 段保持一致。
 */
export declare function engineInjectedGlobalFilenames(preference?: GlobalFilePreference, customDshHome?: string): Array<'AGENTS.md' | 'CLAUDE.md'>;
/**
 * 扫描并搜集从全局到项目的所有指令文件列表
 */
export declare function discoverInstructionFiles(workspaceDir: string, preference?: GlobalFilePreference, customDshHome?: string, customAgentsHome?: string): InstructionFileItem[];
export {};
//# sourceMappingURL=files.d.ts.map