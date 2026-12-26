# 贡献指南

欢迎为 dsh-ctxlift 贡献代码、文档或问题反馈。以下约定能让你快速上手，也让我们保持一致的工程质量。

## 开发环境

- Node ^24.22.3 || >=26.13.1（与 DSH 宿主一致），pnpm >= 9
- 24 是 DSH 0.4.0-alpha.1 线的最低支持主版本（CI 也只跑 24），更低版本不在支持范围内
- 克隆后 `pnpm install`（会安装 dev 与 peer 依赖）
- `pnpm typecheck` / `pnpm build` / `pnpm test` 分别对应类型检查、构建（tsc + build-client）与单元测试（含图标规范）；`pnpm test` 会先构建再跑测试，保证测的是当前源码而不是已提交的旧 `lib/` 产物
- 进程内集成验收：`pnpm test:integration` 串联 `test/e2e/isolated-real-acceptance.mjs`（6 大功能区）与 `test/verify-real-instance.mjs`（5 大域/13 项）；两个脚本直接 import `lib/*`，改动源码后先 `pnpm build`。其中 `verify-real-instance` 覆盖 RPC 原子落盘、SHA-256 复合指纹、ModuleLoader 契约；`baseHash` / `contentHash` 才是 SHA-1 内容哈希
- 发布前另跑：`node scripts/update-badges.mjs --check`（README 徽章与 `engines.dsh` 同源）、`node scripts/generate-release-age-excludes.mjs --check`（`pnpm-workspace.yaml` 豁免清单与 `pnpm-lock.yaml` 同源）、`npm pack --dry-run --json`（核对 tarball 清单，不生成 tgz）；前两项也在 `test/release-gates.test.mjs` 中校验
- 真实例验收是手工步骤：按 `docs/compatibility.md` 第六节在隔离实例（`test-ctxlift-real` / `test-ctxlift` / `ctxlift-headless`）中进行；上述进程内脚本都不会启动 DSH 实例或浏览器
- 权威兼容判定与真实状态机组合用例会动态加载 DSH 伴随包，版本不硬编码（测试输出会打印实际版本）；本地可装全局 DSH，或用 `DSH_APP_BOOT` 指向 `dsh-app-boot/lib/index.js`。CI 把固定版本的 `@deepseek-ai/dsh-app-boot@0.4.0-alpha.1`、`@deepseek-ai/dsh-agent-instructions@0.4.0-alpha.1` 与 `@deepseek-ai/cosmokit@1.10.2-alpha.4` 装进同一临时前缀，并用 `CTXLIFT_REQUIRE_HOST_BOOT=1` 分别强制执行权威判定与真实状态机组合用例（缺宿主直接失败，不会静默跳过）；本机没有宿主包时真实状态机用例才受控跳过，另有忠实假状态机用例始终运行。

## 提交规范

- 提交信息使用英文，遵循 Conventional Commits（`feat:` / `fix:` / `docs:` / `refactor:` / `chore:` 等），可带简短说明。
- 每个小改动独立提交，保持提交粒度小、可回溯。

## 代码约定

- 代码注释使用简体中文，文档不使用 emoji。
- 保持改动最小、职责单一；不添加未要求的功能或抽象。
- 修改引擎逻辑（`src/engine/`）时，请同步更新或补充 `test/` 下的对应单测。
- 关键契约（Config 缺省只影响 settings 命名空间、volatile 语义、RPC 端点自动发现、客户端 `$mount` 等）记录在 `docs/compatibility.md` 与本文，改动涉及这些契约时请一并维护。

## 问题反馈

提交 Issue 时请说明：

- DSH 运行时版本（`dsh --version`）与 profile 形态（web / headless）
- 复现步骤与预期行为
- 相关配置与日志

## 发布流程

- 版本号遵循 SemVer。发布由 tag（`v*`）触发 `.github/workflows/publish.yml`，先确保版本号已在 `package.json` 中更新并写入 `CHANGELOG.md`。
- 发布前跑完整门禁：`pnpm typecheck`、`pnpm build`、`pnpm test`、`pnpm test:integration`、`node scripts/update-badges.mjs --check`、`node scripts/generate-release-age-excludes.mjs --check`、`npm pack --dry-run --json`。
- 双包名同源发布：同一版本同时发布 `dsh-ctxlift` 与 `@wenaixi/dsh-ctxlift`（`scripts/pack-variant.mjs` 生成 scoped 变体，`scripts/check-variant-tarball.mjs` 自检包名/寻址字段）；CI 与 `publish.yml` 在主包之前预检变体 tarball，变体保持 patch id / NS 为 `dsh-ctxlift` 稳定。
- 含破坏性变更时不能按 patch 发布：仓库发布门禁要求 `CHANGELOG.md` 的 `[Unreleased]` 段首写出「下一版：X.Y.Z」，且 `X.Y.Z` 必须比当前版本递增 minor 或 major，例如 `engines.node` 收窄、停止支持 Node 20/22 这类变更。
