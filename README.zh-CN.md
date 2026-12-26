# dsh-ctxlift

[English](./README.md) | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.4.x-7c3aed)](https://github.com/deepseek-ai/deepseek-harness)
[![Node](https://img.shields.io/badge/node-%5E24.22.3%20%7C%7C%20%3E%3D26.13.1-5FA04E)](https://nodejs.org)
[![pnpm](https://img.shields.io/badge/pnpm-%3E%3D9-F69220)](https://pnpm.io)

面向 DeepSeek Harness (DSH) 的工作区指令精细化截断插件：为全局 `AGENTS.md` / `CLAUDE.md`、项目根指令文件、子目录指令文件分别提供独立策略（不截断 / 按字节截断 / 完全禁用），并在浏览器内直接编辑全局指令文件。

## 为什么需要它

官方 `agent-instructions` 插件给 user-global 与 project 两条链各一份 `maxBytes` 预算。同一条链内预算超限时按"从宽泛到具体"的顺序丢弃文件——**user-global 链里的全局 `AGENTS.md` 仍最先被丢**——最后剩下的文件才做截断。你无法表达"全局守则永远不许截断"或"只限制项目 CLAUDE.md"这类需求。

`dsh-ctxlift` 用四个互相独立的策略层取代这种一刀切行为。

## 功能特性

- 四层独立策略，每层可选三种模式：
  - `unlimited`：完整保留，永不截断
  - `truncate`：保留开头 N 字节（UTF-8 边界安全，不产生乱码）
  - `disabled`：整层不注入
- 同目录候选在 trim 后内容相同且有效策略相同（模式一致，`truncate` 模式下字节预算也一致）时折叠为一份，`.local` 伴随文件与基础文件同样适用；内容不同或有效策略不同则各自保留。
- 精准投递与热更新：仅全局 `CLAUDE.md` 或面板配置（volatile）变更而官方不产消息时，下一步自动追加 `ctxlift-instructions` 替换基线；官方只给增量时提升为完整替换基线并保留官方 source 账本。清空/禁用文件只输出轻量逐文件失效说明；历史旧 token 不物理擦除，由新替换基线作废。
- 项目根探测对齐官方默认仅 `.git`（子包 `package.json` / `.dsh` 不再截停，无标记回落 cwd）；`user-global` / `agents-global` 等保留作用域目录的展示路径按平台加官方防歧义前缀与正确 scope。
- 缓存失效覆盖 `bash` / `pwsh` 与写类 `str_replace_editor`；只读 `str_replace_editor view` 不再误清缓存。工作目录解析失败时原样透传官方决策，不再把宿主启动目录规则带入会话。
- 单文件源上限：单个指令文件超过 1 MiB 时整份跳过（与宿主默认 `maxSourceBytes` 一致），`unlimited` 模式也不再无限读入，防止恶意仓库用一个超大 `AGENTS.md` 撑爆宿主内存。
- 全局文件偏好：`auto` / `agents` / `claude` / `both`——打破官方硬编码 `USER_GLOBAL_FILE='AGENTS.md'` 的限制，支持全局 `CLAUDE.md`（或两者同时注入）。
- 浏览器内在线编辑全局指令文件（`AGENTS.md` / `CLAUDE.md`），经 RPC 服务原子落盘。未创建的文件以空白草稿呈现（纯只读无副作用），保存时自动新建。
- 编辑器统一异步刷新出口：写盘后刷新失败、手动重载失败与配置保存后的自动刷新失败都展示服务端具体原因；自动重试成功后不残留刷新失败提示，自动转冲突明确提示并在磁盘回到草稿父版本后清除；无改值失焦或改回原值不留下隐藏草稿；loading 文案进入常驻 live region 并标记 `aria-busy`。
- 每个 agent 步骤上以洋葱圈方式替换官方 `agent-instructions` 消息，策略在真实会话中生效。
- 官方漂游灯笼插件图标：512x512 Retina 透明 PNG，小于 200 KiB，严格遵守 DSH 宿主 256 KiB `MAX_ICON_BYTES` 上限，由宿主自动转码为 Base64 data URL。
- 主目录边界隔离（Home Directory Boundary Isolation）：向上寻根探测到 `os.homedir()` 立即截断且绝不将主目录本身判定为项目根，彻底防止从主目录启动会话时误载 `~/CLAUDE.md`。

## 安装

需要 DSH 运行时（`npm i -g @deepseek-ai/dsh`）。以下示例使用 `web` profile，请替换为你自己的 profile 名。

同一份代码与版本同时发布为 `dsh-ctxlift` 和 scoped 别名 `@wenaixi/dsh-ctxlift`，同一 profile 二选一安装即可（不要同时装两个）。

```bash
# 安装（自动 HMR 热重载）
dsh plugin --profile <profile> add dsh-ctxlift
# 或使用 scoped 别名（代码与版本完全相同）
dsh plugin --profile <profile> add @wenaixi/dsh-ctxlift

# 卸载（使用实际安装的包名）
dsh plugin --profile <profile> remove dsh-ctxlift

# 查看装配树
dsh --profile <profile> --dump-config | grep -A2 ctxlift
```

## 配置

在设置页的插件卡片（`plugins.bundle.config` 插槽）中配置。面板分两部分：

1. **策略层**——每层一行：

   | 层 | 默认值 | 作用范围 |
   |---|---|---|
   | 全局指令（`globalPolicy`） | unlimited / 131072 字节（仅 truncate 模式生效） | `~/.dsh/AGENTS.md` / `CLAUDE.md`（由全局偏好选择）以及 `~/.agents/AGENTS.md`（始终按 AGENTS.md 读取，不受偏好影响），所有会话；`$DSH_HOME` / `$DSH_AGENTS_HOME` 会改变两个全局根的位置 |
   | 项目根 CLAUDE.md（`projectClaudePolicy`） | truncate / 65536 字节 | `<项目>/CLAUDE.md`、`CLAUDE.local.md` |
   | 项目根 AGENTS.md（`projectAgentsPolicy`） | truncate / 65536 字节 | `<项目>/AGENTS.md`、`AGENTS.local.md` |
   | 子目录指令（`subdirectoriesPolicy`） | truncate / 32768 字节 | 深层子目录中的 `AGENTS.md` / `CLAUDE.md` / `AGENTS.local.md` / `CLAUDE.local.md` |

2. **全局文件偏好**——`auto` / `agents` / `claude` / `both`，外加一个编辑器页签，可直接在浏览器中读写当前全局文件。

`truncate` 模式下，`maxBytes` 约束转义后实际注入的文本；低于 128 或非有限数值会回退该层默认值，小数向下取整。`unlimited` 模式不受字节预算限制，但仍受单文件 1 MiB 源上限约束。

配置由宿主通过官方 `ConfigForms` 通道持久化（`profiles/<name>/cordis.patch.yml`），带 revision 冲突保护。保存全局文件是插件执行的唯一用户内容写入：在独占锁内校验 `baseHash` 与当前目标，写入同目录临时文件、逐字节回读校验后再用 rename 替换目标。锁、claim 与临时文件属于辅助写入产物。

## 架构

```
src/
├── index.ts           Host 入口：导出 { name, inject, Config, apply }；
│                      组装 coordinator 并通过 ctx.plugin 挂载 RPC 服务
├── config.ts          Config Schema（schemastery，全字段 volatile、无默认值）；
│                      DEFAULT_CONFIG + resolveConfig（原生解包 volatile 访问器）
├── remote.ts          InstructionsGuardService 纯 RPC 薄适配器；
│                      @Remote('getGlobalInfo'|'saveGlobalContent'|'switchGlobalFilename')
└── engine/
    ├── render.ts      UTF-8 安全截断与分层指令渲染
    ├── files.ts       文件发现、主目录边界隔离，以及原子落盘
    │                  （saveGlobalInstructionFile 让 fs 远离 RPC 层）
    ├── cache-invalidation.ts  tools/result 的缓存失效判定（由 src/index.ts 引用）
    └── coordinator.ts agent/pre-step 洋葱圈替换、invalidateCache()、SHA-256 复合指纹（含 displayPath/category）
scripts/
├── build-client.mjs   生成 lib/client.js（window.__ModuleLoader__.load 形态）；
│                       直接复用 lib/config.js 的 DEFAULT_CONFIG 作为单一事实来源
├── update-badges.mjs  让 README 兼容性徽章与 engines.dsh 保持同源（--check 只校验）
└── generate-release-age-excludes.mjs  从 pnpm-lock.yaml 生成 pnpm-workspace.yaml 的 minimumReleaseAgeExclude（--check 只校验）
locale/                zh.json / en.json
```

关键契约（均经 DSH 真实源码核实）：

- `Config = Schema.object({...})` —— 缺 Config 只意味着没有 settings 命名空间和自动配置卡，插件仍会加载。
- 全字段 `.volatile()` 且不给 Schema 默认值，"未配置"与"显式写入"可区分。
- 宿主 RPC 端点由 `ctx.plugin(TypertRemoteService 子类)` 自动发现。
- 客户端 bundle 必须显式 `ctx.remote.$mount(...)` 自己的描述符——宿主只挂载内置官方贡献。
- 客户端需要 `inject: ['slots', 'locale', 'configForms', 'remote']`。
- 缓存失效显式化：`tools/result` 只调用 `coordinator.invalidateCache()`，绝不再用启动闭包值回滚动态 volatile 配置。

## 开发

```bash
pnpm install          # 安装 dev + peer 依赖
pnpm typecheck        # tsc --noEmit
pnpm build            # tsc 输出 lib/，scripts/build-client.mjs 生成 lib/client.js
pnpm test             # pnpm build && node --test test/*.test.mjs（单元测试全绿，含图标规范与接线测试）
pnpm test:integration # 进程内验收（6 大功能区 + 5 大功能域，verify-real-instance 已包含）
node scripts/update-badges.mjs --check                 # README 徽章与 engines.dsh 同源
node scripts/generate-release-age-excludes.mjs --check # 豁免清单与 pnpm-lock.yaml 同源
npm pack --dry-run --json                              # 只查看发布清单，不生成 tarball
```

两个验收脚本都在当前进程内运行，并由 `pnpm test:integration` 串联：import `lib/*`、在临时沙盒里构造 `Context`，不会启动任何 DSH 实例；它们不会自动构建，改动源码后要先 `pnpm build`。真实例验收是手工步骤，在隔离实例（`test-ctxlift-real` / `test-ctxlift` / `ctxlift-headless`）中进行，见 [`docs/compatibility.md`](./docs/compatibility.md) 第六节。

宿主相关检查按环境条件执行：`test/engines-range.test.mjs` 在本机装有宿主或设置 `DSH_APP_BOOT` 时用真实 DSH 判定；`test/host-state-machine.test.mjs` 在官方 0.4.0-alpha.1 组合包可用时运行真实状态机用例，缺失时跳过这部分而忠实假状态机用例始终运行。CI 会把固定的 0.4.0-alpha.1 包含装进临时前缀并设置 `CTXLIFT_REQUIRE_HOST_BOOT=1`，此时缺宿主直接失败，不会静默跳过。

## 已知限制

- **远程执行主机**：`workingDirectory.host(session)` 返回主机时，项目指令在远端文件系统中，插件原样透传官方消息，不替换也不截断。
- **缓存失效**：只会因 `write`、`edit`、`apply_patch`、`bash`、`pwsh` 与写类 `str_replace_editor` 的结果主动清缓存（只读 `view` 除外）。未知工具、MCP 或自定义工具的写入在文件 mtime 与大小都没变时不在失效白名单覆盖范围内。
- **项目根标记**：寻根只认默认的 `.git`，不读取宿主自定义的 `projectRootMarkers`。无标记时以工作目录为项目根；家目录本身不当作项目根。
- **投递状态**：每会话的插件签名只保存在进程内存（最多保留最近 256 个会话），不跨重启持久化。宿主重启或插件重载后，依赖插件独立投递的会话（例如只有全局 `CLAUDE.md`、官方不产指令消息）可能再收到一条幂等替换基线；历史中的旧指令 token 不物理擦除，由替换基线作废。
- **保存协调**：文件锁只协调本插件的保存；不守锁的外部写者仍可能在最终 rename 前抢先改写。进程崩溃遗留的 `.takeover-*` claim 不会自动回收；陈旧锁判定依赖记录的 PID 与记录年龄，PID 复用或多主机共享 `DSH_HOME` 会影响回收判断。
- **编辑器大小上限**：超过 1 MiB 的现有文件在编辑器里标记为不可读，插件也不会通过编辑器覆盖它；保存内容同样限制在 1 MiB 内。这类文件请直接在磁盘上编辑。
- **验证范围**：`pnpm test` 与 `pnpm test:integration` 都在进程内运行，不启动 DSH 实例、真实浏览器或 Typert 网关；真实 React 19 渲染/HMR、读屏播报、真实隔离实例验收与 CI Runner 环境不在这些自动化命令的覆盖内，真实例验收按 `docs/compatibility.md` 手工执行。

## 兼容性

- Node ^24.22.3 || >=26.13.1（与 DSH 宿主一致）
- DSH 运行时 `>=0.4.0-alpha.1 <=0.4.99`
- pnpm >= 9（lockfile v9）

## 许可证

MIT，全文见 [LICENSE](./LICENSE)。
