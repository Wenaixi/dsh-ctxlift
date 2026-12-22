/**
 * 渲染缓存失效判定：哪些工具执行结果会让 AGENTS.md/CLAUDE.md 的内容可能变化。
 *
 * tools/result 事件的真实签名是 (exec, result)，工具名在 exec.name 上
 * （dsh-tools/lib/types/events.d.ts:48 + contracts.d.ts 的 ToolExecution.name）。
 * 旧实现读 event.tool.name 这类不存在的字段，判断恒为 false，缓存永不失效。
 */

/**
 * 会改动工作区指令文件的工具。取自官方注册清单：
 * - dsh-tool-fs：write / edit / apply_patch；
 * - shell 工具：bash / pwsh 可通过重定向、sed 或脚本改写 AGENTS.md / CLAUDE.md；
 * - dsh-tool-str-replace-editor：str_replace_editor（name 见
 *   packages/fs/tool-str-replace-editor/src/index.ts 的注册处，
 *   create / str_replace / insert 三种写法都能改 AGENTS.md / CLAUDE.md；
 *   只读 view 不改文件，不得触发全进程缓存失效）。
 *
 * 漏掉任何一个，对应工具改完指令文件后渲染缓存都不会失效，且完全不报错。
 * ponytail: 仍是已知写工具白名单，未知/MCP/自定义工具不会失效；若宿主新增
 * shell 工具或要求全覆盖，再改为对非只读工具保守失效。
 */
export const FILE_WRITE_TOOLS: ReadonlySet<string> = new Set([
  'write',
  'edit',
  'apply_patch',
  'bash',
  'pwsh',
  'str_replace_editor',
])

/**
 * 判断一次工具执行是否应触发指令渲染缓存失效。
 *
 * @param exec - tools/result 的第一个参数（ToolExecution 快照）
 * @returns 命中写工具时为 true；空输入或未知工具为 false
 */
export function shouldInvalidateCache(
  exec: { name?: unknown; arguments?: { command?: unknown } } | undefined | null
): boolean {
  if (exec === undefined || exec === null) return false
  const name = exec.name
  if (typeof name !== 'string' || !FILE_WRITE_TOOLS.has(name)) return false
  if (name === 'str_replace_editor' && exec.arguments?.command === 'view') return false
  return true
}
