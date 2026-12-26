# Changelog

本项目所有值得记录的变更都记录在这个文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Fixed

- 暂无未发布变更。当前保存回调使用 `latestInfo()`，同步快照来自 `readGlobal`；指令转义导出为 `escapeInstructionFrameBody`，remove/set/replace 语义见 0.3.0。

## [0.4.1] - 2026-12-26

### Added

- **双包名同源发布**：同一份代码与版本同时发布 `dsh-ctxlift` 与 scoped 别名 `@wenaixi/dsh-ctxlift`；新增 `scripts/pack-variant.mjs`、`scripts/check-variant-tarball.mjs` 与 `test/pack-variant.test.mjs`。变体只改写 `package.json` name、`cordis.patch.yml` 的 name 与客户端包名派生值（loader id / `PKG`），稳定配置寻址 `id` 与命名空间 `NS` 保持 `dsh-ctxlift`；同一 profile 只能安装其中一个包名，已有配置可无损切换。CI 与 `publish.yml` 在主包发布前预检变体 tarball，并独立幂等发布 scoped 变体；README 两版与 CONTRIBUTING 同步安装/发布说明。

## [0.4.0] - 2026-12-26

### Changed

- **破坏性变更 — DSH 兼容区间收窄到 0.4 线**：`engines.dsh` 由 `>=0.3.0-0 <=0.3.99` 改为 `>=0.4.0-alpha.1 <=0.4.99`，移除旧 0.3 线支持；peerDependencies 的 `@deepseek-ai/cordis` / `@deepseek-ai/schemastery` 对齐宿主随带的 `^4.2.2-alpha.4` / `^3.20.2-alpha.4`，`@deepseek-ai/dsh-typert-protocol` 收窄为 `>=0.4.0-alpha.1 <=0.4.99`。
- **开发依赖对齐 0.4.0-alpha.1**：devDependencies 升级 `@deepseek-ai/dsh-typert-protocol@0.4.0-alpha.1`、`@deepseek-ai/cordis@~4.2.2-alpha.4`、`@deepseek-ai/schemastery@~3.20.2-alpha.4`。
- **文档、门禁与 CI 同步 0.4**：README、兼容性文档与 CONTRIBUTING 的宿主支持区间更新为 `>=0.4.0-alpha.1 <=0.4.99`；CI 固定宿主包改为 `@deepseek-ai/dsh-app-boot@0.4.0-alpha.1`、`@deepseek-ai/dsh-agent-instructions@0.4.0-alpha.1` 与 `@deepseek-ai/cosmokit@1.10.2-alpha.4`，`release-gates` 门禁同步；徽章保持 0.4.x。

### Removed

- **旧 0.3 宿主兼容移除**：不再支持 0.3 线（含 `0.3.0-rc.4` 等预发布版）；核查源码后没有额外的旧宿主回退分支需要删除，插件自身配置与数据迁移保持不变。

## [0.3.0] - 2026-12-22

### Fixed

- **仅全局 CLAUDE.md 与 volatile 配置热更新投递**（`src/engine/coordinator.ts`）：官方无指令消息时，首次有内容或插件级状态签名（配置签名 + 插件扩展投递的全局 CLAUDE.md 摘要）变化，下一步追加独立 `source.kind='ctxlift-instructions'` 替换基线；官方只给增量而插件级签名变化时提升为完整替换基线并原样保留官方 `source` 账本。会话状态存进程内存，宿主重启或插件重载后会幂等补发一次替换基线；历史旧 token 不物理擦除，只由新替换基线作废；远程执行主机 bypass 保持不变。
- **delta 三分法与已知非活跃失效说明**（`src/engine/coordinator.ts`、`src/engine/files.ts`）：清空/禁用/不可读候选不再与未解析路径混为一谈；已知非活跃文件的 replace/set 只输出 `Updated instructions from: <path>` 与旧指令失效句，不重复其它活跃全文；出现未解析项时整条回退全量，同批有 remove 也不会只输出 remove 而吞掉其它变更。
- **跨策略层同内容去重隔离**（`src/engine/files.ts`、`src/engine/render.ts`）：项目根候选在发现期按 category 分区保留（全局项不参与这一步发现期去重），渲染层只在同目录、同有效策略（mode 与预算）、同 trim 内容时折叠（AGENTS 先到先得；`both` 偏好下 `~/.dsh` 的 AGENTS.md 与 CLAUDE.md 同内容也会折叠，`~/.dsh` 与 `~/.agents` 是不同目录不互吞）；禁用或不同预算的 AGENTS 不再吞并同内容 CLAUDE。同目录同策略层的 `.local` 伴随文件与基础文件（如 `AGENTS.md` 与 `AGENTS.local.md`）内容相同时仍折叠为一份，内容不同才各自保留。
- **项目根探测对齐官方仅 `.git`**（`src/engine/files.ts`）：`package.json` / `.dsh` 不再截停向上查找；无标记回落 cwd，家目录边界保持；monorepo 子包文件归为 subdirectory，根指令归 project 层。
- **渲染缓存签名补 displayPath/category 并升级 SHA-256**（`src/engine/coordinator.ts`）：裸创建/删除 `.git` 根标记导致同一文件同内容改变 category/displayPath 时无需 tools/result 即重渲染。
- **缓存失效白名单补 bash/pwsh 且排除只读 view**（`src/engine/cache-invalidation.ts`）：bash/pwsh 修改指令文件后下一步见新内容；`str_replace_editor` 仅 `arguments.command === 'view'` 返回 false，写类命令仍触发失效；未知/MCP/自定义工具仍不失效（白名单天花板已标注释）。
- **工作目录解析失败不回退启动目录**（`src/engine/coordinator.ts`）：`get` 结果必须是真实目录，否则走 ensure；有服务且有 agent 时任何非 Abort 失败或无有效目录返回 undefined 并原样透传官方决策（不替换、不追加、不读缓存）；仅服务缺失或无 agent 时保留 process.cwd() 兜底，AbortError 照常上抛。
- **保留作用域目录前缀对齐官方**（`src/engine/files.ts`、`src/engine/coordinator.ts`）：`user-global`/`agents-global`（及分隔符/盘符形态）相对路径按平台加 `./` 或 `.\\` 前缀，set 适用范围句的 scope 同步保留前缀；普通目录输出不变。
- **陈旧锁回收改为记录哈希 claim + 保护下复读核验**（`src/engine/files.ts`）：按完整锁记录 SHA-256 前 16 位独占创建 `.takeover-*` claim，复读仍同一记录且仍陈旧才 unlink，修复 ABA/TOCTOU 导致误删新活锁与双成功丢更新；获取锁写 token 关闭句柄后回读确认等于自己 token；release 仍只删自己的 token；残留 claim 不自动回收（已知天花板）。
- **保存链异步等待消除同步阻塞**（`src/engine/files.ts`、`src/remote.ts`）：锁等待与 Windows rename 重试退避改用 `node:timers/promises` 的 `setTimeout`，保留 10 秒超时上限、既有错误文案与同步 fs I/O；唯一生产调用方 `saveGlobalContent` 与领域测试改 await。
- **锁内无条件目标保护与单 fd 有界读**（`src/engine/files.ts`、`src/remote.ts`）：目标校验不再只在 RPC 适配器锁外且带 baseHash 时执行；锁内同一 fd 完成 fstat（普通文件、<=1 MiB）与最多 1 MiB+1 字节读取并拒绝非法 UTF-8，超限/非普通/不可读目标无论是否提供 baseHash 均拒绝；带 baseHash 的冲突语义与旧客户端对普通小文件的无条件保存保持；不把不守锁外部写者说成已完全防护。
- **rename 提交边界与 finally 统一清缓存**（`src/engine/files.ts`、`src/remote.ts`）：`renameWithRetry` 成功即提交完成，提交后 stat 只用于 best-effort 元数据（失败返回 ok:true、lastModifiedMs 为 0、sizeBytes 回退内容字节数）；取得锁后的保存尝试无论成功/冲突/抛错都在领域层 finally 先失效指令文件缓存再释放锁，删除 remote 重复清理；保留 EEXIST 守卫与临时文件清理。
- **客户端统一刷新出口与提示来源**（`scripts/build-client.mjs`、`locale/zh.json`、`locale/en.json`）：`reloadEditor()` 覆盖手动重载、保存/自动重试、配置保存后自动刷新与 unavailable 重试；失败展示服务端具体原因（无原因自动重试保留通用刷新失败提示），成功仅清 refreshFailed/conflict/reloadError 来源提示，不误清 saved/error 或配置区 configNote；自动转冲突显示 `editor.conflict` 并在磁盘回到父版本清锁后清除；新增 `editor.reloadFailed` 中英文案。
- **客户端草稿相等即清与无改值失焦不建隐藏草稿**（`scripts/build-client.mjs`）：偏好/策略草稿与 serverConfig 逐字段相等返回 null，`commitMaxBytes` 取整后同值不写草稿，无改值失焦或选回原值不再携带旧 revision 误冲突。
- **客户端 loading 进入常驻 live region 并标记 aria-busy**（`scripts/build-client.mjs`）：加载文案显示在编辑器常驻 role=status live region，根容器 loading 时 aria-busy=true、ready 后移除，不新增第三个 live region。
- **单个指令源文件超过 1 MiB 时整份跳过**（`src/engine/files.ts`）：新增
  `MAX_SOURCE_BYTES = 1_048_576` 守卫（对齐官方宿主
  `DEFAULT_MAX_SOURCE_BYTES` 默认值，宿主在读取前按 size 判定、流式超额即放弃）。
  超限文件不读取、不进入 stat 门缓存；`unlimited` 模式也不再无限读入，
  恶意仓库无法再用一个超大 `AGENTS.md` 撑爆宿主内存。
- **闭合标签转义覆盖大小写与空白变体**（`src/engine/render.ts`）：
  `escapeInstructionFrameBody` 由精确字面量替换改为 `/<\/\s*system-reminder\s*>/gi`，
  `</SYSTEM-REMINDER>`、`</system-reminder >`、`</system-reminder\n>` 不再能提前
  闭合外层框架。
- **家目录判定改为大小写无关**（`src/engine/files.ts`）：`findProjectRoot`、
  `discoverInstructionFiles` 原先用字符串全等比较家目录，Windows 路径大小写
  不敏感，大小写变体下会把家目录当项目根并注入 `~/CLAUDE.md`。现统一走
  `isHomeDirectory`（`path.relative` 判空，win32 大小写不敏感、POSIX 精确）。
- **增量 agent-instructions 消息按 `changes` 收窄**（`src/engine/coordinator.ts`）：
  基线消息回退为带替换引导语的完整基线；无 changes 回退全量；增量按 changes 收窄，
  有 remove 且同批无未解析项时输出逐文件失效说明，不整条回退；同批出现未解析项时整条回退全量（即使也有 remove）；
  无 remove 且没有任何可匹配变更或全部被过滤时才回退全量；`source` 账本字段不动。
- **回读校验移到 rename 之前**（`src/engine/files.ts`）：校验对象改为临时文件，
  失败时目标全局指令文件保持原内容，不再可能被半截内容覆盖。
- **`truncateUtf8Safe` 不超过预算**（`src/engine/render.ts`）：提示语长度不小于
  `maxBytes` 时退回无提示硬截断，修复产物反向超预算。
- **`both` 偏好下注入判定与渲染同口径**（`src/engine/files.ts`）：空文件或不可读
  文件不再被标成「已注入」。
- **客户端保存回调读取最新状态**（`scripts/build-client.mjs`）：保存完成提示改由
  `latestInfo()` 经 `props.readGlobal()` 同步读取 store 最新快照，不再使用点击时的
  过期闭包；保存期间 textarea 禁用，防止在途草稿被服务端内容覆盖。
- **客户端冲突态在磁盘回到加载时版本后解除**（`scripts/build-client.mjs`）：同一快照
  再次到达时清除 `saveConflict` / `refreshPending` 锁定但保留未保存草稿，此前
  「重新加载」拉回同一内容后界面永远停在冲突态、保存被永久禁用。
- **客户端自动刷新不再静默覆盖未保存草稿**（`scripts/build-client.mjs`）：同一文件被
  外部改动且草稿未保存时保留草稿并转为冲突态；「重新加载」按钮显式放弃草稿，
  切换页签（用户已确认）照常应用新文件内容。
- **客户端异步反馈改为常驻 live region**（`scripts/build-client.mjs`）：`role=status`
  元素先于文案存在，读屏才能播报保存结果；空态保留一行占位而不是移出无障碍树。

### Changed

- **文档口径纠正与已知限制**（`CHANGELOG.md`、`docs/compatibility.md`、`CONTRIBUTING.md`、`README.md`、`README.zh-CN.md`）：Unreleased 函数名改为实际导出 `escapeInstructionFrameBody`，remove 语义改为逐文件失效说明（同批有未解析项时整条回退）；兼容文档明确 `test:integration` 串联两个进程内脚本（6+5 域）并非真实例验收；README 补充本轮行为、`maxBytes` 下限、去重/投递口径与已知限制，并补齐徽章、release-age、pack 与宿主状态机验证命令；CONTRIBUTING 说明权威宿主判定、真实状态机组合用例的宿主前提、CI 强制方式与 SemVer 发布门禁；兼容文档补充隔离实例手工验收环境与关键契约维护清单。
- **测试与发布门禁加固**（`test/*`、`.github/workflows/ci.yml`）：新增官方 rc.4 真实状态机组合测试（缺失宿主受控 skip）与忠实假状态机常跑用例；新增 CHANGELOG Unreleased 一致性门禁；图标门禁校验 PNG 魔数/IHDR/尺寸/位深/颜色类型；客户端单测断言槽位注册 name/key/locale；远程协议单测用真实 `remoteMethods` 锁定三个方法及命名空间；CI 新增固定 `@deepseek-ai/dsh-app-boot@0.3.0-rc.4` 独立临时目录准备步骤与 `CTXLIFT_REQUIRE_HOST_BOOT` 的强制权威判定（缺宿主直接失败，不静默跳过）；CI/Publish 的 Node 版本由 22 升到 24，与 `engines.node` 下界一致。
- **供应链年龄豁免清单改为生成并校验**（`scripts/generate-release-age-excludes.mjs`、`pnpm-workspace.yaml`、`test/release-gates.test.mjs`）：`pnpm-workspace.yaml` 补 `packages: ['.']`，`minimumReleaseAgeExclude` 由 `pnpm-lock.yaml` 实际解析的 `@deepseek-ai/*` 版本生成（`--check` 只校验且已接入单测），清单与锁文件不得多、不得漏。
- **npm 发布清单补齐源码与兼容性文档**（`package.json`、`test/release-gates.test.mjs`）：`files` 增加 `src/` 与 `docs/`，sourcemap 引用的源码与 `docs/compatibility.md` 随包发布，tarball 清单门禁同时校验 sourcemap 目标存在。
- **DSH 徽章显示规则**（`scripts/update-badges.mjs`）：闭区间上限为 `<=X.Y.99` 人工上界哨兵时归约为 `X.Y.x`，README 中英徽章由 `DSH-0.3.99` 更新为 `DSH-0.3.x`；`engines.dsh` 声明 `>=0.3.0-0 <=0.3.99` 未变。
- **测试签名同步**（`test/files.test.mjs`、`test/engine-io.test.mjs`、`test/files_remote.test.mjs`、`test/save-race-child.mjs`）：`saveGlobalInstructionFile` 内部模块返回 Promise 后直接调用统一改 await/assert.rejects；engine-io 写坏回读校验 mock 限定临时文件，锁 token 回读复核保持有效。
- **`maxBytes` 下限统一为 128**（`src/config.ts`）：`resolveConfig` 由 `> 0` 改为
  `>= 128`。Config Schema 只声明字段、不做数值校验，`resolveConfig` 的 `>= 128`
  守卫是唯一兜底下限（128 是渲染层最小可用预算）；低于 128 的手写/headless 配置
  回退该层默认值（行为变化：此前 1–127 会被接受并在渲染层产生超预算产物）。
- **开发依赖对齐 DSH 0.3.0-rc.4**：`@deepseek-ai/dsh-typert-protocol` 由
  `0.3.0-rc.2` 升到 `0.3.0-rc.4`（以 `package.json` 为唯一事实来源）；无 API 迁移。
- **开发依赖同步宿主工具链**：`@deepseek-ai/cordis` 由 `~4.2.0` 升到 `~4.2.1`、
  `@deepseek-ai/schemastery` 由 `~3.20.0` 升到 `~3.20.1`、`@types/node` 由 `^26.6.5`
  改为 `^24`（对齐 `engines.node` 的最低主版本线）。
- **`dsh.client.inject` 对齐宿主平台模块表**：移出平台常驻的
  `@deepseek-ai/dsh-client-ui-primitives`，补入 `@deepseek-ai/dsh-api-gateway`、
  `@deepseek-ai/dsh-api-remotes`、`@deepseek-ai/dsh-client-ui-plugin-manager`、
  `@deepseek-ai/dsh-client-ui-renderer`。
- **`test:e2e` 脚本更名为 `test:integration`**：CI 与文档统一使用新名字。
- **破坏性**：`engines.node` 由 `>=20.0.0` 收窄为 `^24.22.3 || >=26.13.1`，
  Node 20/22 不再支持。

## [0.2.12] - 2026-12-15

### Changed

- **`engines.dsh` 统一为 `>=0.3.0-0 <=0.3.99`**：弃一切 0.3.0 以下支持，放行 0.3.0 整条
  预发布线（alpha/rc）与正式版，到 `0.3.99` 为止；`0.3.100`、`0.4.0` 起拒绝。
  下界写 `>=0.3.0-0` 而非字面 `>=0.3.0`：宿主闸门是
  `semver.satisfies(v, range, { includePrerelease: true })`，字面下界实测会拒掉当前官方
  最新发布 `0.3.0-rc.2`；`-0` 表示 0.3.0 的全部预发布都算下界之内。peer 下限
  `@deepseek-ai/dsh-typert-protocol` 同步抬到 `>=0.3.0-0`，与 engines 下界同代。
- **devDeps 对齐**：`@deepseek-ai/dsh-typert-protocol` 由 `0.3.0-rc.1` 升到 `0.3.0-rc.2`。

### Removed

- **<0.3.0 字段回退**（`src/engine/coordinator.ts`）：workingDirectory 服务缺失或失败时，
  删除读 `payload.agent.cwd / payload.cwd / payload.workspaceDir` 的旧字段回退，直接回退
  `process.cwd()`。依据：新版宿主类型 `dsh-agent/lib/types/runtime-types.d.ts` 的
  `agent/pre-step` payload 与 `Agent` 接口（仅 `id`）均无此三字段。`test/engine-io.test.mjs`
  里 `/legacy/` 字面路径是测试假数据，保留。

### Tests

- **门禁切到新语义**（`test/engines-range.test.mjs`）：必过 `0.3.0-alpha.1`、`0.3.0-rc.1`、
  `0.3.0-rc.2`、`0.3.0`、`0.3.99`；必拒 `0.2.3-alpha.4`、`0.2.2-rc.5`、`0.3.100`、`0.4.0`。
  反向守护钉住「字面 `>=0.3.0` 拒 rc.2」与「`<0.3.0` 拒正式版」两类历史错误。
  可失败检验：把 engines 改回 `>=0.2.2-rc.1 <0.3.0`，该文件变红（宿主判定亦红）。

## [0.2.11] - 2026-12-13

### Changed

- **客户端 React 声明对齐宿主的 React 19 模块表**：`peerDependencies.react` 由 `^18.2.0`
  改为 `^19.3.1`，`devDependencies` 补上 `react` `^19.3.1`（此前缺失，实装的是被旧 peer
  拉进来的 `react@18.3.1`）并把 `@types/react` 归到 `~19.3`。DSH 0.3.0-rc.1 的
  `@deepseek-ai/dsh-client-ui-react` 用 `lib/client.js` 的 `provides` 把 `react` 映射到
  自带的 `client.react.js`（内含 `19.3.1` 与 `useActionState` / `useOptimistic` 等 React 19
  API），页面里 `require("react")` 拿到的就是这一份；本插件 `lib/client.js` 正是
  `require("react")`，声明停在 18 线会形成「类型 19、运行时 18」的错代，而宿主已明确不再
  支持 React 18（官方指南 `docs/upgrade-guide/v0.2.3-alpha.2/react-19-client-runtime/`）。
- **依赖对齐 DSH 0.3.0-rc.1**：devDependencies 升到 cordis `~4.2.0`（正式版）、
  schemastery `~3.20.0`（正式版）、`dsh-typert-protocol` `0.3.0-rc.1`；
  peerDependencies 同步为 `^4.2.0` / `^3.20.0`。`dsh-typert-protocol` 的 peer 下界保留
  `>=0.2.2-rc.1`，与 `engines.dsh` 下界同代，避免两处声明自相矛盾。
- **`engines.dsh` 上界改为精确的 `<=0.3.0-rc.1`**：区间由 `>=0.2.2-rc.1 <0.3.0` 改为
  `>=0.2.2-rc.1 <=0.3.0-rc.1`。宿主判定是
  `semver.satisfies(v, range, { includePrerelease: true })`：宽松的 `<0.3.0` 会放行整条
  0.3.0 预发布线（含 `0.3.0-rc.2`），精确写法接受 `0.2.2-rc.1` 至 `0.3.0-rc.1` 的全部版本，
  并在 `0.3.0-rc.1` 之后停住。宿主自己的 `evaluatePluginCompatibility` 实测：
  `0.3.0-alpha.1` / `0.3.0-rc.1` 接受，`0.3.0-rc.2` / `0.3.0` / `0.3.1-alpha.1` /
  `0.4.0-alpha.1` 拒绝。同步改写 README、README.zh-CN、`docs/compatibility.md`、
  `CLAUDE.md` 与徽章（`0.3.x` → `0.3.0-rc.1`）。

### Added

- **React 版本线门禁**（`test/engines-range.test.mjs`）：断言 `peerDependencies.react`、
  `devDependencies.react` 必须同为 `^19.3.1`、`@types/react` 必须为 `~19.3`，并确认
  `lib/client.js` 确实从宿主模块表 `require("react")`。可失败检验：把三处改回 18 线，
  该用例立即以 `actual '^18.2.0' / expected '^19.3.1'` 报红。

- **版本区间门禁改为守护精确语义**（`test/engines-range.test.mjs`）：正向断言
  `>=0.2.2-rc.1 <=0.3.0-rc.1` 接受 `0.2.2-rc.1`、`0.2.2-rc.5`、`0.3.0-alpha.1`、`0.3.0-rc.1`；
  负向断言拒绝 `0.3.0-rc.2`、`0.3.0`、`0.3.1-alpha.1`、`0.4.0-alpha.1`；另有一条反向守护，
  断言宽松的 `<0.3.0` 必然错误接受 `0.3.0-rc.2`。内联 semver 补上 `<=` 与裸版本（等价 `=`）
  两个比较器，使无全局 DSH 的 CI 路径与真实 semver 判定一致。
  该文件还直接 import 宿主的 `evaluatePluginCompatibility` 做一次权威判定（本机无该包时跳过）。
  可失败检验：把上界改回 `<0.3.0`，3 条断言变红；改回 `<=0.3.0-rc.1` 转绿。

### Verified

- **cordis 4.2.0-alpha.4 → 4.2.0 无破坏**：两版 `lib/` 全部文件逐字节相同，仅
  `package.json` 的版本号与 `cordis-plugin-include` / `cordis-plugin-loader` /
  `cosmokit` 依赖范围从 alpha 线切到正式线。本插件用到的 `ctx.effect`、`ctx.get`、
  `ctx.on`（含 `prepend`）、`ctx.emit`、`ctx.plugin(Class, config)`、服务注册语义均未变；
  `ctx.root` 仍是 `Symbol.for("cordis.root")` 符号属性（本插件不读 root）。
- **schemastery 3.20.0-alpha.4 → 3.20.0、dsh-typert-protocol 0.3.0-alpha.1 → 0.3.0-rc.1
  同为仅版本号差异**，`lib/` 与类型声明确认逐字节相同。
- **官方升级指南 `v0.3.0-alpha.1/` 目录只列一条破坏项**：`@deepseek-ai/dsh-client-ui-rewind`
  移除（含 `ctx.rewind` 服务与 `rewind` Remote）。本插件全仓无 `rewind` 引用，不受影响。
- **React 19 这条破坏不在该目录里，但真实存在**：它记在
  `docs/upgrade-guide/v0.2.3-alpha.2/react-19-client-runtime/`（「从 0.2.3-alpha.2 升到下一版」），
  因为 React 19 是在那一版落的。逐条核对结果：
  - 声明侧：peer 与 dev 已同步到 `^19.3.1`，`@types/react` 到 `~19.3`，见上方 Changed。
  - 代码侧 `JSX.Element` → `React.JSX.Element`：**本仓不适用**。本仓没有任何 `.tsx` 源文件，
    `lib/client.js` 由 `scripts/build-client.mjs` 的字符串模板生成、用 `React.createElement`，
    全仓 `JSX` / `ReactDOM` / `findDOMNode` / `defaultProps` / `propTypes` 零命中。
  - 其余条目（`useRef` 必传初值、`FC` 返回 `ReactNode | Promise<ReactNode>`、
    `defaultProps` 在函数组件上失效）：本仓产物只调用 `createElement` / `useState` /
    `useEffect` / `useMemo` 四个 API，均未受影响；`tsc` 在 `@types/react@19.3.0` 下零报错。

## [0.2.10] - 2026-12-12

### Fixed

- **`source.changes` 缺失会导致截断静默失效**：官方 `dsh-agent-instructions@0.3.0-alpha.1`
  的判定是 `"changes" in source && Array.isArray(source.changes)`。上游消息若不带 `changes`，
  本插件替换 `content` 后官方状态机认不出这条消息，会重铺基线并把截断内容覆盖回原文。
  现在替换消息时保留 `source` 其余字段（`baseline` / `baselineIdentity` 不动），
  只把 `changes` 兜底为空数组。
- **实机验收断言停留在已删除的旧行为**：`verify-real-instance` 3.2 仍在断言合成的
  `baseline: true` 消息，而该行为已在 `13a5afd` 中被有意移除。按现行契约校正为
  「无官方消息时原样返回，注入通道归官方，不制造竞争消息」。

### Changed

- **`engines.dsh` 上界由 `<0.3.0-0` 改为 `<0.3.0`**：宿主闸门是
  `semver.satisfies(v, range, { includePrerelease: true })`，预发布比较里 `0.3.0-0`
  小于 `0.3.0-alpha.1`，写成 `-0` 会把当前宿主判为不兼容、整包被静默跳过。
  `<0.3.0` 放行 0.3.0 的整条预发布线（alpha、rc），在正式版前停住。
- **依赖对齐 DSH 0.3.0-alpha.1**：devDeps 升到 cordis `~4.2.0-alpha.4`、
  `dsh-typert-protocol` `0.3.0-alpha.1`、schemastery `~3.20.0-alpha.4`；peer 同步到
  `^4.2.0-alpha.4` / `^3.20.0-alpha.4`。`dsh-typert-protocol` 的 peer 下界保留
  `>=0.2.2-rc.1`，与 `engines.dsh` 下界同代——`verify-engine` 门禁按 major.minor.patch
  判同代，抬高会自相矛盾。
- **README 徽章归约修正**：排他上界不再一律减一，`<0.3.0` 归约为 `0.3.x`；
  只有带 `-0` 后缀的旧写法才退回上一系列。

### Docs

- **文档去掉精确测试计数**：用例数每次新增都会漂移，写进文档必然变成过时假信息。
  README、README.zh-CN、CONTRIBUTING、docs/compatibility.md 全部改为定性表述
  （单元测试全绿、隔离环境验收通过、实机验收通过），命令本身保留。
- **兼容性声明回归同值**：`docs/compatibility.md` 的 `engines.dsh` 文本与 `package.json`
  完全一致；README 兼容性一栏此前落后两代（`>=0.2.0-rc.1 <=0.2.1`），已更正。

## [0.2.9] - 2026-12-06

### Changed

- **`engines.dsh` 补上版本上限 `<0.3.0-0`**：此前只有下限 `>=0.2.2-rc.1`，宿主升到
  0.3 系列时包管理器仍会判定为兼容，装上不兼容的版本却没有明确拒绝。现在区间为
  `>=0.2.2-rc.1 <=0.2.3-alpha.4`，与宿主闸门的 `includePrerelease` 判定一致。
- **README 安装命令改用 profile 占位符**：此前写死 `--profile web`，等于把所有人
  都当成 web profile 用户。现在写成 `--profile <profile>`，并说明可替换为 `web`、
  `tui`、`headless` 或 `$DSH_HOME/profiles` 下任意自定义名。
- **DSH 徽章改为自动提取**：新增 `scripts/update-badges.mjs`，徽章文本由
  `engines.dsh` 推导（当前显示 `0.2.x`），避免手写徽章随版本漂移。支持 `--check`
  模式供 CI 校验。

## [0.2.8] - 2026-12-05

### Fixed

- **去重闸方向反了，四层截断在特定场景下完全失效**：`9117d44` 把去重闸从
  「替换文本是否已在会话表面」改成「当前原文是否已在表面」。后者的语义正好相反
  ——原文进过会话表面并不是跳过替换的理由，而是更应该替换的理由：模型已经看到过
  未截断内容，本轮若沿用原文，四层截断就完全失效，且插件不报错。
  该提交的说明写的是「增量 delta 消息不再被误伤，不会被官方原文绕过四层截断」，
  但实现恰好制造了这个缺陷。现只保留「本条消息已是 replacementText」的幂等判断，
  `surfaceAlreadyHas` 随之成为死代码一并删除。

- **指令正文里的闭合标签未转义，可提前闭合框架**：`renderGranularInstructionSet`
  把每个指令文件的正文直接拼进 `<system-reminder>` 框架，没有转义。用户文件里
  只要出现字面量 `</system-reminder>`（讨论本插件、粘贴官方模板、记录 DSH 架构都
  很常见），框架就会被提前闭合，后面所有内容退化成普通用户消息——模型侧的指令
  层级被破坏，是一个真实的提示注入面。现拼接前把正文与显示路径里的闭合标签
  转成实体，外层那对真正的框架标签保持不变。

## [0.2.7] - 2026-12-04

### Fixed

- **全局指令漏掉 `~/.agents` 根**：官方 `USER_GLOBAL_DIRECTORIES` 有两项
  （`user-global` 与 `agents-global`），插件只认 dshHome 一项。coordinator 对整个
  content 做整条替换，于是 `~/.agents/AGENTS.md` 会被静默丢弃。新增
  `getAgentsHomeDir()`（支持 `$DSH_AGENTS_HOME` 与 `~` 前缀），`discoverInstructionFiles`
  加第 4 参数 `customAgentsHome`，两个全局根内容相同时去重。
- **项目指令只扫 cwd 一层**：官方用 `ancestorChain(projectRoot, cwd)` 逐层扫描，
  插件只扫根目录与 cwd，monorepo 的中间层指令全部丢失；子目录还少了 `.local` 两个
  候选名。改为从 cwd 向上收集到 root 再反转成「宽泛到具体」顺序。
- **以 `..` 开头的目录名被误判成非后代**：`startsWith('..')` 会把 `..foo` 这类合法
  子目录排除在外。改用 `path.relative` 判定，同时修复路径大小写不一致时循环多爬到
  盘根的问题。
- **`both` 分支缺 try/catch**：其余四个读取分支都有保护，唯独这个没有。文件存在但
  不可读（被占用、是目录）时异常会冒泡到 `agent/pre-step`，让该会话每一步都失败。
- **测试断言字段名写错导致假绿**：`test/files.test.mjs` 用 `f.file` 取字段，实际字段
  是 `f.path`。`filesAtHome` 为空时 `find` 回调根本不执行、断言空转通过；非空时反而
  TypeError。「家目录绝不加载 `~/CLAUDE.md`」这条核心安全断言此前从未真正生效。
- **`saveGlobalContent` 缺 filename 枚举校验**：补齐白名单校验，杜绝路径穿越。

### Tests

- 新增 4 条专项测试：`.agents` 根加载、双根去重、全链逐层扫描、`..foo` 目录判定。
- 4 处遗留的三参调用补齐第 4 参数，不再隐式读取真实 `~/.agents`。

## [0.2.6] - 2026-11-25

### Changed

- **cordis 4.2 兼容**：`@deepseek-ai/cordis` peer 区间由 `~4.1.0` 放宽为
  `>=4.1.0 <5.0.0`。`~` 前缀不跨 minor，DSH 0.2.3 系列携带 cordis 4.2 时该声明
  直接失效；新区间同时覆盖 4.1 与 4.2 两代。`@deepseek-ai/schemastery` 同步放宽为
  `>=3.19.0 <4.0.0`。`engines.dsh` 保持无上界（本项目既有契约：对宿主开放）。

## [0.2.5] - 2026-11-21

### Fixed

- **RPC 失败时面板永久卡死**：`props.mutate` / `props.saveGlobal` / `props.switchGlobal`
  三处 UI 调用只写 `then` 分支。RPC 抛错（宿主重启、连接断开）时 `setBusy(false)`
  不执行，卡片从此不可操作，并产生 unhandled rejection。三处补 `catch`，统一复位
  busy 并显示错误。

### Docs

- 新增 `docs/compatibility.md`：`agent/pre-step` 洋葱圈契约、`workingDirectory` 为何
  用可选访问而非 inject、`ctx.plugin` 单参构造导致 `getPreference` 落空的真实案例。

## [0.2.4] - 2026-11-21

### Fixed

- **`getPreference` 静默退化为 `auto`**：cordis 的 `ctx.plugin(Service, config)` 只把
  `config` 交给构造函数的第二个参数，第三参恒为 `undefined`。旧签名
  `(ctx, customDshHome, getPreference)` 因此让偏好读取器落空，服务回退到 `auto`，
  导致编辑器显示的文件与引擎实际加载的不一致（偏好 `claude` 且两份都在时，
  `auto` 会选 `AGENTS.md`）。构造改为接受 `InstructionsGuardOptions` 对象，
  并保留字符串位置传法的向后兼容；新增两条回归测试锁死该契约。

## [0.2.3] - 2026-11-14

### Fixed

- `tools/result` 监听器签名错误。事件的真实签名是 `(exec, result)`，工具名在 `exec.name`；旧代码把它当单参事件对象读 `event.tool.name`，该字段不存在，判断恒为 false。结果是改完 `AGENTS.md` / `CLAUDE.md` 后渲染缓存不失效，注入的仍是旧内容。工具清单同时改为官方 `dsh-tool-fs` 的 `write` / `edit` / `apply_patch`，删掉并不存在的 `ops_replace`。
- `remote.getGlobalInfo` 硬编码 `'auto'`，忽略用户的 `globalPreference`。偏好设为 `claude` 且两份文件都存在时，Web 端编辑器显示 `AGENTS.md`，引擎实际加载 `CLAUDE.md`。
- `resolveWorkspaceDir` 的 `catch {}` 吞掉 `workingDirectory.ensure` 抛出的 `AbortError`，取消信号失效。改为只对该错误继续向上传播，其余异常仍静默回退。

## [0.2.2] - 2026-11-13

> 对账说明（2026-12-19）：该版本从未发布到 npm（npm 版本序列从 0.2.3 接续），也没有 `v0.2.2` tag；保留历史记录，不删段。

### Fixed

- reject 守卫：决策被拒绝时不再对空 messages 崩溃，对齐官方 agent-instructions 的类型契约
- 逐条消息去重：增量 delta 消息不再被整轮去重误伤，四层截断对增量消息同样生效

## [0.2.1] - 2026-10-31

> 对账说明（2026-12-19）：有 `v0.2.1` tag，但 npm 上没有 0.2.1 版本（npm 序列从 0.2.3 开始）。

### Added

- 正式插件图标「漂游灯笼」，体积压缩至 196 KiB
- package.json 声明 icon 字段并加入发布白名单

### Changed

- 未选中的历史参考图归档至 archive-icons

## [0.2.0] - 2026-10-31

> 对账说明（2026-12-19）：有 `v0.2.0` tag，但 npm 上没有 0.2.0 版本（npm 序列从 0.2.3 开始）。

### Changed

- 缓存失效：写文件仅清渲染缓存，不再回滚动态配置
- 存储与传输解耦：落盘逻辑下沉为独立领域函数，RPC 层变薄适配器
- 配置解析统一：volatile 访问器与裸对象统一收敛到 resolveConfig
- 渲染缓存指纹升级为内容摘要复合签名，等长文本修改也能正确感知

### Removed

- 无调用者的 getAgentsHomeDir 导出
- 构建脚本手工复制默认值，改为复用单一事实来源

## [0.1.3] - 2026-10-29

### Fixed

- 主目录边界隔离：寻根算法到 os.homedir() 强制中止，禁止把主目录当项目根
- 工作目录为主目录时排除 ~/CLAUDE.md，仅加载全局指令

## [0.1.2] - 2026-10-28

### Fixed

- 修复上游 flatMap 崩溃：合成消息强制提供 changes 数组

## [0.1.1] - 2026-10-28

### Added

- 全局指令编辑器只读选择语义：点击未创建文件显示空白草稿，不自动创建
- 保存时自动创建缺失文件并刷新选中状态

### Changed

- switchGlobalFilename 纯只读化，返回存在性、内容与字节数

## [0.1.0] - 2026-10-27

### Added

- 四层独立截断策略：全局、项目 CLAUDE.md、项目 AGENTS.md、子目录，各层支持 unlimited / truncate / disabled
- 全局文件偏好：auto / agents / claude / both
- 浏览器内在线编辑全局指令文件，经 RPC 原子落盘
- 配置面板与客户端产物遵循官方范式

### Fixed

- 插件装配但未激活的三个根因：缺 Config Schema、客户端产物非 ModuleLoader 形态、错误的手写注册
- 保存内容强校验，拒绝非字符串载荷
