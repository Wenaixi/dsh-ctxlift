/**
 * DSH Workspace Instructions File Discovery and Multi-Mode Global File Manager
 */
import type { InstructionFileItem } from './render.js';
import type { FilePolicyConfig, GlobalFilePreference } from '../config.js';
/**
 * 单个指令源文件的字节上限，与官方宿主默认值一致。
 *
 * 出处：deepseek-harness/packages/context/agent-instructions/src/config.ts 的
 * `DEFAULT_MAX_SOURCE_BYTES = 1_048_576`（Config.maxSourceBytes 的默认值）。
 * 官方读取处是同包 files.ts 的 readBounded：先按 size 判定，流式读取累计超额
 * 也立即放弃。本插件此前整读并常驻模块级缓存，恶意仓库放一个超大 AGENTS.md
 * 就能撑爆宿主内存，因此在这里对齐同一上限。
 */
export declare const MAX_SOURCE_BYTES = 1048576;
export interface GlobalFileResolution {
    primaryPath: string;
    alternatePath?: string;
    activeFilename: 'AGENTS.md' | 'CLAUDE.md';
    exists: boolean;
    /**
     * 文件存在且能被编辑器安全读写。
     *
     * 存在但不可读（超过 1 MiB 源上限、是目录、被占用等）时为 false：此时
     * content 是空串，但界面绝不能把它当成「空文件」去保存覆盖。
     */
    readable: boolean;
    content: string;
    sizeBytes: number;
    lastModifiedMs: number;
    /**
     * content 的 SHA-1 指纹（不存在与空文件都是空串的哈希）。
     *
     * 保存时把它作为 baseHash 带回：只有磁盘当前内容的指纹与它一致才允许
     * 写入，否则说明另一个窗口已经改过这份文件。
     */
    contentHash: string;
}
/**
 * 获取 DSH 全局配置目录 (~/.dsh 或 $DSH_HOME)
 *
 * 与官方 resolveDshHome 同口径（home-paths/src/index.ts:101-110、135-137）：
 * 先展开 ~ 前缀再 resolve。只做 path.resolve 会把 '~/x' 当成名为 '~' 的
 * 普通目录拼在当前工作目录下，与宿主实际使用的 home 完全不同。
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
/** DSH home 的展示写法：默认根为 '~/.dsh'，否则 '$DSH_HOME'。 */
export declare function dshHomeDisplay(resolvedHome: string): string;
/** 共享 agent 根的展示写法：默认根为 '~/.agents'，否则 '$DSH_AGENTS_HOME'。 */
export declare function agentsHomeDisplay(resolvedHome: string): string;
interface InstructionFileCacheEntry {
    mtimeMs: number;
    size: number;
    content: string;
}
/** 只读诊断：当前缓存条目数（测试用，不暴露任何内容）。 */
export declare function instructionFileCacheEntries(): number;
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
    /** 提交后元数据；提交后 stat 不可用时为 0（未知），sizeBytes 回退为内容字节数。 */
    lastModifiedMs: number;
    /**
     * 保存前发现磁盘内容已不是编辑器加载时的版本：本次一个字节都没写。
     * ok 同时为 false；调用方应提示用户重新加载，而不是拿旧草稿重试。
     */
    conflict?: boolean;
}
/** 保存选项。 */
export interface SaveGlobalFileOptions {
    /**
     * 编辑器加载（或上次保存成功）时目标内容的 SHA-1。
     *
     * 提供时先重读磁盘真实内容再比对：一致才写入，不一致返回 conflict。
     * 不提供时对普通可读目标保持无条件写入，供没有草稿基线的调用方使用；
     * 超限、非普通文件、不可读或非法 UTF-8 目标无论是否提供都始终拒绝覆盖。
     * 只信内容哈希，不信 mtime/size：Windows 与同步盘的时间精度可能让
     * 等长改写看起来「没变过」。
     */
    baseHash?: string;
}
/**
 * 原子落盘保存全局指令文件
 *
 * 在 <目标>.lock 独占锁内：重读磁盘校验 baseHash，写带随机后缀的隐藏临时文件，
 * 回读校验后原子 renameSync 替换目标文件。锁保证预检与替换是同一个原子动作；
 * 等待走异步定时器。取得锁后的保存尝试无论成功、冲突或抛错，都在 finally 统一
 * 失效指令文件缓存（先清缓存再释放锁），避免粗粒度 mtime 盘读回旧内容。
 */
export declare function saveGlobalInstructionFile(filename: 'AGENTS.md' | 'CLAUDE.md', content: string, customDshHome?: string, options?: SaveGlobalFileOptions): Promise<SaveGlobalFileResult>;
/**
 * 寻找工作区或项目根目录（向上探测 .git，对齐官方默认 projectRootMarkers）
 *
 * 返回 undefined 表示「没有项目根」：家目录永远不是项目根，从家目录启动时
 * 必须明确宣告无根，调用方据此跳过项目与子目录扫描。绝不能返回家目录的
 * 上一级冒充项目根，否则 /home/AGENTS.md 或 C:\Users\AGENTS.md 会被当成
 * 项目指令注入。
 */
export declare function findProjectRoot(startDir: string): string | undefined;
/**
 * 引擎此刻在 ~/.dsh 下实际会注入哪几份全局文件（不含 ~/.agents 那个根）。
 *
 * 为什么单独抽成一个函数：编辑器侧（remote.ts）要回答「当前页签这份文件引擎到底
 * 加载了没有」，而唯一可信的答案来自引擎自己的发现逻辑。若让 RPC 按 target 反推
 * 偏好自行判断（修复前的行为），两条路径会各自演化并再次漂移——本插件的 S1-1 正是
 * 这样产生的。这里把判定下沉到唯一出口，discoverInstructionFiles 与 RPC 共用它。
 *
 * globalPolicy 与渲染层同口径（render.ts 的 processFileWithPolicy）：
 * 全局层被禁用时文件存在也不会有内容进入模型，不能报成「已注入」。
 *
 * 返回顺序即注入顺序，与 discoverInstructionFiles 的 global 段保持一致。
 */
export declare function engineInjectedGlobalFilenames(preference?: GlobalFilePreference, customDshHome?: string, globalPolicy?: FilePolicyConfig): Array<'AGENTS.md' | 'CLAUDE.md'>;
/**
 * 扫描并搜集从全局到项目的所有指令文件列表
 *
 * @param extraDisplayPaths 官方 changes 账本点名的额外路径（项目根相对或绝对）。
 *   官方会对 touchedPath 取 cwd 之下的后代目录一并发现（state.ts:322-323 的
 *   descendantDirsBetween），本插件必须拿到同一份清单，否则后代指令被整条丢弃。
 * @param inactiveDisplayPaths 可选出参：候选存在但内容为空/不可读而被跳过的 displayPath，
 *   供 delta 区分「已知非活跃（应轻量作废）」与「完全未解析（应回退全量）」。
 */
export declare function discoverInstructionFiles(workspaceDir: string, preference?: GlobalFilePreference, customDshHome?: string, customAgentsHome?: string, extraDisplayPaths?: string[], inactiveDisplayPaths?: Set<string>): InstructionFileItem[];
export {};
//# sourceMappingURL=files.d.ts.map