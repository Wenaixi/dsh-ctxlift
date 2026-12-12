/**
 * DSH Workspace Instructions File Discovery and Multi-Mode Global File Manager
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
/**
 * 获取 DSH 全局配置目录 (~/.dsh 或 $DSH_HOME)
 */
export function getDshHomeDir() {
    const envDshHome = process.env.DSH_HOME;
    if (envDshHome && envDshHome.trim().length > 0) {
        return path.resolve(envDshHome);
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
export function getAgentsHomeDir() {
    const envAgentsHome = process.env.DSH_AGENTS_HOME;
    if (envAgentsHome && envAgentsHome.trim().length > 0) {
        const raw = envAgentsHome.trim();
        // 支持 ~ 前缀（与官方 dsh-home-paths 的行为对齐）
        if (raw === '~')
            return os.homedir();
        if (raw.startsWith('~/') || raw.startsWith('~\\')) {
            return path.join(os.homedir(), raw.slice(2));
        }
        return path.resolve(raw);
    }
    return path.join(os.homedir(), '.agents');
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
const instructionFileCache = new Map();
/**
 * 按需读取指令文件：stat 门命中则零 I/O 复用，否则整读并缓存。
 * 文件不存在、不是常规文件、不可读时返回 undefined（与原 existsSync+read 的组合等价）。
 */
export function readInstructionFile(filePath) {
    let stats;
    try {
        stats = fs.statSync(filePath);
    }
    catch {
        return undefined;
    }
    if (!stats.isFile())
        return undefined;
    const cached = instructionFileCache.get(filePath);
    if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
        return cached;
    }
    try {
        const content = fs.readFileSync(filePath, 'utf-8');
        const entry = {
            mtimeMs: stats.mtimeMs,
            size: stats.size,
            content
        };
        instructionFileCache.set(filePath, entry);
        return entry;
    }
    catch {
        return undefined;
    }
}
/** 显式清空 stat 门缓存：外部已声明「文件被动过」时不能继续信任任何旧内容。 */
export function clearInstructionFileCache() {
    instructionFileCache.clear();
}
/**
 * 解析全局指令文件状态与内容
 */
export function resolveGlobalInstructionFile(preference = 'auto', customDshHome) {
    const dshHome = customDshHome ?? getDshHomeDir();
    const agentsPath = path.join(dshHome, 'AGENTS.md');
    const claudePath = path.join(dshHome, 'CLAUDE.md');
    const agentsExists = fs.existsSync(agentsPath);
    const claudeExists = fs.existsSync(claudePath);
    let targetPath = agentsPath;
    let alternatePath = claudePath;
    let activeFilename = 'AGENTS.md';
    switch (preference) {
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
            }
            else {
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
    if (exists) {
        const entry = readInstructionFile(targetPath);
        if (entry) {
            content = entry.content;
            sizeBytes = entry.size;
            lastModifiedMs = entry.mtimeMs;
        }
    }
    return {
        primaryPath: targetPath,
        alternatePath,
        activeFilename,
        exists,
        content,
        sizeBytes,
        lastModifiedMs
    };
}
/**
 * 原子落盘保存全局指令文件
 * 先写带随机后缀的隐藏临时文件，再原子 renameSync 替换目标文件
 */
export function saveGlobalInstructionFile(filename, content, customDshHome) {
    if (typeof content !== 'string') {
        throw new Error('saveGlobalInstructionFile requires a string "content" parameter');
    }
    const dshHome = customDshHome ?? getDshHomeDir();
    if (!fs.existsSync(dshHome)) {
        fs.mkdirSync(dshHome, { recursive: true });
    }
    const safeFilename = filename === 'CLAUDE.md' ? 'CLAUDE.md' : 'AGENTS.md';
    const targetPath = path.join(dshHome, safeFilename);
    const tempPath = path.join(dshHome, `.${safeFilename}.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    try {
        fs.writeFileSync(tempPath, content, 'utf-8');
        fs.renameSync(tempPath, targetPath);
        // 回读校验：rename 成功只证明「换了个文件」，不证明「换上去的内容完整」。
        // 配额不足、异常盘、被安全软件截断时都可能写出半截文件，而 statSync 只看
        // size——size 恰好对上不代表内容对上。这里比对长度与首尾字节，
        // 覆盖「整体截断」「中间被改写」两类最常见的不完整形态，成本是一次 read。
        const persisted = fs.readFileSync(targetPath, 'utf-8');
        const expectedLength = Buffer.byteLength(content, 'utf-8');
        const mismatch = persisted.length !== content.length ||
            persisted.slice(0, 64) !== content.slice(0, 64) ||
            persisted.slice(-64) !== content.slice(-64);
        if (mismatch) {
            throw new Error(`write verification failed: persisted content mismatch (expected ${expectedLength} bytes)`);
        }
        const stats = fs.statSync(targetPath);
        return {
            ok: true,
            path: targetPath,
            sizeBytes: stats.size,
            lastModifiedMs: stats.mtimeMs
        };
    }
    catch (err) {
        if (fs.existsSync(tempPath)) {
            try {
                fs.unlinkSync(tempPath);
            }
            catch {
                // 临时文件清理失败不影响主流程
            }
        }
        throw new Error(`Failed to save global instruction file: ${err.message}`);
    }
}
/**
 * 寻找工作区或项目根目录（通过向上探测 .git、package.json 等特征文件）
 */
export function findProjectRoot(startDir) {
    let current = path.resolve(startDir);
    const root = path.parse(current).root;
    // 家目录永远不是项目根：它是全局配置（~/.dsh、~/.agents）的所在，
    // 里面那份 CLAUDE.md 属于用户全局环境，不该被当成某个项目的指令加载。
    const homeDir = path.resolve(os.homedir());
    while (current && current !== root) {
        // 探测到 home 层就停，且 home 自身与更高层都不参与标志判定：
        // 家目录里的 .dsh、package.json 只是家目录配置，认下来会让所有
        // 无项目标志的子目录都被归到 home，进而误加载 ~/CLAUDE.md。
        if (current === homeDir)
            break;
        if (fs.existsSync(path.join(current, '.git')) ||
            fs.existsSync(path.join(current, 'package.json')) ||
            fs.existsSync(path.join(current, '.dsh'))) {
            return current;
        }
        const parent = path.dirname(current);
        if (parent === current)
            break;
        current = parent;
    }
    // 兜底：找不到项目标志时退回起点；但起点落在 home 时不能返回 home，
    // 否则从家目录启动仍会命中 ~/CLAUDE.md。返回 home 的上一级，等于宣告无项目根。
    const fallback = path.resolve(startDir);
    return fallback === homeDir ? path.dirname(homeDir) : fallback;
}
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
export function engineInjectedGlobalFilenames(preference = 'auto', customDshHome) {
    const dshHome = customDshHome ?? getDshHomeDir();
    const agentsGlobal = path.join(dshHome, 'AGENTS.md');
    const claudeGlobal = path.join(dshHome, 'CLAUDE.md');
    if (preference === 'both') {
        const found = [];
        if (fs.existsSync(agentsGlobal))
            found.push('AGENTS.md');
        if (fs.existsSync(claudeGlobal))
            found.push('CLAUDE.md');
        return found;
    }
    // 非 both：与 resolveGlobalInstructionFile 同口径（单份，且要求内容非空才注入）
    const globalInfo = resolveGlobalInstructionFile(preference, dshHome);
    if (!globalInfo.exists || globalInfo.content.trim().length === 0)
        return [];
    return [globalInfo.activeFilename];
}
/**
 * 扫描并搜集从全局到项目的所有指令文件列表
 */
export function discoverInstructionFiles(workspaceDir, preference = 'auto', customDshHome, customAgentsHome) {
    const result = [];
    // 全局根先收集、后统一 push：这样一来 ~/.agents 的去重要和 ~/.dsh 那份比较，
    // 而官方语义正是「dsh home 那份优先，内容相同则不重复渲染」。
    const globalItems = [];
    // 1. 全局文件扫描——根一：~/.dsh
    const dshHome = customDshHome ?? getDshHomeDir();
    const agentsGlobal = path.join(dshHome, 'AGENTS.md');
    const claudeGlobal = path.join(dshHome, 'CLAUDE.md');
    if (preference === 'both') {
        // 读取必须包 try/catch：文件存在但不可读（被编辑器/杀软占用、或该路径
        // 实际是个目录 EISDIR）时，异常会冒泡出 discoverInstructionFiles →
        // handlePreStep → agent/pre-step，让该会话每一步都失败。兄弟分支都做了保护。
        // 份数判定走 engineInjectedGlobalFilenames 唯一出口，编辑器侧与这里同源。
        const injected = engineInjectedGlobalFilenames('both', dshHome);
        for (const [filename, filePath, displayPath] of [
            ['AGENTS.md', agentsGlobal, '~/.dsh/AGENTS.md'],
            ['CLAUDE.md', claudeGlobal, '~/.dsh/CLAUDE.md']
        ]) {
            if (!injected.includes(filename))
                continue;
            try {
                const content = readInstructionFile(filePath)?.content;
                if (content === undefined)
                    continue; // 读不到就跳过这一份，不影响其余发现
                globalItems.push({
                    path: filePath,
                    displayPath,
                    category: 'global',
                    content
                });
            }
            catch {
                // 读不到就跳过这一份，不影响其余发现
            }
        }
    }
    else {
        const globalInfo = resolveGlobalInstructionFile(preference, dshHome);
        if (globalInfo.exists && globalInfo.content.trim().length > 0) {
            globalItems.push({
                path: globalInfo.primaryPath,
                displayPath: `~/.dsh/${globalInfo.activeFilename}`,
                category: 'global',
                content: globalInfo.content
            });
        }
    }
    // 1b. 全局文件扫描——根二：~/.agents（官方固定读 AGENTS.md，无 CLAUDE.md 变体）
    const agentsHome = customAgentsHome ?? getAgentsHomeDir();
    const agentsShared = path.join(agentsHome, 'AGENTS.md');
    if (fs.existsSync(agentsShared)) {
        try {
            const content = readInstructionFile(agentsShared)?.content ?? '';
            // 与官方 candidate-group 语义对齐：与 ~/.dsh 那份 trim 后相同则只保留前者
            const duplicated = globalItems.some((g) => g.content.trim() === content.trim());
            if (content.trim().length > 0 && !duplicated) {
                globalItems.push({
                    path: agentsShared,
                    displayPath: '~/.agents/AGENTS.md',
                    category: 'global',
                    content
                });
            }
        }
        catch {
            // 读取失败则跳过这个根，不影响其余发现
        }
    }
    result.push(...globalItems);
    // 2. 项目与工作区扫描
    const projectRoot = findProjectRoot(workspaceDir);
    const candidates = [
        { name: 'CLAUDE.md', category: 'project-claude', isProjectRoot: true },
        { name: 'CLAUDE.local.md', category: 'project-claude', isProjectRoot: true },
        { name: 'AGENTS.md', category: 'project-agents', isProjectRoot: true },
        { name: 'AGENTS.local.md', category: 'project-agents', isProjectRoot: true }
    ];
    // 项目根目录文件
    for (const item of candidates) {
        const filePath = path.join(projectRoot, item.name);
        if (fs.existsSync(filePath)) {
            try {
                const content = readInstructionFile(filePath)?.content ?? '';
                if (content.trim().length > 0) {
                    result.push({
                        path: filePath,
                        displayPath: item.name,
                        category: item.category,
                        content
                    });
                }
            }
            catch {
                // 读取跳过
            }
        }
    }
    // 子目录扫描：projectRoot → cwd 的每一层（对齐官方 ancestorChain）
    const normalizedRoot = path.resolve(projectRoot);
    const normalizedCwd = path.resolve(workspaceDir);
    // path.relative 返回「以 .. 段开头」或绝对路径时才是非后代。
    // 不能只判 rel.startsWith('..')：那会把名为 "..foo" 的合法目录也误判成非后代
    // （实测目录名以 .. 开头时该目录下的 AGENTS.md 会被漏扫）。必须按「..」这个
    // 完整路径段判断，故同时看 '..' 本身与 '..' + 分隔符两种形态。
    const rel = path.relative(normalizedRoot, normalizedCwd);
    const isDescendant = normalizedCwd !== normalizedRoot &&
        rel !== '..' &&
        !rel.startsWith(`..${path.sep}`) &&
        !rel.startsWith('../') &&
        !path.isAbsolute(rel);
    // 家目录本身不算任何项目的子目录：从家目录启动会命中兜底返回的
    // 「家目录的上一级」，若不排除，~/CLAUDE.md（全局环境记忆）会被当作
    // 子目录指令重新注入。
    if (isDescendant && normalizedCwd !== path.resolve(os.homedir())) {
        // 从 cwd 向上收集到 root 的前一层，再反转成 root→cwd 的宽泛→具体顺序。
        // 用 path.relative 判断「是否已到达 root」而不是字符串全等：Windows 上
        // 路径大小写不敏感（path.relative('C:\\Proj','c:\\proj\\sub') 返回 'sub'），
        // 用全等比较会在大小写不一致时一路爬到盘符才停。
        const chain = [];
        let current = normalizedCwd;
        while (path.relative(normalizedRoot, current) !== '') {
            chain.push(current);
            const parent = path.dirname(current);
            if (parent === current)
                break; // 防御：路径异常时不死循环
            current = parent;
        }
        chain.reverse();
        // 复用 candidates 的四个文件名（含 .local 变体），与官方候选链完全对齐。
        // 项目根那一层已在上面扫过，这里从真正的中间层开始。
        for (const dir of chain) {
            if (dir === normalizedRoot)
                continue;
            for (const item of candidates) {
                const subFilePath = path.join(dir, item.name);
                const entry = readInstructionFile(subFilePath);
                if (!entry || entry.content.trim().length === 0)
                    continue;
                const relPath = path.relative(normalizedRoot, subFilePath).replace(/\\/g, '/');
                result.push({
                    path: subFilePath,
                    displayPath: relPath,
                    // 中间层与 cwd 层同属「子目录」语义，沿用 subdirectoriesPolicy；
                    // 区别只体现在 displayPath（由宽到窄），不影响各自截断策略。
                    category: 'subdirectory',
                    content: entry.content
                });
            }
        }
    }
    return result;
}
//# sourceMappingURL=files.js.map