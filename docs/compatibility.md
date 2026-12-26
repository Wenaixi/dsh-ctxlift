# 宿主版本兼容性（Compatibility）

本文回答一个问题：**这个插件能在哪些 DeepSeek Harness 版本上跑，以及升级宿主时该看什么。**

## 一、兼容声明的真实判定规则

DSH 宿主用 `@deepseek-ai/dsh-app-boot` 的 `evaluatePluginCompatibility` 判定插件是否可加载，规则只有两条：

1. **有 `engines.dsh` 时，只看它** —— `peerDependencies` 被完全跳过。
2. **没有 `engines.dsh` 时**，才遍历 `peerDependencies`，且只挑名字以 `@deepseek-ai/dsh` 开头或 `@deepseek-ai/dsh-` 为前缀的项。

由此推出两个容易踩的坑：

- `@deepseek-ai/cordis`、`@deepseek-ai/schemastery` 这类前缀不符的 peer **完全不参与判定**；
- 缺 `engines.dsh` 不等于「被放行」，而是换成 peer 口径——若 peer 里写的是 `"*"` 这种恒真值，等于零校验。

本插件声明 `engines.dsh: ">=0.4.0-alpha.1 <=0.4.99"`，因此判定只看这一条，与 peer 无关。

该区间只放行 0.4 线：从 `0.4.0-alpha.1` 起（含 alpha、rc 与正式版）到 `0.4.99` 为止；
`0.4.0-alpha.1` 以下的一切版本、旧 0.3 线（含 `0.3.0-rc.4`）以及 `0.5.0` 起均拒绝。
下界必须写 `-alpha.1` 而不能写 `>=0.4.0`：字面 `>=0.4.0` 在 `includePrerelease: true`
判定下会拒掉 `0.4.0-alpha.1`（与旧线字面 `>=0.3.0` 拒掉 `0.3.0-rc.2` 是同一类错误）。

历史错误写法（实测，宿主判定同为 `includePrerelease: true`）：

- `<=0.2.3-alpha.4`（当时正在跑的版本）：实测 `semver.satisfies('0.2.3-alpha.5', range, { includePrerelease: true }) === false`；
- `0.3.0-rc.1`（无比较符）：只匹配完全相同的那一版，实测 `0.3.0-alpha.1` 被拒；
- `<0.3.0-0`（作下界无关）：下界 `-0` 的语义与排他上界 `-0` 完全不同，不能混用；
- `<0.3.0`（宽松上界）：只放行预发布，实测**错误拒绝 `0.3.0` 正式版**；
- 字面 `>=0.3.0`（无 `-0`）：实测**错误拒绝 `0.3.0-rc.2`**。

预发布版本必须用 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })` 才判得对。

## 二、运行时版本从哪来

`dsh --version` 输出的不是 CLI 包自身的版本，而是**安装侧 `dsh-app-boot` 的 `package.json.version`**：

```
getDshRuntimeVersion() → new URL('../package.json', import.meta.url)
```

所以「升级了 CLI」与「判定基准变成新版」必须分开核验——只有 app-boot 一起升上去，闸门用的版本才真的变了。

## 三、本插件依赖的宿主契约

| 契约 | 由谁提供 | 用途 | 稳定性 |
| --- | --- | --- | --- |
| `agent/pre-step` 事件（prepend） | `@deepseek-ai/dsh-agent` | 洋葱圈最外层拦截，`await next()` 后改写官方注入的消息 | 稳定 |
| `PreStepDecision` 两分支 | `@deepseek-ai/dsh-agent` | `{kind:'reject'}` 与 `{kind:'enter', messages}` 必须都守卫 | 稳定 |
| `agent-instructions` 消息形状 | `@deepseek-ai/dsh-agent-instructions` | `content: [{type:'text'}]` + `source.kind === 'agent-instructions'` | 稳定 |
| `ctx.get('workingDirectory')` / `ensure` | 宿主核心 | 取会话真实工作目录（不声明 inject，零阻碍激活）；有服务且有 agent 时解析失败原样透传官方决策 | 稳定 |

**为什么用可选访问取 `workingDirectory` 而不是 `inject`**：`inject` 里缺任一服务会让整个 fiber 不激活，插件就完全不工作了。用 `ctx.get()` 读取可以做到「服务在就用，不在就降级」。

有 `workingDirectory` 服务且有 agent 时，插件先 `get` 并要求返回真实存在的目录，否则走 `ensure`；仍拿不到有效目录、或出现非 `AbortError` 的异常时，原样透传官方决策，不回退到 `process.cwd()`，以免把宿主启动目录的规则注入会话。只有服务缺失或无 agent 时才以 `process.cwd()` 兜底；`AbortError` 继续上抛。远程执行主机（`workingDirectory.host(session)` 返回值非空）整链 bypass，项目指令由官方按远端文件系统处理。

## 四、升级宿主后的核验清单

1. `pnpm test:integration` —— 进程内集成验收（串联 `test/e2e/isolated-real-acceptance.mjs` 6 大功能域与 `test/verify-real-instance.mjs` 5 大域；两者均为进程内，不是真实例验收；真实例验收见本文第六节的手工隔离步骤；脚本直接 import `lib/*`，改过源码先执行 `pnpm build`）
2. `pnpm test` —— 单元测试全绿（含构造契约、接线、编辑器/引擎一致性回归）
3. 用全新 `DSH_HOME`（如 `/tmp/dsh-verify-$(date +%s)`）派生隔离 profile 并启动，确认输出无 `skipping profile bundle` / `disabling profile plugin`（`incompatible`、`ERR_MODULE_NOT_FOUND` 同为 0）；验证目录用后即弃，不触碰正在服务的实例
4. 打开设置面板，确认全局文件编辑器可读写（这一步验的是 RPC 与 remote 链路）
5. `node scripts/update-badges.mjs --check` 与 `node scripts/generate-release-age-excludes.mjs --check` —— 徽章和供应链豁免清单分别与 `engines.dsh`、`pnpm-lock.yaml` 一致

## 五、已知的宿主行为差异

### 5.1 `ctx.plugin(Service, config)` 只传一个参数

cordis 把 `config` 交给构造函数的**第二个参数**，第三参恒为 `undefined`。本插件曾因此让 `getPreference` 落空、静默退回 `'auto'`，症状是编辑器显示的全局文件与引擎实际加载的不一致。

修法：构造改为接受 options 对象（并保留字符串位置传法作向后兼容），已由两条回归测试锁死。

### 5.2 profile 内的旧版官方包会遮蔽安装侧

模块解析在 profile 层是**本地优先**：先搜 profile 的 `node_modules`，命中即直接用，不再看安装侧。所以升级 CLI 后，profile 里残留的旧官方包仍会被优先加载。

- 带 `@deepseek-ai/dsh*` 精确 peer 的旧包 → 被闸门判不兼容，有 stderr 提示；
- 只带 `cordis` peer 的旧包 → **闸门不看它，静默加载旧代码**，最难发现。

处置：升级宿主后，把 profile 里不在安装侧依赖树中的官方包移除，让解析回落到安装侧。

## 六、隔离实例验收环境（真实例，手工）

真实例验收是手工步骤，两个进程内脚本（`test/e2e/isolated-real-acceptance.mjs` 与
`test/verify-real-instance.mjs`）都不启动 DSH 实例。每个验收都使用全新的 `DSH_HOME`
（如 `/tmp/dsh-verify-$(date +%s)`）派生隔离 profile，验证目录用后即弃，绝不触碰
正在为用户服务的主实例（`~/.dsh`、桌面版或正在使用的 CLI / TUI 会话）。

| profile | 形态 | 验收内容 |
| --- | --- | --- |
| `test-ctxlift-real` | 全新隔离实例（junction 直通当前工作区） | `--dump-config` 命中 `# == dsh-ctxlift`；真机冷装配与元数据解析 |
| `test-ctxlift` | Web | Web 卡片、RPC、HMR 与设置面板交互 |
| `ctxlift-headless` | Headless | 真实会话中 agent 步骤的洋葱圈截断与多策略注入 |

## 七、关键契约维护清单

以下契约改动时需同步维护本文档与 `CONTRIBUTING.md`：

- **Config 可缺省**：插件不导出 `Config` 时，宿主只是没有 settings 命名空间和自动生成的配置卡，插件照常加载（cordis 的 `resolveConfig` 在运行时没有 `Config` 时原样返回配置）。
- **全字段 volatile**：所有配置字段都是 `.volatile()` 且不给 Schema 默认值，「未配置」与「显式写入」可区分。
- **RPC 自动发现**：宿主 RPC 端点由 `ctx.plugin(TypertRemoteService 子类)` 自动发现；客户端必须显式 `ctx.remote.$mount(...)` 自己的描述符，宿主只挂载内置官方贡献。
- **只读选择无副作用**：`switchGlobalFilename` 是纯只读操作，绝不写占位文件。
- **全局文件防篡改**：在正式环境跑测试前必须备份并校验全局指令文件，测试后还原。

## 八、已知限制

- **远程执行主机**：`workingDirectory.host(session)` 返回主机时，插件本机的文件发现不适用，原样透传官方 `agent-instructions` 消息；远程项目指令不经过本插件的截断策略。
- **自定义项目根标记**：寻根只按官方默认的 `.git` 标记，未读取宿主解析出的自定义 `projectRootMarkers`。
- **缓存失效白名单**：主动失效只覆盖 `write` / `edit` / `apply_patch` / `bash` / `pwsh` 与写类 `str_replace_editor`（`view` 除外）；未知、MCP、自定义工具在文件 mtime 与大小都不变时不触发失效。
- **会话状态**：插件级会话签名只保存在进程内存中（上限 256 个会话）；宿主重启或插件重载后，依赖插件独立投递的会话会再得到一条幂等替换基线。历史旧 token 不物理擦除。
- **保存锁边界**：锁只协调本插件的保存，不守锁的外部写者仍可与最终 rename 竞争；崩溃遗留的 `.takeover-*` claim 不自动回收；PID 复用或跨主机共享 `DSH_HOME` 会影响陈旧锁判定。
- **单文件上限**：超过 1 MiB 的指令文件不读取（`unlimited` 同样跳过）；超过上限的现有全局文件在编辑器中标记为不可读且不允许保存覆盖。
- **未自动验证的范围**：`pnpm test`、`pnpm test:integration` 均为进程内测试，不启动真实 DSH 实例、浏览器或 Typert 网关；真实 React 19 渲染/HMR、读屏播报、真实隔离实例与 CI Runner 环境不在这些本地命令的覆盖内。
