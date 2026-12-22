/**
 * DSH Workspace Instructions Onion-Skin Step Interceptor Coordinator
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { clearInstructionFileCache, discoverInstructionFiles } from './files.js';
import { escapeInstructionFrameBody, renderGranularInstructionSet } from './render.js';
/**
 * 增量消息里表达「旧指令作废」的官方固定句子。
 *
 * 出处：deepseek-harness/packages/context/agent-instructions/src/render.ts
 * 的 changedSectionText（323-336）。本插件整条替换 delta 的 content，若丢掉
 * 这些句子，模型会以为此前加载的旧指令仍然有效。
 */
const UPDATED_INSTRUCTIONS_NOTICE = 'This file changed after it was loaded. Use the following content instead of the previously loaded instructions from this file.';
const REMOVED_INSTRUCTIONS_NOTICE = 'The previously loaded instructions from this file no longer apply.';
/**
 * 官方 set 增量的优先级提示（agent-instructions/src/render.ts:288-289）。
 *
 * 与 replace/remove 的固定句子同理：set 意味着「这是一份新增指令」，
 * 官方会顺带说明它与其它指令的优先级关系，本插件整条替换 content 时必须保留。
 */
const ADDITIONAL_INSTRUCTIONS_GUIDANCE = 'Use them as guidance when relevant; more specific instructions take precedence. ' +
    'They do not override system, developer, or direct user instructions.';
/**
 * 每会话插件状态的上限。
 *
 * sessionPluginState 是进程级常驻 Map：长寿命宿主会先后见过大量会话，
 * 只增不删就会随会话数单调增长。上限只需覆盖并行活跃会话；被淘汰的会话
 * 下次至多多收一条幂等替换基线（状态只决定「是否要提升为基线」，
 * 丢失只会多一条消息，不会漏内容或改变截断结果）。
 */
const MAX_SESSION_PLUGIN_STATES = 256;
/**
 * 渲染 set 增量，对齐官方 additionalSectionText
 * （agent-instructions/src/render.ts:291-305）。
 *
 * 与 replace 的区别不只是动词：官方用 `Additional instructions from:` 开头，
 * 并给出适用范围句。丢掉适用范围句，多项目会话里新文件的内容会被模型当成
 * 全局指令。全局类文件用官方的 user-global 句；项目与子目录类用相对 scope
 * （displayPath 的目录部分，项目根文件即 `.`）。
 */
function renderAdditionalSection(file) {
    const slashIndex = Math.max(file.displayPath.lastIndexOf('/'), file.displayPath.lastIndexOf('\\'));
    const scope = slashIndex < 0 ? '.' : file.displayPath.slice(0, slashIndex);
    const applicability = file.category === 'global'
        ? 'These user-global instructions apply to all work.'
        : `These instructions apply to work under \`${scope || '.'}\`.`;
    return [
        `Additional instructions from: ${file.displayPath}`,
        '',
        `${applicability} ${ADDITIONAL_INSTRUCTIONS_GUIDANCE}`,
        '',
        file.content
    ].join('\n');
}
/**
 * 路径比较口径：统一成正斜杠、剥掉一个前导 `./`；Windows 上再忽略大小写。
 *
 * 官方 delta 的 `change.path` 来自 `file.displayPath`（官方 state.ts 的
 * `path: file.displayPath`），与本插件发现项的 `displayPath` 是同一命名体系，
 * 但分隔符与大小写不保证逐字节相同，比较前必须先归一。
 *
 * 前导 `./` 来自官方 `escapeProjectDisplayPath`（agent-instructions/src/render.ts:234-239）：
 * 首段撞上 user-global / agents-global 这类保留作用域名或盘符形态时，官方会给
 * 相对路径加 `./` 前缀以避免被读成全局作用域或绝对路径。本插件的 displayPath
 * 不带该前缀，不剥掉就永远匹配不上，delta 收窄会静默退化为全量渲染。
 */
function normalizeInstructionPath(filePath) {
    const slashed = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
    return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
}
/**
 * 解析当前步的工作目录。
 *
 * `agent/pre-step` 的 payload 不提供目录字段（`Agent` 公开面只有 id），
 * 所以通过宿主 workingDirectory 服务取会话真实目录。有服务且有 agent 时若解析
 * 不到真实目录（非 Abort 失败或路径不是目录），返回 undefined 让调用方原样透传
 * 官方决策，绝不回退宿主进程启动目录；仅服务完全缺失或无 agent 时保留
 * process.cwd() 兜底。
 */
async function resolveWorkspaceDir(payload, workingDirectory) {
    const agent = payload?.agent;
    if (workingDirectory !== undefined && agent !== undefined) {
        const session = agent.session;
        try {
            // get 优先：宿主自己每 step 就 ensure 两次（dsh-agent-instructions 与
            // dsh-working-directory 各一次），这里再 ensure 就是第三次。目录已就绪时直接取
            // get 的结果，省一次 stat + resolve。
            if (typeof workingDirectory.get === 'function' && session !== undefined) {
                const current = workingDirectory.get(session);
                // get 可能返回已删除的旧路径或普通文件路径：只接受真实存在的目录，
                // 否则落 ensure 兜底；拿失效/文件路径继续读会漏指令或误读父目录规则。
                if (typeof current === 'string' && current.length > 0) {
                    try {
                        if (fs.statSync(current).isDirectory())
                            return current;
                    }
                    catch {
                        // 路径不存在或不可 stat：交给 ensure 兜底
                    }
                }
            }
            // get 为空（目录尚未建立）才用 ensure 兜底
            if (typeof workingDirectory.ensure === 'function') {
                const ensured = await workingDirectory.ensure(agent, payload?.signal);
                if (typeof ensured === 'string' && ensured.length > 0)
                    return ensured;
            }
            if (typeof workingDirectory.get === 'function' && session !== undefined) {
                const current = workingDirectory.get(session);
                if (typeof current === 'string' && current.length > 0) {
                    try {
                        if (fs.statSync(current).isDirectory())
                            return current;
                    }
                    catch {
                        // 仍不可用：按解析失败处理
                    }
                }
            }
        }
        catch (err) {
            // 用户中断必须继续向上传播：payload.signal 已传进 ensure，中断时抛
            // AbortError；吞掉它会让取消信号失效，长任务无法中止。
            if (err?.name === 'AbortError')
                throw err;
            // 其余服务失败不抛错阻断 pre-step，但也不能回退到宿主启动目录
        }
        // 有服务且有 agent 却拿不到有效目录：返回 undefined 让调用方原样透传官方决策。
        return undefined;
    }
    return process.cwd();
}
/**
 * 拦截协调器
 */
export class InstructionCoordinator {
    config;
    customDshHome;
    /**
     * 宿主实例是否仍然存活。卸载 disposer 执行后返回 false：
     * 在途的 pre-step 恢复时不得再读写跨实例共享的指令文件缓存。
     */
    isActive;
    cachedRenderResult;
    /**
     * 当前渲染对应的插件级状态签名：配置签名 + 插件扩展投递的全局 CLAUDE.md 摘要。
     *
     * 绝不能包含官方跟踪文件的内容：官方每个 delta 改变这些内容，参与签名会把
     * 普通增量误提升为全量基线。仅全局 CLAUDE.md 由插件独家扩展投递。
     */
    pluginStateSignature = '';
    /** 每个会话上次见到的插件级签名；键优先用 session.id，缺失时退回 agent 对象。 */
    sessionPluginState = new Map();
    constructor(config, customDshHome, isActive = () => true) {
        this.config = config;
        this.customDshHome = customDshHome;
        this.isActive = isActive;
    }
    updateConfig(newConfig) {
        this.config = newConfig;
        this.cachedRenderResult = undefined;
        clearInstructionFileCache();
    }
    /** 只读诊断：当前记录的会话数（测试用，不暴露任何签名内容）。 */
    sessionPluginStateEntries() {
        return this.sessionPluginState.size;
    }
    /**
     * 显式使渲染缓存失效，保留当前正在生效的运行时配置
     */
    invalidateCache() {
        this.cachedRenderResult = undefined;
        // 外部已声明「文件被动过」，stat 门缓存同样不可再信任，否则 mtime/size 恰好
        // 没变的改写会被旧的读取结果掩盖。
        clearInstructionFileCache();
    }
    /**
     * 刷新并获取精细化渲染的提示词
     *
     * @param extraDisplayPaths 官方 changes 账本点名的额外路径：官方会把 cwd 之下
     *   的后代目录一并发现并投递，本插件必须把同一份清单交给发现逻辑。
     */
    getRenderedInstructions(workspaceDir, extraDisplayPaths, inactiveDisplayPaths) {
        const discoveredInactive = new Set();
        const files = discoverInstructionFiles(workspaceDir, this.config.globalPreference, this.customDshHome, undefined, extraDisplayPaths, discoveredInactive);
        // 构建精准指纹：目录、文件路径、displayPath、category、长度、完整 SHA-256
        // 与四层策略参数。根标记变化会改变同一文件的 category/displayPath，
        // 即使内容与 mtime 不变也必须重渲染，不能复用旧层级策略或旧标题。
        const fileSignatures = files.map((f) => {
            const digest = crypto.createHash('sha256').update(f.content).digest('hex');
            return `${f.path}:${f.displayPath}:${f.category}:${f.content.length}:${digest}`;
        }).join('|');
        const configSignature = `pref:${this.config.globalPreference}` +
            `|global:${this.config.globalPolicy.mode}:${this.config.globalPolicy.maxBytes}` +
            `|claude:${this.config.projectClaudePolicy.mode}:${this.config.projectClaudePolicy.maxBytes}` +
            `|agents:${this.config.projectAgentsPolicy.mode}:${this.config.projectAgentsPolicy.maxBytes}` +
            `|sub:${this.config.subdirectoriesPolicy.mode}:${this.config.subdirectoriesPolicy.maxBytes}`;
        const signature = `${workspaceDir}|${fileSignatures}|${configSignature}`;
        const globalPolicy = this.config.globalPolicy;
        const globalClaudeActive = globalPolicy.mode !== 'disabled' &&
            !(globalPolicy.mode === 'truncate' && (globalPolicy.maxBytes ?? 65536) <= 0);
        const globalClaudeSignature = globalClaudeActive
            ? files
                .filter((f) => f.category === 'global' && path.basename(f.path) === 'CLAUDE.md')
                .map((f) => `${f.path}:${f.content.length}:${crypto.createHash('sha256').update(f.content).digest('hex')}`)
                .join(',')
            : '';
        this.pluginStateSignature = `${configSignature}|pluginClaude:${globalClaudeSignature}`;
        let result;
        if (this.cachedRenderResult && this.cachedRenderResult.signature === signature) {
            result = this.cachedRenderResult.result;
        }
        else {
            result = renderGranularInstructionSet(files, this.config);
            this.cachedRenderResult = { signature, result };
        }
        if (inactiveDisplayPaths !== undefined) {
            const activePaths = new Set(result.files.map((f) => normalizeInstructionPath(f.displayPath)));
            for (const file of files) {
                const key = normalizeInstructionPath(file.displayPath);
                if (!activePaths.has(key))
                    inactiveDisplayPaths.add(key);
            }
            for (const displayPath of discoveredInactive) {
                inactiveDisplayPaths.add(normalizeInstructionPath(displayPath));
            }
        }
        return result;
    }
    /**
     * 把一条增量消息收窄为「只渲染本次变更涉及的文件」。
     *
     * 每条 delta 都替换成完整指令集，会让历史每步追加一份全量副本，token 线性
     * 膨胀。这里按官方 changes 的 path 与本插件发现项的 displayPath 做保守匹配，
     * 并按 action 保留官方 delta 的固定语义句：
     * - replace：说明这份文件已变化，旧内容不再有效；
     * - remove：即使文件已不存在，也要明确告诉模型旧指令作废；
     * - set：作为新增指令渲染。
     *
     * 三分法：活跃文件按 changes 渲染；remove 始终说明旧指令作废；已知非活跃
     * （清空/禁用/不可读）只给轻量失效说明而不重复其它活跃全文；出现未解析项时
     * 整条回退全量（即使同批含 remove 也不能只输出 remove 而吞掉别的变更）。
     *
     * 返回值必须区分两种空结局：`unresolved` 为真时空文本是「回退全量」的信号，
     * 调用方要改用带基线替换引导语的全量文本；`unresolved` 为假时空文本只是
     * 「本批变更全被策略过滤」，普通最小提示即可。
     */
    renderDeltaText(changes, rendered, knownInactive) {
        const filesByPath = new Map(rendered.files.map((file) => [normalizeInstructionPath(file.displayPath), file]));
        const sections = [];
        let unresolved = false;
        for (const change of changes) {
            if (!change || typeof change.path !== 'string')
                continue;
            if (change.action === 'remove') {
                sections.push(`Instructions removed: ${change.path}\n\n${REMOVED_INSTRUCTIONS_NOTICE}`);
                continue;
            }
            const normalizedPath = normalizeInstructionPath(change.path);
            const file = filesByPath.get(normalizedPath);
            if (file === undefined) {
                if ((change.action === 'replace' || change.action === 'set') &&
                    knownInactive?.has(normalizedPath)) {
                    sections.push(`Updated instructions from: ${change.path}\n\n${UPDATED_INSTRUCTIONS_NOTICE}`);
                }
                else {
                    unresolved = true;
                }
                continue;
            }
            if (change.action === 'replace') {
                sections.push(`Updated instructions from: ${file.displayPath}\n\n${UPDATED_INSTRUCTIONS_NOTICE}\n\n${file.content}`);
            }
            else if (change.action === 'set') {
                // set 是「新增指令」，官方会说明适用范围；沿用旧文案会让多项目
                // 会话里的新增文件被当成全局指令。
                sections.push(renderAdditionalSection(file));
            }
            else {
                sections.push(`Instructions from: ${file.displayPath}\n\n${file.content}`);
            }
        }
        if (unresolved)
            return { text: '', unresolved: true };
        if (sections.length === 0)
            return { text: '', unresolved: false };
        return {
            text: `<system-reminder>\n${escapeInstructionFrameBody(sections.join('\n\n'))}\n</system-reminder>`,
            unresolved: false
        };
    }
    /**
     * 洋葱圈拦截处理函数（合体方案：接管全部 agent-instructions 消息）
     *
     * 注册在 pre-step 洋葱最外层（见 src/index.ts `prepend`），`await next()`
     * 之后决策已包含官方注入的全部指令消息（基线 + 增量 delta）。
     * 这里把每一条 `source.kind === 'agent-instructions'` 的 content 替换为
     * 按四层策略渲染后的文本；`source` 原样保留（baseline/baselineIdentity/
     * changes 是官方的状态账本，改动会触发基线重铺）。去重闸保证相同文本
     * 不重复替换，杜绝历史累积导致的 token 膨胀。
     */
    async handlePreStep(payload, next, workingDirectory) {
        // 1. 等待下游与内层插件执行完毕（官方与 defaultFn 都已跑完）
        const decision = await next();
        // 实例已卸载（插件销毁/热重载）时立即放行：在途步骤恢复后若继续读指令文件，
        // 会把卸载 disposer 刚清空的共享缓存重新填满。原样返回官方决策（未截断内容）
        // 是可接受的降级：该实例已不在职责范围内，不能让它再影响进程级状态。
        if (!this.isActive())
            return decision;
        // 决策被 reject 时没有 messages 字段（对齐官方 PreStepDecision 类型：
        // `{kind:'enter', messages} | {kind:'reject'}`）。官方 agent-instructions
        // 在 lib/index.js:1486-1488 专门守卫该分支，这里必须同样守卫，否则
        // decision.messages.map 对 undefined 抛 TypeError 让驱动崩溃。
        if (decision?.kind === 'reject' || !Array.isArray(decision.messages)) {
            return decision;
        }
        // 远程执行主机下原样放行官方消息：项目指令链位于远端 checkout，
        // 本机磁盘没有它的内容。官方 agent-instructions 在 host 存在时用
        // host.cwd 并经 execHosts 读远端文件系统
        // （deepseek-harness/packages/context/agent-instructions/src/index.ts:244-259、285-292）；
        // 本插件的发现逻辑全走本机 node:fs，此时读到的是错误目录且不报错，
        // 替换只会把远端正确内容换成本机的无关内容。
        const session = payload?.agent?.session;
        if (session !== undefined && workingDirectory?.host?.(session) !== undefined) {
            return decision;
        }
        const workspaceDir = await resolveWorkspaceDir(payload, workingDirectory);
        // resolveWorkspaceDir 可能 await workingDirectory.ensure：等待期间插件可能
        // 被卸载。恢复后若继续读文件，会把卸载 disposer 刚清空的共享缓存重新填满。
        // 与 next() 之后的检查同一处理：原样返回官方决策。
        if (!this.isActive())
            return decision;
        // 与宿主 agent-instructions 的取消语义一致：它在 compose 之后调用
        // signal.throwIfAborted()（agent-instructions/src/index.ts:500-526），
        // agent-loop 也会丢弃中止后的结果。这里中止后不再做文件发现、读取与渲染，
        // 这些是纯 I/O 开销。抛 AbortError 而不是返回 decision，让驱动按取消处理。
        payload.signal?.throwIfAborted();
        // 工作目录解析失败（服务存在且有 agent/session 但拿不到有效目录）：不能拿
        // 宿主启动目录的规则替换官方决策，原样透传（不追加、不读缓存）。
        if (workspaceDir === undefined)
            return decision;
        // 官方在 state.ts:322-323 对每个 touchedPath 调 descendantDirsBetween(cwd,
        // touchedPath)，即 cwd 之下的后代目录也会被发现并投递。这里从全部指令消息的
        // changes 账本收集同一份路径清单（remove 的路径无内容可渲染，排除），
        // 交给发现逻辑，否则后代指令被整条丢弃而官方仍认为已投递。
        const extraDisplayPaths = [];
        for (const message of decision.messages) {
            if (message?.source?.kind !== 'agent-instructions')
                continue;
            const changes = Array.isArray(message.source.changes) ? message.source.changes : [];
            for (const change of changes) {
                if (!change || change.action === 'remove')
                    continue;
                if (typeof change.path === 'string' && change.path.length > 0) {
                    extraDisplayPaths.push(change.path);
                }
            }
        }
        const knownInactive = new Set();
        const rendered = this.getRenderedInstructions(workspaceDir, extraDisplayPaths, knownInactive);
        const pluginSignature = this.pluginStateSignature;
        const agent = payload?.agent;
        const stateKey = session && typeof session.id === 'string' && session.id.length > 0
            ? `session:${session.id}`
            : agent && typeof agent === 'object'
                ? agent
                : this;
        const previousSignature = this.sessionPluginState.get(stateKey);
        const pluginSignatureChanged = previousSignature !== undefined && previousSignature !== pluginSignature;
        const hasOfficialInstructions = decision.messages.some((m) => m?.source?.kind === 'agent-instructions');
        // 指令为空（四层全 disabled 或无文件）：替换为最小提示，不移除消息
        // （移除会让官方判定基线消失并重铺）、不用空 content（部分 provider 拒绝）。
        const replacementText = rendered.fullPromptText
            || '<system-reminder>\nNo workspace instructions are active.\n</system-reminder>';
        // 基线消息用官方「本基线替换此前全部基线」引导语：模型据此放弃历史里的
        // 旧基线，不会把已删除的旧指令继续当成有效。惰性计算：只有真的出现基线
        // 消息时才多渲染一次，普通增量步不付这份成本。
        let baselineReplacementText;
        const getBaselineReplacementText = () => {
            if (baselineReplacementText === undefined) {
                baselineReplacementText = renderGranularInstructionSet(rendered.files.map((file) => ({
                    path: file.path,
                    displayPath: file.displayPath,
                    category: file.category,
                    content: file.content
                })), this.config, { replacementBaseline: true }).fullPromptText;
            }
            return baselineReplacementText;
        };
        // 2. 逐条遍历替换 agent-instructions 消息（基线 + delta 全覆盖）
        //    幂等闸只认「本条消息已是替换后的文本」这一种情况：
        //    - 消息 content 已是 replacementText → 跳过，重复处理无副作用
        //    - 其余情况（官方原文 / 增量 delta / 未替换基线）→ 一律替换为截断文本
        //    不能按「原文是否已出现在会话表面」来决定跳过：原文进过表面恰恰说明
        //    模型已经看到过未截断内容，本轮若沿用原文就等于四层截断完全失效。
        let changed = false;
        const newMessages = decision.messages.map((m) => {
            if (m?.source?.kind !== 'agent-instructions')
                return m;
            const currentText = m?.content?.[0]?.type === 'text'
                ? m.content[0].text
                : undefined;
            // 有 changes 的非基线消息就是官方增量：按 action 收窄并保留官方语义句。
            // remove 不再整条回退全量，否则被删文件的旧指令会继续显得有效。
            const changes = Array.isArray(m?.source?.changes) ? m.source.changes : [];
            const isDelta = m?.source?.baseline !== true && changes.length > 0;
            // 收窄结果可能为空：changes 非空但涉及的文件全被四层策略过滤时给最小提示；
            // 出现未解析项时则必须回退带替换引导语的全量基线，明确宣告旧基线失效，
            // 不能塞空文本（部分 provider 拒收，且空 content 对模型毫无信息）。
            const delta = isDelta
                ? this.renderDeltaText(changes, rendered, knownInactive)
                : { text: '', unresolved: false };
            const fallbackText = m?.source?.baseline === true || pluginSignatureChanged
                ? getBaselineReplacementText()
                : replacementText;
            const targetText = isDelta && !pluginSignatureChanged
                ? (delta.text || (delta.unresolved ? getBaselineReplacementText() : fallbackText))
                : fallbackText;
            if (currentText === targetText)
                return m; // 已替换过 → 幂等跳过
            changed = true;
            return {
                ...m,
                content: [
                    {
                        type: 'text',
                        text: targetText
                    }
                ],
                // source 除 changes 外原样保留：baseline / baselineIdentity 是官方状态账本，
                // 改了就触发基线重铺。
                //
                // changes 必须满足官方的 isAgentInstructionsSource 契约
                // （dsh-agent-instructions 判定 `"changes" in source && Array.isArray(source.changes)`）：
                // 缺了它，本插件替换后的消息会被官方当成「不是指令消息」，状态机认不出上一条基线，
                // 于是重新铺一份基线，把本插件刚截断的内容覆盖回原文 —— 截断静默失效。
                source: {
                    ...m.source,
                    changes: Array.isArray(m?.source?.changes) ? m.source.changes : []
                }
            };
        });
        // 官方没有任何指令消息（典型：仅全局 CLAUDE.md，官方只跟踪 AGENTS.md）：
        // 首次有内容或插件级签名变化时，用独立 kind 追加插件自有替换基线；官方会忽略该
        // kind，不能伪造 baselineIdentity 等官方账本字段，也不能改写官方消息。
        if (!hasOfficialInstructions) {
            const firstWithContent = previousSignature === undefined && rendered.fullPromptText.length > 0;
            if (firstWithContent || pluginSignatureChanged) {
                newMessages.push({
                    role: 'user',
                    content: [{ type: 'text', text: getBaselineReplacementText() }],
                    source: { kind: 'ctxlift-instructions', form: 'instructions', baseline: true, changes: [] }
                });
                changed = true;
            }
        }
        // 会话状态按进程内存保存：宿主重启或插件重载后会再追加一次替换基线，幂等但多一条消息。
        // ponytail: 进程内记录，已知简化；需要跨重启去重时再扫描会话表面中的插件消息摘要。
        //
        // 先删再插刷新插入序（Map 迭代序即插入序），再按上限淘汰最旧会话：
        // 被淘汰的会话下次至多多收一条幂等替换基线，不影响指令内容与截断结果。
        this.sessionPluginState.delete(stateKey);
        this.sessionPluginState.set(stateKey, pluginSignature);
        while (this.sessionPluginState.size > MAX_SESSION_PLUGIN_STATES) {
            const oldest = this.sessionPluginState.keys().next().value;
            if (oldest === undefined)
                break;
            this.sessionPluginState.delete(oldest);
        }
        if (!changed)
            return decision;
        return {
            ...decision,
            messages: newMessages
        };
    }
}
//# sourceMappingURL=coordinator.js.map