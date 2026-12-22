/**
 * DSH Workspace Instructions File Discovery and Multi-Mode Global File Manager
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { InstructionFileItem, InstructionFileCategory } from './render.js';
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
export const MAX_SOURCE_BYTES = 1_048_576;

/**
 * 内容指纹：与协调器缓存同用 SHA-1，不引入第二种哈希口径。
 *
 * 编辑器加载文件时记下它，保存时原样回传：宿主据此识别「磁盘已被另一个
 * 窗口改过」，而不是让后保存者用旧草稿整文件静默覆盖前者。
 */
function contentSha1(content: string): string {
  return createHash('sha1').update(content, 'utf-8').digest('hex');
}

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
 * 展开 ~ 前缀，与官方 dsh-home-paths 的 expandHomePath 同口径
 * （home-paths/src/index.ts:87-91）：'~' → 家目录，'~/x' 或 '~\\x' →
 * 家目录下的 x，其余原样返回。
 */
function expandHomePrefix(raw: string): string {
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.join(os.homedir(), raw.slice(2));
  return raw;
}

/**
 * 获取 DSH 全局配置目录 (~/.dsh 或 $DSH_HOME)
 *
 * 与官方 resolveDshHome 同口径（home-paths/src/index.ts:101-110、135-137）：
 * 先展开 ~ 前缀再 resolve。只做 path.resolve 会把 '~/x' 当成名为 '~' 的
 * 普通目录拼在当前工作目录下，与宿主实际使用的 home 完全不同。
 */
export function getDshHomeDir(): string {
  const envDshHome = process.env.DSH_HOME;
  // 与官方 resolveRoot（home-paths/src/index.ts:107-109）同口径：trim 只用于判空，
  // 真正解析的是原始字符串。先 trim 再解析会让含首尾空白的环境变量指向另一个目录。
  if (envDshHome !== undefined && envDshHome.trim().length > 0) {
    return path.resolve(expandHomePrefix(envDshHome));
  }
  return path.join(os.homedir(), '.dsh');
}

/**
 * 获取共享 agent 配置目录 (~/.agents 或 $DSH_AGENTS_HOME)
 *
 * 官方 dsh-agent-instructions 把 <dshHome>/AGENTS.md 与 <agentsHome>/AGENTS.md
 * 当作两个独立的全局根一并加载（其余 .agents 目录的用途是跨 agent 工具共享配置）。
 * 本插件此前只认 dshHome，于是 ~/.agents/AGENTS.md 的内容在整条替换时会被静默丢弃。
 */
export function getAgentsHomeDir(): string {
  const envAgentsHome = process.env.DSH_AGENTS_HOME;
  // 同上：trim 只判空，解析保留原值。
  if (envAgentsHome !== undefined && envAgentsHome.trim().length > 0) {
    return path.resolve(expandHomePrefix(envAgentsHome));
  }
  return path.join(os.homedir(), '.agents');
}

/**
 * 一个用户数据根在提示文本里的符号化写法，与官方 rootDisplay 同口径
 * （home-paths/src/index.ts:120-122、224-238）：默认根显示为 ~/.dsh 或
 * ~/.agents，其余一律显示环境变量名，绝不暴露机器上的绝对路径。
 */
function rootDisplay(
  resolvedRoot: string,
  defaultRoot: string,
  defaultLabel: string,
  envName: string
): string {
  return path.resolve(resolvedRoot) === path.resolve(defaultRoot) ? defaultLabel : `$${envName}`;
}

/** DSH home 的展示写法：默认根为 '~/.dsh'，否则 '$DSH_HOME'。 */
export function dshHomeDisplay(resolvedHome: string): string {
  return rootDisplay(resolvedHome, path.join(os.homedir(), '.dsh'), '~/.dsh', 'DSH_HOME');
}

/** 共享 agent 根的展示写法：默认根为 '~/.agents'，否则 '$DSH_AGENTS_HOME'。 */
export function agentsHomeDisplay(resolvedHome: string): string {
  return rootDisplay(resolvedHome, path.join(os.homedir(), '.agents'), '~/.agents', 'DSH_AGENTS_HOME');
}

interface InstructionFileCacheEntry {
  mtimeMs: number;
  size: number;
  content: string;
}

/**
 * stat 前置门缓存。
 *
 * 每个 step 都必须校验指令文件是否被外部改动（编辑器、其它 agent、用户自己都可能
 * 改），所以「读」不能省。能省的是「内容没变时不必整读全文」：先用 stat 拿
 * (mtimeMs, size)，两项都没推进才复用上一次读到的内容。
 *
 * 只用 (mtimeMs, size) 双等判「未变」：只看 mtime 会在同步盘/网络盘上漏更新；
 * mtime 倒退（时钟回拨、工具回写）一律按「变了」处理，宁可多读一次。
 */
const instructionFileCache = new Map<string, InstructionFileCacheEntry>();

/**
 * 缓存条目上限。
 *
 * 这是模块级、跨实例共享的状态：长寿命宿主会先后访问大量项目，若只增不删，
 * 每个路径最多持有 1 MiB 内容，内存随项目数单调增长。上限取 64 是因为它只需
 * 覆盖「当前项目 + 少量并行会话」的活跃集合，被淘汰的条目下次读取时重建即可。
 */
const MAX_CACHE_ENTRIES = 64;

/** 写入缓存并做有界淘汰：Map 插入序即最近使用序，最旧的先删。 */
function cacheInstructionFile(filePath: string, entry: InstructionFileCacheEntry): void {
  // 先删再插：该条目总是排在末尾。
  instructionFileCache.delete(filePath);
  instructionFileCache.set(filePath, entry);
  while (instructionFileCache.size > MAX_CACHE_ENTRIES) {
    const oldest = instructionFileCache.keys().next().value as string | undefined;
    // 防御：绝不淘汰刚写入的那条（正常上限下它永远在末尾）。
    if (oldest === undefined || oldest === filePath) break;
    instructionFileCache.delete(oldest);
  }
}

/** 只读诊断：当前缓存条目数（测试用，不暴露任何内容）。 */
export function instructionFileCacheEntries(): number {
  return instructionFileCache.size;
}

/**
 * 按需读取指令文件：stat 门命中则零 I/O 复用，否则整读并缓存。
 * 文件不存在、不是常规文件、不可读时返回 undefined（与原 existsSync+read 的组合等价）。
 */
export function readInstructionFile(
  filePath: string
): InstructionFileCacheEntry | undefined {
  // 用 open + fstat + 有界 read 代替 stat + readFileSync：readFileSync 按文件
  // 真实大小一次性分配内存，stat 的 size 预检拦不住「stat 之后文件继续增长」
  // 或 procfs 这类 size 不可信的伪文件。打开后以 fstat 为准，大小判定与读取
  // 面对的是同一个 inode，不给中间替换文件的机会。
  //
  // 所有失败出口都经 discard 返回：该路径这次读不到内容时，缓存里上一次的
  // 旧条目必须一并丢弃，否则「增长超限后也必须丢弃」的承诺只在返回值上成立、
  // 缓存里仍留着过期内容（还会挤掉热条目）。条目数有界，但语义必须一致。
  const discard = (): undefined => {
    instructionFileCache.delete(filePath);
    return undefined;
  };
  // 打开前先 stat 判类型：POSIX 上以 O_RDONLY 打开一个没有写端的 FIFO 会永久阻塞，
  // 而 open 发生在 fstat 判类型之前，整条 agent/pre-step 会被一起挂死。预 stat 把
  // FIFO、目录、设备等非普通文件挡在 open 之外；打开后仍保留 fstat 复核，以应对
  // 「预 stat 与 open 之间路径被替换」的竞态。
  try {
    if (!fs.statSync(filePath).isFile()) return discard();
  } catch {
    return discard();
  }
  let fd: number;
  try {
    // POSIX 上再叠加 O_NONBLOCK：预 stat 与 open 之间的竞态窗口里若路径被换成
    // 无写端 FIFO，非阻塞打开会立即返回而不是永久挂起，随后的 fstat 会判定它
    // 不是普通文件并丢弃。普通文件的读取语义不受 O_NONBLOCK 影响；Windows 没有
    // 该语义，保持 'r'。
    fd = fs.openSync(
      filePath,
      process.platform === 'win32'
        ? 'r'
        : fs.constants.O_RDONLY | fs.constants.O_NONBLOCK
    );
  } catch {
    return discard();
  }
  try {
    let stats: fs.Stats;
    try {
      stats = fs.fstatSync(fd);
    } catch {
      return discard();
    }
    if (!stats.isFile()) return discard();
    // 与官方 readBounded 同口径：超过单文件上限的指令源直接跳过。
    // 必须在查缓存之前：某路径即使曾以较小内容进过缓存，增长超限后也必须丢弃。
    // 不读、不入缓存（缓存只保存被接受的内容）。
    if (stats.size > MAX_SOURCE_BYTES) return discard();

    const cached = instructionFileCache.get(filePath);
    if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
      // 命中即刷新 LRU 顺序（删了再插移到末尾）。
      instructionFileCache.delete(filePath);
      instructionFileCache.set(filePath, cached);
      return cached;
    }

    // 有界读取：任何时刻最多只向内核要 MAX_SOURCE_BYTES + 1 字节。
    // 多要的那 1 字节用于区分「恰好等于上限」与「已经超限」。
    // 缓冲按 fstat 的大小起步，装满后翻倍，到上限时下一次读自然只剩 1 字节探针。
    const chunks: Buffer[] = [];
    let total = 0;
    let buffer = Buffer.allocUnsafe(Math.max(1, Math.min(stats.size, MAX_SOURCE_BYTES + 1)));
    while (total <= MAX_SOURCE_BYTES) {
      const want = Math.min(buffer.length, MAX_SOURCE_BYTES + 1 - total);
      const bytesRead = fs.readSync(fd, buffer, 0, want, null);
      if (bytesRead === 0) break;
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
      total += bytesRead;
      if (bytesRead < want) break; // 没读满请求量：文件已到末尾
      if (buffer.length < MAX_SOURCE_BYTES + 1) {
        buffer = Buffer.allocUnsafe(Math.min(buffer.length * 2, MAX_SOURCE_BYTES + 1));
      }
    }
    // 超限：既不返回也不写缓存（缓存只保存被接受的内容）。
    if (total > MAX_SOURCE_BYTES) return discard();
    const raw = Buffer.concat(chunks, total);
    const content = raw.toString('utf-8');
    // 非 UTF-8 内容的往返校验：utf-8 解码会把非法字节替换成 U+FFFD，编辑器保存时
    // 这些替换字符会被写成 EF BF BD，原始字节不可逆丢失。本函数是唯一读取入口，
    // 在这里拒读即可同时关闭「编辑器保存覆盖原文件」与「注入乱码」两条路径。
    // contentHash 基于解码后的字符串，字节层面的变化它天然看不见，所以守卫必须
    // 放在解码处而不是保存处。
    if (!Buffer.from(content, 'utf-8').equals(raw)) return discard();
    const entry: InstructionFileCacheEntry = {
      mtimeMs: stats.mtimeMs,
      size: stats.size,
      content
    };
    cacheInstructionFile(filePath, entry);
    return entry;
  } catch {
    return discard();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // 关闭失败不影响已得到的结果
    }
  }
}

/** 显式清空 stat 门缓存：外部已声明「文件被动过」时不能继续信任任何旧内容。 */
export function clearInstructionFileCache(): void {
  instructionFileCache.clear();
}

/**
 * 解析全局指令文件状态与内容
 */
export function resolveGlobalInstructionFile(
  preference: GlobalFilePreference = 'auto',
  customDshHome?: string
): GlobalFileResolution {
  const dshHome = customDshHome ?? getDshHomeDir();
  const agentsPath = path.join(dshHome, 'AGENTS.md');
  const claudePath = path.join(dshHome, 'CLAUDE.md');

  const agentsExists = fs.existsSync(agentsPath);
  const claudeExists = fs.existsSync(claudePath);

  let targetPath = agentsPath;
  let alternatePath: string | undefined = claudePath;
  let activeFilename: 'AGENTS.md' | 'CLAUDE.md' = 'AGENTS.md';

  switch (preference as string) {
    case 'claude':
    case 'CLAUDE.md':
      targetPath = claudePath;
      alternatePath = agentsPath;
      activeFilename = 'CLAUDE.md';
      break;
    case 'agents':
    case 'AGENTS.md':
      targetPath = agentsPath;
      alternatePath = claudePath;
      activeFilename = 'AGENTS.md';
      break;
    case 'both':
    case 'auto':
    default:
      // 如果偏好为 auto：优先选择已存在的那个；若都存在，默认优先 CLAUDE.md 或 AGENTS.md
      if (claudeExists && !agentsExists) {
        targetPath = claudePath;
        alternatePath = agentsPath;
        activeFilename = 'CLAUDE.md';
      } else {
        targetPath = agentsPath;
        alternatePath = claudePath;
        activeFilename = 'AGENTS.md';
      }
      break;
  }

  const exists = fs.existsSync(targetPath);
  let content = '';
  let sizeBytes = 0;
  let lastModifiedMs = 0;
  let readable = true;

  if (exists) {
    const entry = readInstructionFile(targetPath);
    if (entry) {
      content = entry.content;
      sizeBytes = entry.size;
      lastModifiedMs = entry.mtimeMs;
    } else {
      // 三态：存在不等于可读。readInstructionFile 对超过上限、目录、不可读
      // 文件都返回 undefined；若在这里把 content 当空串交出去，编辑器会显示
      // 「空文件」，随后一次保存就把原文件静默覆盖。readable=false 是给界面
      // 与保存路径的显式信号，sizeBytes 尽力从 stat 取真实值而不是留 0。
      readable = false;
      try {
        const stats = fs.statSync(targetPath);
        sizeBytes = stats.size;
        lastModifiedMs = stats.mtimeMs;
      } catch {
        // stat 也失败：大小未知保持 0，readable=false 已足以阻止覆盖。
      }
    }
  }

  return {
    primaryPath: targetPath,
    alternatePath,
    activeFilename,
    exists,
    readable,
    content,
    sizeBytes,
    lastModifiedMs,
    contentHash: contentSha1(content)
  };
}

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
 * 目标文件此刻的真实状态；读取绕过指令缓存，必须看到其它窗口刚写入的内容。
 *
 * 同一 fd 完成 fstat 与最多 MAX_SOURCE_BYTES + 1 字节的有界读取，关闭
 * 「stat 后按路径重开被替换成超大文件/FIFO」的 TOCTOU 窗口；任何超限、
 * 非普通文件、读取失败或非法 UTF-8 都抛具名错误，由锁内调用点拒绝覆盖。
 * ENOENT 仍等价空基线，支持编辑器从空草稿首次创建文件。
 */
function readFreshTargetState(targetPath: string): {
  content: string;
  sizeBytes: number;
  lastModifiedMs: number;
} {
  const flags =
    process.platform === 'win32'
      ? 'r'
      : fs.constants.O_RDONLY | fs.constants.O_NONBLOCK;
  let fd: number;
  try {
    fd = fs.openSync(targetPath, flags);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      // 文件不存在等价于空基线：编辑器从空草稿新建文件正是这条路径。
      return { content: '', sizeBytes: 0, lastModifiedMs: 0 };
    }
    throw new Error(
      `target is not a readable instruction file: ${targetPath}: ${(err as Error).message}`
    );
  }
  try {
    let stats: fs.Stats;
    try {
      stats = fs.fstatSync(fd);
      if (!stats.isFile() || stats.size > MAX_SOURCE_BYTES) {
        // 存在但编辑器读不了：绝不能把它当「空文件」继续写。
        throw new Error(
          `target is not a readable instruction file (larger than ${MAX_SOURCE_BYTES} bytes or not a regular file): ${targetPath}`
        );
      }
    } catch (err) {
      if (
        err instanceof Error &&
        err.message.startsWith('target is not a readable instruction file')
      ) {
        throw err;
      }
      throw new Error(
        `target is not a readable instruction file: ${targetPath}: ${(err as Error).message}`
      );
    }

    // 同一 fd 有界读取：最多向内核要 MAX_SOURCE_BYTES + 1 字节，
    // 即使 fstat 后文件继续增长也不能把超限内容整份读入内存。
    const chunks: Buffer[] = [];
    let total = 0;
    let buffer = Buffer.allocUnsafe(Math.max(1, Math.min(stats.size, MAX_SOURCE_BYTES + 1)));
    try {
      while (total <= MAX_SOURCE_BYTES) {
        const want = Math.min(buffer.length, MAX_SOURCE_BYTES + 1 - total);
        const bytesRead = fs.readSync(fd, buffer, 0, want, null);
        if (bytesRead === 0) break;
        chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
        total += bytesRead;
        if (bytesRead < want) break;
        if (buffer.length < MAX_SOURCE_BYTES + 1) {
          buffer = Buffer.allocUnsafe(Math.min(buffer.length * 2, MAX_SOURCE_BYTES + 1));
        }
      }
    } catch (err) {
      throw new Error(
        `target is not a readable instruction file: ${targetPath}: ${(err as Error).message}`
      );
    }
    if (total > MAX_SOURCE_BYTES) {
      throw new Error(
        `target is not a readable instruction file (larger than ${MAX_SOURCE_BYTES} bytes or not a regular file): ${targetPath}`
      );
    }
    const raw = Buffer.concat(chunks, total);
    const content = raw.toString('utf-8');
    if (!Buffer.from(content, 'utf-8').equals(raw)) {
      throw new Error(`target is not a readable instruction file (invalid UTF-8): ${targetPath}`);
    }
    return { content, sizeBytes: total, lastModifiedMs: stats.mtimeMs };
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // 关闭失败不影响已判定结果
    }
  }
}

/**
 * Windows 上原子替换的瞬时干扰错误。
 *
 * 杀软、索引器或其它编辑器会短暂持有目标文件，rename 在这段时间报
 * EACCES/EBUSY/EPERM。官方 @deepseek-ai/dsh-atomic-write 的
 * renameAtomicTemp 正是只重试这三类，参数也照抄：
 * 20ms 起指数退避、上限 200ms、最多 8 次重试。
 */
const WINDOWS_TRANSIENT_RENAME_ERRORS: ReadonlySet<string> = new Set(['EACCES', 'EBUSY', 'EPERM']);
const WINDOWS_RENAME_RETRY_INITIAL_MS = 20;
const WINDOWS_RENAME_RETRY_MAX_MS = 200;
const WINDOWS_RENAME_RETRY_LIMIT = 8;

function isTransientWindowsRenameError(error: unknown): boolean {
  if (process.platform !== 'win32') return false;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && WINDOWS_TRANSIENT_RENAME_ERRORS.has(code);
}

/**
 * 替换目标文件；仅 Windows 的瞬时占用错误做有界指数退避重试，其余立即抛出。
 *
 * 等待走事件循环定时器而不是同步睡眠：宿主主线程不能被退避卡住。
 */
async function renameWithRetry(tempPath: string, targetPath: string): Promise<void> {
  let delay = WINDOWS_RENAME_RETRY_INITIAL_MS;
  for (let retries = 0; ; retries += 1) {
    try {
      fs.renameSync(tempPath, targetPath);
      return;
    } catch (error) {
      if (!isTransientWindowsRenameError(error)) throw error;
      if (retries >= WINDOWS_RENAME_RETRY_LIMIT) throw error;
    }
    await sleep(delay);
    delay = Math.min(delay * 2, WINDOWS_RENAME_RETRY_MAX_MS);
  }
}

/**
 * 全局指令文件保存锁。
 *
 * baseHash 预检与 rename 是两个独立的系统调用：两个进程可以同时通过预检、
 * 各自写临时文件并 rename，后 rename 者静默覆盖前者，而双方都返回 ok:true
 * （丢失一次写入）。把「读盘比对 → 写临时文件 → 回读校验 → rename」整段放进
 * 同一临界区后，后进入者一定在看到前者的新内容之后才做预检，从而得到
 * conflict 而不是假成功。
 *
 * 锁文件是 <目标>.lock：openSync(..., 'wx') 原子创建，内容是持有者
 * 「PID-时间戳-随机串」。等待者有界指数退避；持有者崩溃留下的锁按 PID
 * （进程已死）或 mtime（内容无法解析且足够旧）回收。回收采用官方
 * dsh-atomic-write 的 claim 思路：按完整锁记录哈希独占创建 claim 文件，在
 * claim 保护下复读 lockPath 并核对仍是同一记录且仍陈旧，才 unlink 旧锁；
 * 获取锁写 token 关闭句柄后再回读确认仍等于自己的 token 才进入临界区。
 */
const GLOBAL_FILE_LOCK_RETRY_INITIAL_MS = 10;
const GLOBAL_FILE_LOCK_RETRY_MAX_MS = 100;
const GLOBAL_FILE_LOCK_TIMEOUT_MS = 10_000;
const GLOBAL_FILE_LOCK_STALE_MS = 30_000;

interface GlobalFileLockHandle {
  release(): void;
}

/** PID 对应的进程是否仍存在；EPERM 表示存在但无权发信号，按存活处理。 */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** stat 结果里人能读懂的类型名，用于锁路径形状异常的报错。 */
function describeLockPathType(stats: fs.Stats): string {
  if (stats.isDirectory()) return 'directory';
  if (stats.isFIFO()) return 'FIFO';
  if (stats.isSocket()) return 'socket';
  if (stats.isCharacterDevice()) return 'character device';
  if (stats.isBlockDevice()) return 'block device';
  return 'non-regular file';
}

/** 从锁记录开头解析持有者 PID；非正整数视为无法解析。 */
function parseLockOwnerPid(record: string): number | undefined {
  const parsed = Number.parseInt(record.trim(), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * 尝试回收持有者已死的锁；返回 true 表示可立即重试获取。
 *
 * 观察「锁记录陈旧」与删除锁不是同一个原子动作：若直接 rename/unlink，
 * 延迟的回收者可能把另一个进程刚创建的新活锁当旧锁移走，导致双方同时进入
 * 临界区并双成功丢更新。这里先按完整记录哈希建立独占 claim（wx），再在保护
 * 下复读并核对记录相等且仍陈旧，任何不相等或已不陈旧都立即放弃。
 *
 * ponytail: 回收进程崩溃会遗留 `.takeover-<哈希>` claim，与官方实现一致不自动
 * 回收；若未来需要更强自愈，再按 pid/mtime 清理遗留 claim。
 */
function reclaimStaleLock(lockPath: string): boolean {
  let stats: fs.Stats;
  try {
    stats = fs.statSync(lockPath);
  } catch {
    // stat 失败不等于锁已消失：路径本身可能存在但解析不到目标（悬空符号链接、
    // 无权限的中间目录等）。POSIX 上 openSync(..., 'wx') 对悬空符号链接永远报
    // EEXIST、stat 永远报 ENOENT，若在这里无条件返回 true，外层就会在没有 sleep
    // 的 continue 里同步空转，10 秒超时也永远走不到，整个进程无响应。
    // 只有 lstat 也报 ENOENT 才说明锁真的不存在；lstat 成功说明路径存在，
    // 属于无法安全回收的形状，直接报错交给调用方。
    try {
      fs.lstatSync(lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true; // 锁已消失
      throw new Error(
        `cannot inspect global instruction file lock ${lockPath}: ${(error as Error).message}`
      );
    }
    throw new Error(
      `global instruction file lock path exists but cannot be resolved (dangling symlink or unreadable target): ${lockPath}`
    );
  }

  // 同名目录等非普通文件不是锁：绝不能进入 rename/unlink，否则会把用户的
  // 路径静默改名，再留下一个删不掉的 .stale-* 残骸。
  if (!stats.isFile()) {
    throw new Error(
      `global instruction file lock path is a ${describeLockPathType(stats)}, not a regular file: ${lockPath}`
    );
  }

  // 锁内容形如 "12345-169...-abcd"，开头就是持有者 PID；完整原文参与 claim 哈希。
  let record: string;
  try {
    record = fs.readFileSync(lockPath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw new Error(
      `cannot reclaim stale global instruction file lock ${lockPath}: ${(error as Error).message}`
    );
  }
  const ownerPid = parseLockOwnerPid(record);
  const ageMs = Date.now() - stats.mtimeMs;
  const ownerDead = ownerPid !== undefined && !isProcessAlive(ownerPid);
  const abandoned = ownerPid === undefined && ageMs >= GLOBAL_FILE_LOCK_STALE_MS;
  if (!ownerDead && !abandoned) return false;

  const claimPath = `${lockPath}.takeover-${createHash('sha256')
    .update(record, 'utf-8')
    .digest('hex')
    .slice(0, 16)}`;
  try {
    fs.writeFileSync(claimPath, `${process.pid}\n`, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // 同一记录的回收已被别的等待者 claim：让外层按退避重试，不重复删除。
    if (code === 'EEXIST' || code === 'EPERM') return false;
    throw new Error(
      `cannot reclaim stale global instruction file lock ${lockPath}: ${(error as Error).message}`
    );
  }
  try {
    // claim 保护下复读：只有 lockPath 仍是观察到的那条记录，才允许删除。
    let current: string;
    try {
      current = fs.readFileSync(lockPath, 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      throw new Error(
        `cannot reclaim stale global instruction file lock ${lockPath}: ${(error as Error).message}`
      );
    }
    if (current !== record) return false;
    if (ownerPid !== undefined) {
      // 复读后重新确认持有者仍已退出：PID 存活则绝不删除。
      if (isProcessAlive(ownerPid)) return false;
    } else {
      // 内容无法解析时按重新 stat 的年龄复核，避免拿过期的旧 stat 误删新锁。
      let fresh: fs.Stats;
      try {
        fresh = fs.statSync(lockPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
        throw new Error(
          `cannot inspect global instruction file lock ${lockPath}: ${(error as Error).message}`
        );
      }
      if (Date.now() - fresh.mtimeMs < GLOBAL_FILE_LOCK_STALE_MS) return false;
    }
    try {
      fs.unlinkSync(lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      throw new Error(
        `cannot reclaim stale global instruction file lock ${lockPath}: ${(error as Error).message}`
      );
    }
    return true;
  } finally {
    try {
      fs.unlinkSync(claimPath);
    } catch {
      // 清理本次 claim 失败不掩盖主结果；崩溃遗留按注释的已知天花板处理
    }
  }
}

/**
 * 获取 targetPath 的独占锁；超时抛错。调用方必须在 finally 里 release。
 *
 * 退避等待走异步定时器，避免活锁超时期间冻结宿主事件循环；内部锁文件读写仍是
 * 短临界区同步 I/O（≤1 MiB，且保留测试对 fs.*Sync 的 mock 能力）。
 */
async function acquireGlobalFileLock(targetPath: string): Promise<GlobalFileLockHandle> {
  const lockPath = `${targetPath}.lock`;
  const startedAt = Date.now();
  let delay = GLOBAL_FILE_LOCK_RETRY_INITIAL_MS;

  for (;;) {
    let fd: number | undefined;
    try {
      fd = fs.openSync(lockPath, 'wx');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }

    if (fd !== undefined) {
      const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      try {
        fs.writeFileSync(fd, token, 'utf-8');
      } catch (error) {
        // 写入持有者信息失败（如磁盘满）：不能留下空锁让后续保存等到 mtime 阈值，
        // 先关闭句柄（Windows 上打开中的文件删不掉）再尽力删除，最后抛原始错误。
        try {
          fs.closeSync(fd);
        } catch {
          // 关闭失败不掩盖原始错误
        }
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // 清理失败不掩盖原始错误
        }
        throw error;
      }
      try {
        fs.closeSync(fd);
      } catch (error) {
        // 关闭句柄失败：fd 可能已释放也可能没有。锁内容以本进程（存活）PID
        // 开头，陈旧锁判定永远不会回收它；不清理的话，本进程后续每次保存都
        // 要等满超时才失败。先尽力删除锁文件（Windows 上 fd 未关时删不掉），
        // 再把原始错误抛出去，不吞掉。
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // 尽力而为：清理失败不掩盖原始错误
        }
        throw error;
      }
      // 写完 token 并关闭句柄后回读复核：创建窗口内锁若被误回收/替换，
      // 这里必须发现并放弃本次句柄，否则会在没有锁的情况下进入临界区。
      let ownsToken = false;
      try {
        ownsToken = fs.readFileSync(lockPath, 'utf-8') === token;
      } catch {
        ownsToken = false;
      }
      if (!ownsToken) continue;
      let released = false;
      return {
        release(): void {
          if (released) return;
          released = true;
          try {
            // 只删自己的锁：若已被判定过期并回收、新持有者重建了同名锁，
            // 无脑 unlink 会删掉别人的锁。
            if (fs.readFileSync(lockPath, 'utf-8') === token) fs.unlinkSync(lockPath);
          } catch {
            // 锁已不存在：释放是幂等的
          }
        }
      };
    }

    // 超时判定必须在回收之前：回收路径一旦意外地反复返回 true（例如锁路径
    // 是某种 stat 成功、rename 又永远失败的形状），下面的 continue 就是没有
    // sleep 的同步忙循环。先判超时保证任何循环都有界。
    if (Date.now() - startedAt >= GLOBAL_FILE_LOCK_TIMEOUT_MS) {
      throw new Error(
        `timed out after ${GLOBAL_FILE_LOCK_TIMEOUT_MS}ms waiting for the global instruction file lock: ${lockPath}`
      );
    }
    if (reclaimStaleLock(lockPath)) continue;
    await sleep(delay);
    delay = Math.min(delay * 2, GLOBAL_FILE_LOCK_RETRY_MAX_MS);
  }
}

/**
 * 原子落盘保存全局指令文件
 *
 * 在 <目标>.lock 独占锁内：重读磁盘校验 baseHash，写带随机后缀的隐藏临时文件，
 * 回读校验后原子 renameSync 替换目标文件。锁保证预检与替换是同一个原子动作；
 * 等待走异步定时器。取得锁后的保存尝试无论成功、冲突或抛错，都在 finally 统一
 * 失效指令文件缓存（先清缓存再释放锁），避免粗粒度 mtime 盘读回旧内容。
 */
export async function saveGlobalInstructionFile(
  filename: 'AGENTS.md' | 'CLAUDE.md',
  content: string,
  customDshHome?: string,
  options?: SaveGlobalFileOptions
): Promise<SaveGlobalFileResult> {
  if (typeof content !== 'string') {
    throw new Error('saveGlobalInstructionFile requires a string "content" parameter');
  }

  // 与 remote.ts 的 RPC 白名单同判据：领域层也必须是拒绝而不是兜底。
  // 旧实现把任何非 CLAUDE.md 的值静默改写成 AGENTS.md，大小写笔误
  // （claude.md）会悄悄覆盖另一份全局指令，用户却以为改的是自己指定的那份。
  if (filename !== 'AGENTS.md' && filename !== 'CLAUDE.md') {
    throw new Error(
      `saveGlobalInstructionFile requires "filename" to be "AGENTS.md" or "CLAUDE.md"; received ${JSON.stringify(filename)}`
    );
  }

  // 与读取侧同源的大小上限：超过 MAX_SOURCE_BYTES 的文件 readInstructionFile
  // 会整份跳过。领域层若放行，直调就能写出插件自己永远读不回的文件，与锁内
  // 「拒绝覆盖不可读目标」的防御目标自相矛盾。RPC 层（remote.ts）只是快速失败，
  // 这里才是所有调用方共用的最终防线。
  if (Buffer.byteLength(content, 'utf-8') > MAX_SOURCE_BYTES) {
    throw new Error(
      `saveGlobalInstructionFile refuses content larger than ${MAX_SOURCE_BYTES} bytes; edit the file on disk instead`
    );
  }

  const dshHome = customDshHome ?? getDshHomeDir();

  const targetPath = path.join(dshHome, filename);

  // 锁文件必须落在目标同目录，所以先建目录。
  if (!fs.existsSync(dshHome)) {
    fs.mkdirSync(dshHome, { recursive: true });
  }

  // 目标可能是符号链接（dotfiles 的常见做法）：rename 会替换链接本身而不是
  // 写穿到目标，第一次保存就静默破坏用户的链接。锁、baseHash 预检、临时文件与
  // rename 全部落到 realpath 解析出的真实目标上；返回值仍报用户可见的 targetPath。
  const realTarget = resolveWriteTarget(targetPath);

  const lock = await acquireGlobalFileLock(realTarget);
  try {
    const saved = await writeGlobalInstructionFileLocked(realTarget, content, options);
    return { ...saved, path: targetPath };
  } finally {
    clearInstructionFileCache();
    lock.release();
  }
}

/** 解析链接后的真实写入目标；路径不存在时退回「真实父目录 + 原文件名」。 */
function resolveWriteTarget(targetPath: string): string {
  return (
    tryRealPath(targetPath) ??
    path.join(
      tryRealPath(path.dirname(targetPath)) ?? path.dirname(targetPath),
      path.basename(targetPath)
    )
  );
}

/**
 * 临界区内的真实落盘动作；调用方必须已持有 targetPath 的独占锁。
 *
 * 提交边界是 renameWithRetry 成功返回：此前失败清理本次临时文件并包装为保存失败；
 * 提交后的 stat 只用于采集返回元数据，失败不得改变「已成功落盘」的事实。
 */
async function writeGlobalInstructionFileLocked(
  targetPath: string,
  content: string,
  options?: SaveGlobalFileOptions
): Promise<SaveGlobalFileResult> {
  // 锁内无条件重验目标可覆盖性：RPC 适配器的预检只做快速失败，不是唯一防线；
  // 不带 baseHash 的领域层直调或旧客户端也必须通过类型/大小/可读性校验。
  const current = readFreshTargetState(targetPath);
  // 陈旧写入预检：编辑器拿着加载时的内容指纹来保存，若磁盘已不同，说明
  // 另一个窗口改过它。此时直接拒绝，磁盘保持对方版本，用户的草稿留在编辑器里。
  // 必须在锁内重新执行：锁外读到的结果在拿到锁之前可能已经过期。
  if (options?.baseHash !== undefined && contentSha1(current.content) !== options.baseHash) {
    return {
      ok: false,
      conflict: true,
      path: targetPath,
      sizeBytes: current.sizeBytes,
      lastModifiedMs: current.lastModifiedMs
    };
  }

  const tempPath = path.join(
    path.dirname(targetPath),
    `.${path.basename(targetPath)}.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );

  try {
    // 临时文件最终 rename 成目标文件，权限位随 inode 一起过去。目标已存在时
    // 沿用它的 mode（保存不该偷偷放宽或收紧用户文件的读权限）；首次创建用
    // 0o600，因为全局指令可能含用户私有内容，宁可收紧不可放宽。
    let targetMode = 0o600;
    try {
      targetMode = fs.statSync(targetPath).mode & 0o777;
    } catch {
      // 目标不存在：保持 0o600
    }
    // flag 'wx'：独占创建。临时名带随机后缀，正常情况下必然不存在；
    // 万一撞名（或被人预先埋了同名文件/符号链接），宁可报错也不能截断它。
    fs.writeFileSync(tempPath, content, { encoding: 'utf-8', mode: targetMode, flag: 'wx' });
    // writeFileSync 的 mode 会被 umask 削减，chmod 才能精确还原目标权限位。
    // Windows 上 chmod 只影响只读位，失败或不精确都属预期，不阻断保存。
    try {
      fs.chmodSync(tempPath, targetMode);
    } catch {
      // 权限位还原失败不阻断保存
    }

    // 回读校验：rename 成功只证明「换了个文件」，不证明「换上去的内容完整」。
    // 配额不足、异常盘、被安全软件截断时都可能写出半截文件，而 statSync 只看
    // size。这里做逐字节全量比较：等长中部损坏也必须报错（只比长度与首尾
    // 64 字符会漏掉它）。内容已在内存，全量比较不增加 I/O 成本。
    //
    // 校验必须发生在 rename 之前、针对临时文件：一旦先 rename，失败时目标文件
    // 已被半截内容覆盖且无备份，用户原内容就丢了。校验不通过直接抛错，
    // 目标文件保持原样。
    const persisted = fs.readFileSync(tempPath);
    const expected = Buffer.from(content, 'utf-8');
    if (!persisted.equals(expected)) {
      throw new Error(
        `write verification failed: persisted content mismatch (expected ${expected.byteLength} bytes)`
      );
    }

    await renameWithRetry(tempPath, targetPath);
  } catch (err) {
    // EEXIST 是唯一「这个临时路径不是本次创建的」的失败：独占创建被拒说明
    // 那里预先存在别人的文件或符号链接（:755-756 的承诺）。此时绝不能 unlink，
    // 否则保存失败还会顺手删掉用户的东西。其余失败（打开成功后写入中途、
    // 回读校验、rename）留下的都是本次创建的临时文件，必须清理。
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EEXIST' && fs.existsSync(tempPath)) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // 临时文件清理失败不影响主流程
      }
    }
    throw new Error(`Failed to save global instruction file: ${(err as Error).message}`);
  }

  // rename 已成功即提交完成：提交后元数据采集只 best-effort。
  let stats: fs.Stats | undefined;
  try {
    stats = fs.statSync(targetPath);
  } catch {
    stats = undefined;
  }
  return {
    ok: true,
    path: targetPath,
    sizeBytes: stats ? stats.size : Buffer.byteLength(content, 'utf-8'),
    lastModifiedMs: stats ? stats.mtimeMs : 0
  };
}

/**
 * 解析路径的真实拼写；路径不存在或不可解析时返回 undefined。
 *
 * 家目录与项目包含关系都必须看真实路径：HOME/USERPROFILE 本身可能是
 * junction 或符号链接，调用方拿到的也可能是链接的任一拼写。
 */
function tryRealPath(target: string): string | undefined {
  try {
    return fs.realpathSync(target);
  } catch {
    return undefined;
  }
}

/**
 * 判断 dir 是否就是用户家目录。
 *
 * 先对两侧取真实路径再比较：Windows 路径大小写不敏感（`C:\Users\X` 与
 * `c:\users\x` 是同一个目录），junction / 符号链接 HOME 又会让同一目录出现
 * 两种拼写，纯字符串或纯词法比较都会漏判，家目录里的 .dsh / package.json
 * 标记就会被当成项目标志，~/CLAUDE.md 也会被当作项目指令加载。
 * realpath 失败时回退 path.resolve 的原值；path.relative 在 win32 上按
 * 大小写不敏感比较，返回空串即代表同一目录；darwin 的默认文件系统同样
 * 大小写不敏感，额外统一转小写；其余 POSIX 平台保持精确比较。
 */
function isHomeDirectory(dir: string): boolean {
  const rawHome = os.homedir();
  const home = tryRealPath(rawHome) ?? path.resolve(rawHome);
  const candidate = tryRealPath(dir) ?? path.resolve(dir);
  const normalize = (value: string): string =>
    process.platform === 'darwin' ? value.toLowerCase() : value;
  return path.relative(normalize(candidate), normalize(home)) === '';
}

/**
 * child 是否是 parent 的严格后代（不含自身）。
 *
 * path.relative 返回空串表示同一目录；以「..」完整路径段开头或绝对路径表示
 * 不在其下。不能只判 startsWith('..')：那会把名为 "..foo" 的合法目录误判成
 * 非后代（本仓已有对应回归测试）。
 */
function isStrictDescendant(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return (
    rel.length > 0 &&
    rel !== '..' &&
    !rel.startsWith(`..${path.sep}`) &&
    !rel.startsWith('../') &&
    !path.isAbsolute(rel)
  );
}

/**
 * candidate 的真实路径是否仍位于 root 之内（含 root 自身）。
 *
 * 项目里的指令文件可能是符号链接，所在的整条目录也可能是 junction：
 * 只比较路径拼写（甚至只检查末段是否链接）都不够。两侧都先 realpathSync
 * 再比较；任一侧解析失败（不存在、无权限）一律视为不满足——宁可漏读一份
 * 指令，也绝不把项目外的任意可读文件注入模型上下文。
 */
function realPathWithin(root: string, candidate: string): boolean {
  const realRoot = tryRealPath(root);
  const realCandidate = tryRealPath(candidate);
  if (realRoot === undefined || realCandidate === undefined) return false;
  const rel = path.relative(realRoot, realCandidate);
  return (
    rel === '' ||
    (rel !== '..' &&
      !rel.startsWith(`..${path.sep}`) &&
      !rel.startsWith('../') &&
      !path.isAbsolute(rel))
  );
}

/**
 * 寻找工作区或项目根目录（向上探测 .git，对齐官方默认 projectRootMarkers）
 *
 * 返回 undefined 表示「没有项目根」：家目录永远不是项目根，从家目录启动时
 * 必须明确宣告无根，调用方据此跳过项目与子目录扫描。绝不能返回家目录的
 * 上一级冒充项目根，否则 /home/AGENTS.md 或 C:\Users\AGENTS.md 会被当成
 * 项目指令注入。
 */
export function findProjectRoot(startDir: string): string | undefined {
  let current = path.resolve(startDir);
  const root = path.parse(current).root;

  while (current && current !== root) {
    // 探测到 home 层就停，且 home 自身与更高层都不参与标志判定：
    // 家目录里的 .dsh、package.json 只是家目录配置，认下来会让所有
    // 无项目标志的子目录都被归到 home，进而误加载 ~/CLAUDE.md。
    if (isHomeDirectory(current)) break;
    // 官方默认项目根标记只有 .git（DEFAULT_PROJECT_ROOT_MARKERS = ['.git']）：
    // 子包 package.json 或家目录配置风格的 .dsh 都不能截停向上寻找仓库根，
    // 否则 monorepo 子包会被误当项目根、漏掉仓库根 AGENTS.md 或套错层级策略。
    // 已知边界：尚未读取宿主 resolved 的自定义 projectRootMarkers。
    if (fs.existsSync(path.join(current, '.git'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  // 兜底：找不到项目标志时退回起点；但起点落在 home 时宣告无项目根，
  // 而不是返回 home 的上一级（那会把 home 的父目录当成项目根扫描）。
  const fallback = path.resolve(startDir);
  return isHomeDirectory(fallback) ? undefined : fallback;
}

/**
 * 对齐官方 escapeProjectDisplayPath（agent-instructions/src/render.ts:234-239）：
 * 相对路径首段为保留作用域名 user-global/agents-global、以分隔符开头或盘符形态时，
 * 加 `.${path.sep}` 前缀避免被读成全局作用域或绝对路径；普通路径沿用正斜杠输出。
 */
function escapeProjectDisplayPath(normalizedRoot: string, filePath: string): string {
  const nativeRel = path.relative(normalizedRoot, filePath);
  const firstSegment = nativeRel.split(/[\\/]/)[0] ?? '';
  if (
    firstSegment === 'user-global' ||
    firstSegment === 'agents-global' ||
    nativeRel.startsWith('/') ||
    nativeRel.startsWith('\\') ||
    /^[A-Za-z]:/.test(nativeRel)
  ) {
    return `.${path.sep}${nativeRel}`;
  }
  return nativeRel.replace(/\\/g, '/');
}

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
export function engineInjectedGlobalFilenames(
  preference: GlobalFilePreference = 'auto',
  customDshHome?: string,
  globalPolicy?: FilePolicyConfig
): Array<'AGENTS.md' | 'CLAUDE.md'> {
  // 与 processFileWithPolicy 完全一致的两条剔除条件：
  // - disabled：整层剔除；
  // - truncate 且预算非正：truncateUtf8Safe 对 maxBytes <= 0 返回空文本，
  //   渲染层随后按 trim 过滤掉，等于整层剔除。
  if (
    globalPolicy !== undefined &&
    (globalPolicy.mode === 'disabled' ||
      (globalPolicy.mode === 'truncate' && (globalPolicy.maxBytes ?? 65536) <= 0))
  ) {
    return [];
  }

  const dshHome = customDshHome ?? getDshHomeDir();
  const agentsGlobal = path.join(dshHome, 'AGENTS.md');
  const claudeGlobal = path.join(dshHome, 'CLAUDE.md');

  if (preference === 'both') {
    const found: Array<'AGENTS.md' | 'CLAUDE.md'> = [];
    // 与单份分支、渲染层（renderGranularInstructionSet 用 trim 过滤空内容）
    // 同口径：存在不等于会被注入，必须可读且内容非空。只判 existsSync 会把
    // 空文件或不可读文件标成「已注入」，与模型实际收到的内容相反。
    for (const [filename, filePath] of [
      ['AGENTS.md', agentsGlobal],
      ['CLAUDE.md', claudeGlobal]
    ] as const) {
      const entry = readInstructionFile(filePath);
      if (entry && entry.content.trim().length > 0) found.push(filename);
    }
    return found;
  }

  // 非 both：与 resolveGlobalInstructionFile 同口径（单份，且要求内容非空才注入）
  const globalInfo = resolveGlobalInstructionFile(preference, dshHome);
  if (!globalInfo.exists || globalInfo.content.trim().length === 0) return [];
  return [globalInfo.activeFilename];
}

/**
 * 扫描并搜集从全局到项目的所有指令文件列表
 *
 * @param extraDisplayPaths 官方 changes 账本点名的额外路径（项目根相对或绝对）。
 *   官方会对 touchedPath 取 cwd 之下的后代目录一并发现（state.ts:322-323 的
 *   descendantDirsBetween），本插件必须拿到同一份清单，否则后代指令被整条丢弃。
 * @param inactiveDisplayPaths 可选出参：候选存在但内容为空/不可读而被跳过的 displayPath，
 *   供 delta 区分「已知非活跃（应轻量作废）」与「完全未解析（应回退全量）」。
 */
export function discoverInstructionFiles(
  workspaceDir: string,
  preference: GlobalFilePreference = 'auto',
  customDshHome?: string,
  customAgentsHome?: string,
  extraDisplayPaths?: string[],
  inactiveDisplayPaths?: Set<string>
): InstructionFileItem[] {
  const result: InstructionFileItem[] = [];
  // 全局根先收集、后统一 push：这样一来 ~/.agents 的去重要和 ~/.dsh 那份比较，
  // 而官方语义正是「dsh home 那份优先，内容相同则不重复渲染」。
  const globalItems: InstructionFileItem[] = [];

  // 跨分类按绝对路径去重：DSH_HOME 可能就等于项目根，同一份 AGENTS.md 会在
  // global 与 project 两段各注入一次。官方发现逻辑用 instructionFileKey 的
  // seen 集合去重，这里同样维护一份：键取 realpath（解析失败回退 resolve，
  // win32 统一小写）。
  const seenInstructionPaths = new Set<string>();
  const markInstructionPath = (filePath: string): boolean => {
    const resolved = tryRealPath(filePath) ?? path.resolve(filePath);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seenInstructionPaths.has(key)) return false;
    seenInstructionPaths.add(key);
    return true;
  };

  // 1. 全局文件扫描——根一：~/.dsh
  const dshHome = customDshHome ?? getDshHomeDir();
  const dshDisplay = dshHomeDisplay(dshHome);
  const agentsGlobal = path.join(dshHome, 'AGENTS.md');
  const claudeGlobal = path.join(dshHome, 'CLAUDE.md');

  if (preference === 'both') {
    // 读取必须包 try/catch：文件存在但不可读（被编辑器/杀软占用、或该路径
    // 实际是个目录 EISDIR）时，异常会冒泡出 discoverInstructionFiles →
    // handlePreStep → agent/pre-step，让该会话每一步都失败。兄弟分支都做了保护。
    // 份数判定走 engineInjectedGlobalFilenames 唯一出口，编辑器侧与这里同源。
    const injected = engineInjectedGlobalFilenames('both', dshHome);
    for (const [filename, filePath] of [
      ['AGENTS.md', agentsGlobal],
      ['CLAUDE.md', claudeGlobal]
    ] as const) {
      if (!injected.includes(filename)) {
        if (fs.existsSync(filePath)) inactiveDisplayPaths?.add(`${dshDisplay}/${filename}`);
        continue;
      }
      try {
        const content = readInstructionFile(filePath)?.content;
        if (content === undefined) {
          // 读不到就跳过这一份，不影响其余发现
          inactiveDisplayPaths?.add(`${dshDisplay}/${filename}`);
          continue;
        }
        if (!markInstructionPath(filePath)) continue; // 跨分类同一路径只注入一次
        globalItems.push({
          path: filePath,
          displayPath: `${dshDisplay}/${filename}`,
          category: 'global',
          content
        });
      } catch {
        // 读不到就跳过这一份，不影响其余发现
        inactiveDisplayPaths?.add(`${dshDisplay}/${filename}`);
      }
    }
  } else {
    const globalInfo = resolveGlobalInstructionFile(preference, dshHome);
    if (globalInfo.exists) {
      if (globalInfo.content.trim().length > 0 && markInstructionPath(globalInfo.primaryPath)) {
        globalItems.push({
          path: globalInfo.primaryPath,
          displayPath: `${dshDisplay}/${globalInfo.activeFilename}`,
          category: 'global',
          content: globalInfo.content
        });
      } else if (globalInfo.content.trim().length === 0) {
        inactiveDisplayPaths?.add(`${dshDisplay}/${globalInfo.activeFilename}`);
      }
    }
  }

  // 1b. 全局文件扫描——根二：~/.agents（官方固定读 AGENTS.md，无 CLAUDE.md 变体）
  const agentsHome = customAgentsHome ?? getAgentsHomeDir();
  const agentsDisplay = agentsHomeDisplay(agentsHome);
  const agentsShared = path.join(agentsHome, 'AGENTS.md');
  if (fs.existsSync(agentsShared)) {
    try {
      const content = readInstructionFile(agentsShared)?.content ?? '';
      // 与官方 candidate-group 语义对齐：与 ~/.dsh 那份 trim 后相同则只保留前者
      const duplicated = globalItems.some((g) => g.content.trim() === content.trim());
      if (content.trim().length === 0) {
        inactiveDisplayPaths?.add(`${agentsDisplay}/AGENTS.md`);
      } else if (!duplicated && markInstructionPath(agentsShared)) {
        globalItems.push({
          path: agentsShared,
          displayPath: `${agentsDisplay}/AGENTS.md`,
          category: 'global',
          content
        });
      }
    } catch {
      // 读取失败则跳过这个根，不影响其余发现
      inactiveDisplayPaths?.add(`${agentsDisplay}/AGENTS.md`);
    }
  }

  result.push(...globalItems);

  // 2. 项目与工作区扫描
  const projectRoot = findProjectRoot(workspaceDir);
  // 从家目录启动：没有项目根，只保留 ~/.dsh 与 ~/.agents 两个全局根。
  // 若继续拿家目录的上一级当根扫描，/home/AGENTS.md 或 C:\Users\AGENTS.md
  // 会被当成项目指令注入，与家目录边界隔离的意图正好相反。
  if (projectRoot === undefined) return result;
  const candidates: Array<{ name: string; category: InstructionFileCategory; isProjectRoot: boolean }> = [
    { name: 'AGENTS.md', category: 'project-agents', isProjectRoot: true },
    { name: 'CLAUDE.md', category: 'project-claude', isProjectRoot: true },
    { name: 'AGENTS.local.md', category: 'project-agents', isProjectRoot: true },
    { name: 'CLAUDE.local.md', category: 'project-claude', isProjectRoot: true }
  ];

  // 项目根目录文件
  // 同目录内容去重：官方 state.ts 的 candidate-group 语义是「同一目录内 trim 后
  // 内容相同的候选只保留先出现的一份」。官方默认候选顺序见
  // deepseek-harness/packages/context/agent-instructions/src/config.ts:12-13：
  // base 组 AGENTS.md、CLAUDE.md 在前，local 组 AGENTS.local.md、CLAUDE.local.md
  // 随后（files.ts:430 按组依次展开），本插件的 candidates 与之逐项对齐。
  // 不去重时同内容的 AGENTS.md 与 CLAUDE.md 会被渲染两次，每一步重复注入。
  // 四层各有独立策略：同目录同内容只允许在「同一 category（同一策略层）」内折叠；
  // 跨 project-agents / project-claude 在发现期互吞会让被禁用或预算不同的另一份
  // 候选根本没有机会进入渲染层。渲染层会再做同目录 + 同有效策略的内容折叠。
  const rootSeenTrimmed = new Map<InstructionFileCategory, Set<string>>();
  for (const item of candidates) {
    const filePath = path.join(projectRoot, item.name);
    // 项目外内容绝不注入：候选文件可能是符号链接，或所在的整条目录是 junction。
    if (fs.existsSync(filePath) && realPathWithin(projectRoot, filePath)) {
      try {
        const content = readInstructionFile(filePath)?.content ?? '';
        const trimmed = content.trim();
        if (trimmed.length === 0) {
          inactiveDisplayPaths?.add(item.name);
        } else {
          const seenByCategory = rootSeenTrimmed.get(item.category) ?? new Set<string>();
          if (seenByCategory.has(trimmed)) continue;
          seenByCategory.add(trimmed);
          rootSeenTrimmed.set(item.category, seenByCategory);
          if (!markInstructionPath(filePath)) continue;
          result.push({
            path: filePath,
            displayPath: item.name,
            category: item.category,
            content
          });
        }
      } catch {
        // 读取跳过
        inactiveDisplayPaths?.add(item.name);
      }
    }
  }

  // 子目录扫描：projectRoot → cwd 的每一层（对齐官方 ancestorChain），
  // 外加官方 changes 账本点名的 cwd 之下目录（对齐官方 descendantDirsBetween）。
  const normalizedRoot = path.resolve(projectRoot);
  const normalizedCwd = path.resolve(workspaceDir);
  const isDescendant = isStrictDescendant(normalizedRoot, normalizedCwd);
  // 待扫描目录：顺序即渲染顺序，用路径集合去重（Windows 大小写不敏感）。
  const subdirs: string[] = [];
  const seenDirs = new Set<string>();
  const pushSubdir = (dir: string): void => {
    const resolved = path.resolve(dir);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seenDirs.has(key)) return;
    seenDirs.add(key);
    subdirs.push(resolved);
  };
  // 家目录本身不算任何项目的子目录：从家目录启动会命中兜底返回的
  // 「家目录的上一级」，若不排除，~/CLAUDE.md（全局环境记忆）会被当作
  // 子目录指令重新注入。比较必须走 isHomeDirectory：Windows 上路径
  // 大小写不敏感，字符串全等会让大小写变体绕过这条排除。
  if (isDescendant && !isHomeDirectory(normalizedCwd)) {
    // 从 cwd 向上收集到 root 的前一层，再反转成 root→cwd 的宽泛→具体顺序。
    // 用 path.relative 判断「是否已到达 root」而不是字符串全等：Windows 上
    // 路径大小写不敏感（path.relative('C:\\Proj','c:\\proj\\sub') 返回 'sub'），
    // 用全等比较会在大小写不一致时一路爬到盘符才停。
    const chain: string[] = [];
    let current = normalizedCwd;
    while (path.relative(normalizedRoot, current) !== '') {
      chain.push(current);
      const parent = path.dirname(current);
      if (parent === current) break; // 防御：路径异常时不死循环
      current = parent;
    }
    chain.reverse();

    // 项目根那一层已在上面扫过，这里从真正的中间层开始。
    for (const dir of chain) {
      if (dir === normalizedRoot) continue;
      pushSubdir(dir);
    }
  }
  // 官方对每个 touchedPath 都会把 cwd 与它之间的后代目录纳入发现
  // （state.ts:322-323 的 descendantDirsBetween：以 cwd 为界，返回
  // ancestorChain(cwd, targetDir).slice(1)）。所以这里必须收整条祖先链，
  // 只收叶子会漏掉中间层（变更点名 packages/b/c 时 packages/b/AGENTS.md
  // 完全收不到）。项目根与 cwd 之外的目录一律不收，与官方一致。
  for (const displayPath of extraDisplayPaths ?? []) {
    if (typeof displayPath !== 'string' || displayPath.length === 0) continue;
    const absolute = path.isAbsolute(displayPath)
      ? path.resolve(displayPath)
      : path.resolve(normalizedRoot, displayPath);
    const dir = path.dirname(absolute);
    if (!isStrictDescendant(normalizedCwd, dir)) continue;
    if (!isStrictDescendant(normalizedRoot, dir)) continue;
    // 从 cwd 到 dir 的整条链，宽泛到具体。
    const chain: string[] = [];
    let current = dir;
    while (path.relative(normalizedCwd, current) !== '') {
      chain.push(current);
      const parent = path.dirname(current);
      if (parent === current) break; // 防御：路径异常时不死循环
      current = parent;
    }
    chain.reverse();
    for (const candidateDir of chain) {
      if (isHomeDirectory(candidateDir)) continue;
      pushSubdir(candidateDir);
    }
  }

  // 复用 candidates 的四个文件名（含 .local 变体），与官方候选链完全对齐。
  for (const dir of subdirs) {
    // 每个目录各自一份「已保留内容」集合，与官方 candidate-group 去重同语义。
    const dirSeenTrimmed = new Set<string>();
    for (const item of candidates) {
      const subFilePath = path.join(dir, item.name);
      // 子目录本身可能是项目外的 junction：读取前按真实路径校验包含关系。
      if (!fs.existsSync(subFilePath) || !realPathWithin(normalizedRoot, subFilePath)) continue;
      const relPath = escapeProjectDisplayPath(normalizedRoot, subFilePath);
      const entry = readInstructionFile(subFilePath);
      if (!entry || entry.content.trim().length === 0) {
        inactiveDisplayPaths?.add(relPath);
        continue;
      }
      const trimmed = entry.content.trim();
      if (dirSeenTrimmed.has(trimmed)) continue;
      dirSeenTrimmed.add(trimmed);
      if (!markInstructionPath(subFilePath)) continue;
      result.push({
        path: subFilePath,
        displayPath: relPath,
        // 中间层、cwd 层与 cwd 之下的后代层同属「子目录」语义，沿用
        // subdirectoriesPolicy；区别只体现在 displayPath，不影响截断策略。
        category: 'subdirectory',
        content: entry.content
      });
    }
  }

  return result;
}
