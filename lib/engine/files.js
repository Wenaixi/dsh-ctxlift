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
        try {
            const stats = fs.statSync(targetPath);
            content = fs.readFileSync(targetPath, 'utf-8');
            sizeBytes = stats.size;
            lastModifiedMs = stats.mtimeMs;
        }
        catch {
            // 容错读取失败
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
        for (const [filePath, displayPath] of [
            [agentsGlobal, '~/.dsh/AGENTS.md'],
            [claudeGlobal, '~/.dsh/CLAUDE.md']
        ]) {
            if (!fs.existsSync(filePath))
                continue;
            try {
                globalItems.push({
                    path: filePath,
                    displayPath,
                    category: 'global',
                    content: fs.readFileSync(filePath, 'utf-8')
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
            const content = fs.readFileSync(agentsShared, 'utf-8');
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
                const content = fs.readFileSync(filePath, 'utf-8');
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
                if (!fs.existsSync(subFilePath))
                    continue;
                try {
                    const content = fs.readFileSync(subFilePath, 'utf-8');
                    if (content.trim().length > 0) {
                        const relPath = path.relative(normalizedRoot, subFilePath).replace(/\\/g, '/');
                        result.push({
                            path: subFilePath,
                            displayPath: relPath,
                            // 中间层与 cwd 层同属「子目录」语义，沿用 subdirectoriesPolicy；
                            // 区别只体现在 displayPath（由宽到窄），不影响各自截断策略。
                            category: 'subdirectory',
                            content
                        });
                    }
                }
                catch {
                    // 读取跳过
                }
            }
        }
    }
    return result;
}
//# sourceMappingURL=files.js.map