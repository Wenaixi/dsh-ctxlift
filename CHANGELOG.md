# Changelog

本项目所有值得记录的变更都记录在这个文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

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

### Fixed

- reject 守卫：决策被拒绝时不再对空 messages 崩溃，对齐官方 agent-instructions 的类型契约
- 逐条消息去重：增量 delta 消息不再被整轮去重误伤，四层截断对增量消息同样生效

## [0.2.1] - 2026-10-31

### Added

- 正式插件图标「漂游灯笼」，体积压缩至 196 KiB
- package.json 声明 icon 字段并加入发布白名单

### Changed

- 未选中的历史参考图归档至 archive-icons

## [0.2.0] - 2026-10-31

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