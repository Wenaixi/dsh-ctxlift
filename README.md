# dsh-ctxlift

[English](./README.md) | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.4.x-7c3aed)](https://github.com/deepseek-ai/deepseek-harness)
[![Node](https://img.shields.io/badge/node-%5E24.22.3%20%7C%7C%20%3E%3D26.13.1-5FA04E)](https://nodejs.org)
[![pnpm](https://img.shields.io/badge/pnpm-%3E%3D9-F69220)](https://pnpm.io)

A DeepSeek Harness (DSH) plugin that gives you fine-grained control over workspace instruction injection: independent truncation policies for the global `AGENTS.md` / `CLAUDE.md`, project-root instruction files, and subdirectory instruction files — plus an in-browser editor for global instruction files.

## Why

The official `agent-instructions` plugin gives the user-global chain and the project chain one `maxBytes` budget each. Within a chain, when the budget is exceeded it drops files from broadest to most specific — so the **global `AGENTS.md` in the user-global chain is still discarded first** — and only truncates what is left. There is no way to say "never truncate the global rules" or "cap only the project `CLAUDE.md`".

`dsh-ctxlift` replaces that one-size-fits-all behavior with four independent policy layers.

## Features

- Four independent policy layers, each with its own mode:
  - `unlimited` — keep the whole file, never truncate
  - `truncate` — keep the first N bytes (UTF-8 safe, no broken characters)
  - `disabled` — do not inject this layer at all
- Candidates in the same directory are folded into one when they trim to the same content and share the same effective policy (mode, and byte cap in `truncate` mode), including `.local` companion files and their base file; different content or different effective policies stay separate.
- Precise delivery and hot refresh: when only global `CLAUDE.md` or volatile panel configuration changes and the official layer emits no message, the next step appends an independent `ctxlift-instructions` replacement baseline; official deltas are promoted to a full replacement baseline when plugin-level state changes while official `source` bookkeeping is preserved. Emptied/disabled files get lightweight per-file invalidation notices; old tokens remain in history and are superseded by the replacement baseline.
- Project root detection aligns with the official `.git`-only default (nested `package.json` / `.dsh` no longer stop traversal; no marker falls back to cwd); reserved scopes such as `user-global` / `agents-global` receive the official platform-specific anti-ambiguity prefix and scope.
- Cache invalidation covers `bash` / `pwsh` and write-mode `str_replace_editor`; read-only `str_replace_editor view` no longer flushes the cache. Working-directory resolution failures pass the official decision through unchanged instead of injecting rules from the host startup directory.
- Per-file source cap: a single instruction file larger than 1 MiB is skipped entirely (matching the host's default `maxSourceBytes`), even in `unlimited` mode, so a hostile repository cannot exhaust host memory with one huge `AGENTS.md`.
- Global file preference: `auto` / `agents` / `claude` / `both` — breaks the official hardcoded `USER_GLOBAL_FILE='AGENTS.md'` limit and supports a global `CLAUDE.md` (or both files at once).
- In-browser editor for global instruction files (`AGENTS.md` / `CLAUDE.md`) with atomic writes through an RPC service. Missing files open as clean empty drafts with zero disk side effects and are created automatically on save.
- Unified async refresh path in the editor: failed post-save refreshes, manual reload failures and failed refreshes after configuration saves show the concrete server reason; successful automatic retries leave no stale refresh-failure notice, automatic conflict transitions show an explicit notice cleared once disk returns to the draft's parent version; no-op blur or selecting the original preference leaves no hidden draft; loading text enters a persistent live region with `aria-busy`.
- Onion-skin replacement of the official `agent-instructions` messages on every agent step, so your policies take effect in real sessions.
- Official drifting lantern plugin icon: 512x512 Retina transparent PNG under 200 KiB, strictly complying with DSH 256 KiB `MAX_ICON_BYTES` limit and auto-converted by host to Base64 data URL.
- Home directory boundary isolation: project root traversal stops at `os.homedir()` and never treats the home directory as a project root, preventing unintended loading of `~/CLAUDE.md` when starting sessions from the user home.

## Install

Requires the DSH runtime (`npm i -g @deepseek-ai/dsh`). Examples use the `web` profile; substitute your own profile name.

The same code and version are published under both `dsh-ctxlift` and the scoped alias `@wenaixi/dsh-ctxlift`; choose one name per profile (do not install both).

```bash
# Install (automatic HMR reload)
dsh plugin --profile <profile> add dsh-ctxlift
# Or the scoped alias (identical code and version)
dsh plugin --profile <profile> add @wenaixi/dsh-ctxlift

# Remove (use the name you installed)
dsh plugin --profile <profile> remove dsh-ctxlift

# Inspect composed patch tree
dsh --profile <profile> --dump-config | grep -A2 ctxlift
```

## Configuration

Open the plugin card in the settings page (the `plugins.bundle.config` slot). The panel has two parts:

1. **Policy layers** — one row per layer:

   | Layer | Default | Scope |
   |---|---|---|
   | Global (`globalPolicy`) | unlimited, 131072 bytes (the byte cap only applies in truncate mode) | `~/.dsh/AGENTS.md` / `CLAUDE.md` (chosen by the global preference) plus `~/.agents/AGENTS.md` (always read as AGENTS.md, independent of the preference), every session; `$DSH_HOME` / `$DSH_AGENTS_HOME` relocate the two roots |
   | Project root CLAUDE.md (`projectClaudePolicy`) | truncate, 65536 bytes | `<project>/CLAUDE.md`, `CLAUDE.local.md` |
   | Project root AGENTS.md (`projectAgentsPolicy`) | truncate, 65536 bytes | `<project>/AGENTS.md`, `AGENTS.local.md` |
   | Subdirectories (`subdirectoriesPolicy`) | truncate, 32768 bytes | `AGENTS.md` / `CLAUDE.md` / `AGENTS.local.md` / `CLAUDE.local.md` in nested subdirectories |

2. **Global file preference** — `auto` / `agents` / `claude` / `both`, plus an editor tab that reads and writes the active global file directly from the browser.

In `truncate` mode, `maxBytes` applies to the escaped text that is injected; values below 128 or non-finite values fall back to that layer's default, and fractional values are floored. The byte cap does not apply in `unlimited` mode, but the 1 MiB per-file source cap still does.

Configuration is persisted by the host through the official `ConfigForms` channel (`profiles/<name>/cordis.patch.yml`), with revision conflict protection. Saving a global file is the only user-content write performed by the plugin: under an exclusive lock it checks `baseHash` and the current target, writes a same-directory temporary file, verifies it byte-for-byte, and then replaces the target with rename. Lock, claim and temporary files are auxiliary write artifacts.

## Architecture

```
src/
├── index.ts           Host entry: exports { name, inject, Config, apply };
│                      assembles the coordinator and mounts the RPC service via ctx.plugin
├── config.ts          Config Schema (schemastery, all fields volatile, no defaults);
│                      DEFAULT_CONFIG + resolveConfig (natively unwraps volatile accessors)
├── remote.ts          InstructionsGuardService extends TypertRemoteService, a thin RPC
│                      adapter: @Remote('getGlobalInfo'|'saveGlobalContent'|'switchGlobalFilename')
└── engine/
    ├── render.ts      UTF-8-safe truncation and granular instruction rendering
    ├── files.ts       discovery, home boundary isolation, and atomic persistence
    │                  (saveGlobalInstructionFile keeps fs out of the RPC layer)
    ├── cache-invalidation.ts  decides when tools/result invalidates the render cache
    │                  (imported by src/index.ts)
    └── coordinator.ts agent/pre-step onion-skin replacement, invalidateCache(),
                       SHA-256 composite cache signature (workspaceDir + path + displayPath + category + length + digest)
scripts/
├── build-client.mjs   Generates lib/client.js as a window.__ModuleLoader__.load bundle;
│                      reuses DEFAULT_CONFIG from lib/config.js as the single source of truth
├── update-badges.mjs  Keeps README compatibility badges in sync with engines.dsh (--check to verify)
└── generate-release-age-excludes.mjs  Generates pnpm-workspace.yaml minimumReleaseAgeExclude from pnpm-lock.yaml (--check to verify)
locale/                zh.json / en.json
```

Key contracts (verified against DSH source):

- `Config = Schema.object({...})` — a missing Config only means no settings namespace and no auto-generated config card; the plugin still loads.
- All fields are `.volatile()` without Schema defaults, so "unconfigured" is distinguishable from an explicit write.
- Host RPC endpoints are discovered automatically from the `TypertRemoteService` subclass mounted via `ctx.plugin(...)`.
- The client bundle must explicitly `ctx.remote.$mount(...)` its descriptors — the host only mounts the built-in official contributions.
- The client needs `inject: ['slots', 'locale', 'configForms', 'remote']`.
- Cache invalidation is explicit: `tools/result` calls `coordinator.invalidateCache()`, never `updateConfig(...)`, so dynamic volatile config is never reverted to the startup closure value.

## Development

```bash
pnpm install          # installs dev + peer dependencies
pnpm typecheck        # tsc --noEmit
pnpm build            # tsc into lib/, scripts/build-client.mjs generates lib/client.js
pnpm test             # pnpm build && node --test test/*.test.mjs (unit tests all green, including icon + wiring contracts)
pnpm test:integration # in-process acceptance: 6 integration areas + 5 feature domains (verify-real-instance included)
node scripts/update-badges.mjs --check                 # README badges match engines.dsh
node scripts/generate-release-age-excludes.mjs --check # release-age excludes match pnpm-lock.yaml
npm pack --dry-run --json                              # inspect the publish manifest without creating a tarball
```

Both acceptance scripts run in-process and are chained by `pnpm test:integration`: they import `lib/*` and build a `Context` inside a temp sandbox, and never start a DSH instance; run `pnpm build` first after changing source files because these scripts do not rebuild. Real-instance acceptance is a manual step on isolated profiles (`test-ctxlift-real` / `test-ctxlift` / `ctxlift-headless`), documented in [`docs/compatibility.md`](./docs/compatibility.md) section 6.

Host-related checks are conditional by design: `test/engines-range.test.mjs` uses a real DSH host when one is installed or `DSH_APP_BOOT` points to it; `test/host-state-machine.test.mjs` runs the official 0.4.0-alpha.1 package combination when available and skips those cases when it is missing, while always running its fake-state-machine cases. CI installs the pinned 0.4.0-alpha.1 packages into a temporary prefix and sets `CTXLIFT_REQUIRE_HOST_BOOT=1` so a missing host fails instead of silently skipping.

## Known limitations

- **Remote execution hosts:** when `workingDirectory.host(session)` returns a host, project instructions live on the remote filesystem, so the plugin passes the official messages through unchanged instead of truncating them.
- **Cache invalidation:** the cache is proactively cleared only for `write`, `edit`, `apply_patch`, `bash`, `pwsh` and write-mode `str_replace_editor` results (read-only `view` is excluded). Writes by unknown, MCP or custom tools are not covered when the file's mtime and size do not change.
- **Project root marker:** root detection uses the default `.git` marker only; custom host `projectRootMarkers` are not read. Without a marker, the working directory is used as the project root, except that the home directory itself yields no project root.
- **Delivery state:** the per-session plugin signature is kept in process memory (bounded to the 256 most recently seen sessions) and is not persisted. After a host restart or plugin reload, plugin-delivered sessions (such as a global `CLAUDE.md` with no official instruction message) can receive one additional replacement baseline. Older instruction tokens remain in conversation history and are superseded by that baseline.
- **Save coordination:** the file lock coordinates plugin saves only. An external writer that ignores the lock can still race the final rename, and `.takeover-*` claim files left by a crash are not reclaimed automatically. Lock staleness relies on the recorded PID and record age, so PID reuse or shared `DSH_HOME` across hosts can affect recovery.
- **Editor size limit:** an existing file larger than 1 MiB is marked unreadable in the editor and is never overwritten through the editor; saved content is also limited to 1 MiB. Edit such files directly on disk.
- **Verification scope:** `pnpm test` and `pnpm test:integration` run in-process and do not start DSH, a browser or the Typert gateway. Real React 19 rendering/HMR, screen-reader announcements, real profile acceptance and the CI runner environment are outside those automated commands; real-instance acceptance is manual per `docs/compatibility.md`.

## Compatibility

- Node ^24.22.3 || >=26.13.1 (same range as the DSH host)
- DSH runtime `>=0.4.0-alpha.1 <=0.4.99`
- pnpm >= 9 (lockfile v9)

## License

MIT. Full text in [LICENSE](./LICENSE).
