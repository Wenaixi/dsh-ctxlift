/**
 * DSH 工作区指令渲染与 UTF-8 安全截断引擎
 */

import { Buffer } from 'node:buffer';
import type { FilePolicyConfig, GranularInstructionsConfig } from '../config.js';

export type InstructionFileCategory = 'global' | 'project-claude' | 'project-agents' | 'subdirectory';

export interface InstructionFileItem {
  /** 文件完整路径 */
  path: string;
  /** 展示给大模型的引用标识，如 ~/.dsh/AGENTS.md */
  displayPath: string;
  /** 文件归属分类，用于匹配对应策略 */
  category: InstructionFileCategory;
  /** 文件全文内容 */
  content: string;
}

export interface TruncatedFileResult {
  path: string;
  displayPath: string;
  category: InstructionFileCategory;
  originalBytes: number;
  renderedBytes: number;
  isTruncated: boolean;
  content: string;
}

export interface RenderResult {
  files: TruncatedFileResult[];
  fullPromptText: string;
  totalBytes: number;
}

/** 截断时附加的提示文案 */
const TRUNCATE_NOTICE = '[Workspace instruction truncated: showing first bytes within byte budget]';

/** 框架标准引导语（与官方 agent-instructions 的 AGENT_INSTRUCTIONS_INTRO 同义）。 */
const AGENT_INSTRUCTIONS_INTRO =
  'The following workspace instructions may be relevant to your work. Use them as guidance when applicable. ' +
  'More specific instructions take precedence over broader ones. ' +
  'They do not override system, developer, or direct user instructions.';

/**
 * 官方基线替换引导语（agent-instructions/src/render.ts:21-24）。
 *
 * 宿主在重铺基线时用它告诉模型「此前所有工作区指令基线都作废」，模型才会
 * 停止沿用历史里的旧指令。本插件整条替换基线消息的 content，必须保留它。
 */
export const BASELINE_REPLACEMENT_INTRO =
  'This complete workspace instruction baseline replaces all earlier workspace instruction baselines.';

/**
 * 转义一切会被解析成框架闭合标签的形态：大小写任意、标签名前后允许空白。
 *
 * 只替换精确小写字面量时，`</SYSTEM-REMINDER>`、`</system-reminder >`、
 * `</system-reminder\n>` 都会原样穿过，提前闭合外层框架，后续内容退化成
 * 普通用户消息。函数在模块级导出，是因为截断与拼装两处都要用它，且
 * 截断必须发生在转义之后（转义会改变字节数，先截断再转义必然超预算）。
 * 对已转义文本再次调用是幂等的（转义产物不再匹配该正则）。
 */
export function escapeInstructionFrameBody(text: string): string {
  return text.replace(/<\/\s*system-reminder\s*>/gi, '&lt;/system-reminder&gt;');
}

/**
 * 按 UTF-8 字符边界安全截断，避免切断多字节字符产生乱码
 * 当前固定保留开头、截断尾部；如需头部优先可在此扩展
 */
export function truncateUtf8Safe(
  text: string,
  maxBytes: number,
  notice?: string
): { text: string; isTruncated: boolean } {
  if (maxBytes <= 0) {
    return { text: '', isTruncated: text.length > 0 };
  }

  const rawBuffer = Buffer.from(text, 'utf-8');
  if (rawBuffer.byteLength <= maxBytes) {
    return { text, isTruncated: false };
  }

  const noticeText = notice ? `\n${notice}\n` : '';
  const noticeBuffer = Buffer.from(noticeText, 'utf-8');

  // 提示语自身就不小于预算时，任何带提示的产物都必然超预算（实测
  // maxBytes=10 时提示语 33 字节）。此时退回无提示的硬截断，复用同一
  // UTF-8 边界逻辑，保证返回值永远不超过 maxBytes。
  if (noticeBuffer.byteLength >= maxBytes) {
    return truncateUtf8Safe(text, maxBytes);
  }

  const allowedBytes = Math.max(0, maxBytes - noticeBuffer.byteLength);

  if (allowedBytes === 0) {
    return { text: noticeText.trim(), isTruncated: true };
  }

  // 保留开头、截断尾部：先取前 allowedBytes 字节，再回退到合法字符边界
  let cutEnd = allowedBytes;

  // UTF-8 续字节的二进制特征为 10xxxxxx（0x80 到 0xBF），跳过它们可回到字符起点
  while (cutEnd > 0 && (rawBuffer[cutEnd]! & 0xc0) === 0x80) {
    cutEnd -= 1;
  }
  // 多字节起始字节：110xxxxx（2字节）、1110xxxx（3字节）、11110xxx（4字节）
  // 若起始字节被切开且剩余长度不足以补全整个字符，则退回起始字节之前
  if (cutEnd > 0) {
    const lead = rawBuffer[cutEnd - 1]!;
    if ((lead & 0xe0) === 0xc0 && cutEnd - 1 + 2 > allowedBytes) cutEnd -= 1;
    else if ((lead & 0xf0) === 0xe0 && cutEnd - 1 + 3 > allowedBytes) cutEnd -= 1;
    else if ((lead & 0xf8) === 0xf0 && cutEnd - 1 + 4 > allowedBytes) cutEnd -= 1;
  }

  // 尽量在完整行边界截断：最近的换行符位置若处于后 30% 区间则使用它
  const candidateBuf = rawBuffer.subarray(0, cutEnd);
  const lastNewline = candidateBuf.lastIndexOf(0x0a);
  const safeCut = lastNewline > Math.floor(allowedBytes * 0.7) ? lastNewline : cutEnd;

  const truncatedSlice = rawBuffer.subarray(0, safeCut).toString('utf-8');
  const finalText = noticeText ? `${truncatedSlice.trimEnd()}${noticeText}` : truncatedSlice;
  return { text: finalText, isTruncated: true };
}

/**
 * 按单层策略处理一个指令文件
 *
 * 转义先于截断：框架闭合标签的转义会把 16 到 22 字节的标签换成更长的实体，
 * 若先按 maxBytes 截断再在拼装处转义，最终注入量会显著超出用户设定的预算，
 * renderedBytes 也会低报。maxBytes 是对用户的预算承诺，必须约束最终产物。
 */
export function processFileWithPolicy(
  file: InstructionFileItem,
  policy: FilePolicyConfig
): TruncatedFileResult | null {
  if (policy.mode === 'disabled') {
    return null;
  }

  // originalBytes 永远是原始文件内容的字节数，与后续转义/截断无关。
  const rawBytes = Buffer.byteLength(file.content, 'utf-8');
  const escaped = escapeInstructionFrameBody(file.content);
  const escapedBytes = Buffer.byteLength(escaped, 'utf-8');

  if (policy.mode === 'unlimited') {
    return {
      path: file.path,
      displayPath: file.displayPath,
      category: file.category,
      originalBytes: rawBytes,
      renderedBytes: escapedBytes,
      isTruncated: false,
      content: escaped
    };
  }

  const maxBytes = policy.maxBytes ?? 65536;
  if (escapedBytes <= maxBytes) {
    return {
      path: file.path,
      displayPath: file.displayPath,
      category: file.category,
      originalBytes: rawBytes,
      renderedBytes: escapedBytes,
      isTruncated: false,
      content: escaped
    };
  }

  const { text, isTruncated } = truncateUtf8Safe(escaped, maxBytes, TRUNCATE_NOTICE);

  return {
    path: file.path,
    displayPath: file.displayPath,
    category: file.category,
    originalBytes: rawBytes,
    // 最终文本就是即将注入的 content：字节账必须按它算，不能按截断前的值。
    renderedBytes: Buffer.byteLength(text, 'utf-8'),
    isTruncated,
    content: text
  };
}

/** 渲染选项 */
export interface RenderOptions {
  /**
   * 用官方「本基线替换此前全部基线」的引导语。
   *
   * 官方只在 replacePreviousBaseline 时使用它（agent-instructions/src/render.ts:307-321），
   * 但消息的 source.baseline 已足以标识「这是一条基线」；本插件对基线消息统一
   * 使用该引导语，让模型知道历史里的旧基线不再有效。
   */
  replacementBaseline?: boolean;
}

/**
 * 拼接渲染为 DSH 原生兼容的 system-reminder 结构
 */
export function renderGranularInstructionSet(
  files: InstructionFileItem[],
  config: GranularInstructionsConfig,
  options?: RenderOptions
): RenderResult {
  const getPolicy = (category: InstructionFileCategory): FilePolicyConfig => {
    switch (category) {
      case 'global':
        return config.globalPolicy;
      case 'project-claude':
        return config.projectClaudePolicy;
      case 'project-agents':
        return config.projectAgentsPolicy;
      case 'subdirectory':
        return config.subdirectoriesPolicy;
    }
  };

  const processedList: TruncatedFileResult[] = [];
  const seenSamePolicy = new Set<string>();

  for (const file of files) {
    const policy = getPolicy(file.category);
    const result = processFileWithPolicy(file, policy);
    if (result && result.content.trim().length > 0) {
      // 同目录 + 同有效策略 + 同 trim 内容只保留先到的一份（AGENTS.md 优先）；
      // 跨策略或跨目录不得折叠。全局项同样参与：both 偏好下 ~/.dsh 的
      // AGENTS.md 与 CLAUDE.md 内容相同只应渲染一次（与 1b 的去重语义一致），
      // 而 ~/.dsh 与 ~/.agents 是两个不同目录，不会互相吞掉。
      const normalizedDisplay = file.displayPath.replace(/\\/g, '/');
      const slash = normalizedDisplay.lastIndexOf('/');
      const directory = slash < 0 ? '.' : normalizedDisplay.slice(0, slash);
      const effectiveMax = policy.mode === 'truncate' ? (policy.maxBytes ?? 65536) : '';
      const dedupeKey = `${directory}\0${policy.mode}\0${effectiveMax}\0${file.content.trim()}`;
      if (seenSamePolicy.has(dedupeKey)) continue;
      seenSamePolicy.add(dedupeKey);
      processedList.push(result);
    }
  }

  if (processedList.length === 0) {
    const emptyText = options?.replacementBaseline
      ? `<system-reminder>\n${BASELINE_REPLACEMENT_INTRO} No workspace instructions are active.\n</system-reminder>`
      : '';
    return {
      files: [],
      fullPromptText: emptyText,
      totalBytes: Buffer.byteLength(emptyText, 'utf-8')
    };
  }

  const intro = options?.replacementBaseline
    ? `${BASELINE_REPLACEMENT_INTRO} ${AGENT_INSTRUCTIONS_INTRO}`
    : AGENT_INSTRUCTIONS_INTRO;

  // 指令正文在 processFileWithPolicy 里已先转义后截断；这里对 displayPath 与
  // content 再转义一次是幂等的，只为兜住任何未经该入口的调用方。
  const sections = processedList.map((f) => {
    return `Instructions from: ${escapeInstructionFrameBody(f.displayPath)}\n\n${escapeInstructionFrameBody(f.content.trim())}`;
  });

  const fullPromptText = [
    '<system-reminder>',
    intro,
    '',
    sections.join('\n\n'),
    '</system-reminder>'
  ].join('\n');

  return {
    files: processedList,
    fullPromptText,
    totalBytes: Buffer.byteLength(fullPromptText, 'utf-8')
  };
}
