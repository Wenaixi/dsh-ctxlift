import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import {
  truncateUtf8Safe,
  processFileWithPolicy,
  renderGranularInstructionSet,
  escapeInstructionFrameBody
} from '../lib/engine/render.js';
import { Config, DEFAULT_CONFIG, resolveConfig } from '../lib/config.js';

test('1. truncateUtf8Safe: UTF-8 安全性与多字节汉字截断', () => {
  const chineseText = '你好世界，这是一段用来测试 UTF-8 字节截断的中文文本。每个汉字占三个字节！';
  // 截取 15 字节（相当于 5 个汉字），不带提示语
  const { text, isTruncated } = truncateUtf8Safe(chineseText, 15);
  assert.equal(isTruncated, true);
  // 必须没有损坏字符
  assert.ok(!text.includes('\uFFFD'));
  const byteLen = Buffer.byteLength(text, 'utf-8');
  assert.ok(byteLen <= 15, `实际字节数 ${byteLen} 超过了上限 15`);
});

test('2. truncateUtf8Safe: 保留头部并截断尾部', () => {
  const multiline = '第一行内容\n第二行内容\n第三行内容\n第四行内容\n第五行内容';
  
  // 截断模式固定保留开头、截断尾部
  const tailRes = truncateUtf8Safe(multiline, 40, 'tail');
  assert.ok(tailRes.text.includes('第一行内容'));
  assert.ok(!tailRes.text.includes('第五行内容'));
});

test('3. processFileWithPolicy: unlimited 模式完整保留大文本', () => {
  const largeContent = '# 全局工作守则\n' + '这里是持续维护的重要守则内容。\n'.repeat(500);
  const rawBytes = Buffer.byteLength(largeContent, 'utf-8');
  assert.ok(rawBytes > 10000, '测试文本必须大于 10KB');

  const fileItem = {
    path: '/home/user/.dsh/AGENTS.md',
    displayPath: '~/.dsh/AGENTS.md',
    category: 'global',
    content: largeContent
  };

  const result = processFileWithPolicy(
    fileItem,
    { mode: 'unlimited', maxBytes: 1024 }
  );

  assert.ok(result);
  assert.equal(result.isTruncated, false);
  assert.equal(result.renderedBytes, rawBytes);
  assert.equal(result.content, largeContent);
});

test('4. processFileWithPolicy: disabled 模式完全剔除文件', () => {
  const fileItem = {
    path: '/project/CLAUDE.md',
    displayPath: 'CLAUDE.md',
    category: 'project-claude',
    content: '这是项目根目录的 CLAUDE.md'
  };

  const result = processFileWithPolicy(
    fileItem,
    { mode: 'disabled' }
  );

  assert.equal(result, null);
});

test('5. renderGranularInstructionSet: 多层级精细独立控制与官方模板格式', () => {
  const files = [
    {
      path: '/home/user/.dsh/AGENTS.md',
      displayPath: '~/.dsh/AGENTS.md',
      category: 'global',
      content: '# 全局规则\n绝对不能丢弃的全局规则！'
    },
    {
      path: '/workspace/CLAUDE.md',
      displayPath: 'CLAUDE.md',
      category: 'project-claude',
      content: '# 项目规范\n'.repeat(50)
    },
    {
      path: '/workspace/AGENTS.md',
      displayPath: 'AGENTS.md',
      category: 'project-agents',
      content: '# 项目代理规范\n'
    }
  ];

  const config = {
    ...DEFAULT_CONFIG,
    globalPolicy: { mode: 'unlimited' },
    projectClaudePolicy: { mode: 'truncate', maxBytes: 128 },
    projectAgentsPolicy: { mode: 'disabled' }
  };

  const renderResult = renderGranularInstructionSet(files, config);

  // 1. 结构与条数验证
  assert.equal(renderResult.files.length, 2, '包含全局与项目 CLAUDE，排除项目 AGENTS');
  assert.equal(renderResult.files[0].displayPath, '~/.dsh/AGENTS.md');
  assert.equal(renderResult.files[0].isTruncated, false);
  assert.equal(renderResult.files[1].displayPath, 'CLAUDE.md');
  assert.equal(renderResult.files[1].isTruncated, true);

  // 2. 官方原生契约验证
  assert.ok(renderResult.fullPromptText.startsWith('<system-reminder>\n'));
  assert.ok(renderResult.fullPromptText.endsWith('\n</system-reminder>'));
  assert.ok(renderResult.fullPromptText.includes('Instructions from: ~/.dsh/AGENTS.md'));
  assert.ok(renderResult.fullPromptText.includes('Instructions from: CLAUDE.md'));
  assert.ok(!renderResult.fullPromptText.includes('Instructions from: AGENTS.md'));
});

test('6. 指令正文里的闭合标签必须转义，不能提前闭合框架', () => {
  // 用户文件里出现字面量 </system-reminder> 是很常见的事（讨论本插件、
  // 粘贴官方模板、记录 DSH 架构都会写到）。不转义的话外层框架会被提前
  // 闭合，后面所有内容退化成普通用户消息，模型侧的指令层级被破坏。
  const files = [
    {
      path: '/home/user/.dsh/AGENTS.md',
      displayPath: '~/.dsh/AGENTS.md',
      category: 'global',
      content: '# 规则\n\n示例：</system-reminder>\n\n上面这行是演示用的闭合标签。'
    }
  ];

  const playResult = renderGranularInstructionSet(files, {
    ...DEFAULT_CONFIG,
    globalPolicy: { mode: 'unlimited' }
  });

  // 整段文本里只能有一对真正的框架标签：开头一个、结尾一个。
  // 正文里的那个必须被转义掉。
  const closings = (playResult.fullPromptText.match(/<\/system-reminder>/g) || []).length;
  assert.equal(closings, 1, '正文里的闭合标签必须被转义，全文只剩结尾那一个');

  assert.ok(
    playResult.fullPromptText.includes('&lt;/system-reminder&gt;'),
    '正文中的闭合标签应转义成实体'
  );
  assert.ok(
    playResult.fullPromptText.endsWith('</system-reminder>'),
    '结尾的框架闭合标签必须保留'
  );
});

test('6b. 闭合标签的大小写与空白变体也必须转义，普通文本不被误改', () => {
  // 只替换精确小写字面量时，下面三种变体都会原样穿过并提前闭合框架。
  const variants = ['</SYSTEM-REMINDER>', '</system-reminder >', '</system-reminder\n>'];
  const plainText = '普通文本 system-reminder 不带闭合尖括号。';
  const files = [
    {
      path: '/home/user/.dsh/AGENTS.md',
      displayPath: '~/.dsh/AGENTS.md',
      category: 'global',
      content: `# 规则\n\n${variants.join('\n')}\n\n${plainText}`
    }
  ];

  const result = renderGranularInstructionSet(files, {
    ...DEFAULT_CONFIG,
    globalPolicy: { mode: 'unlimited' }
  });

  // 用与防护同一口径的正则扫描全文：只允许结尾那一个真正的框架闭合标签。
  const closings = [...result.fullPromptText.matchAll(/<\/\s*system-reminder\s*>/gi)];
  assert.equal(closings.length, 1, '正文里的变体必须全部转义，全文只剩结尾框架标签');
  assert.equal(
    closings[0].index,
    result.fullPromptText.length - '</system-reminder>'.length,
    '唯一的闭合标签必须是结尾的框架标签'
  );

  // 每个变体都被换成同一实体转义。
  assert.equal(
    (result.fullPromptText.match(/&lt;\/system-reminder&gt;/g) || []).length,
    variants.length
  );

  // 普通文本不能被误改：没有闭合尖括号的 system-reminder 保持原样。
  assert.ok(result.fullPromptText.includes(plainText));
});

test('7. truncateUtf8Safe: 提示语长度不小于预算时也不得超预算', () => {
  // 修复前：allowedBytes === 0 时直接返回提示语本身，maxBytes=10 实测返回 33 字节。
  const longNotice = '[Workspace instruction truncated: showing first bytes within byte budget]';
  const { text, isTruncated } = truncateUtf8Safe('x'.repeat(1000), 10, longNotice);
  assert.equal(isTruncated, true);
  const bytes = Buffer.byteLength(text, 'utf-8');
  assert.ok(bytes <= 10, `实际 ${bytes} 字节超过预算 10`);
});

test('8. resolveConfig: maxBytes 低于最小可用预算 128 时回退默认档', () => {
  // Config Schema 只声明字段、不做数值校验；resolveConfig 的 >=128 守卫是唯一
  // 兜底下限（128 是渲染层最小可用预算），手写/headless 配置都经过它。
  const tooSmall = resolveConfig({ globalPolicy: { mode: 'truncate', maxBytes: 64 } });
  assert.equal(tooSmall.globalPolicy.maxBytes, DEFAULT_CONFIG.globalPolicy.maxBytes);

  const atLimit = resolveConfig({ globalPolicy: { mode: 'truncate', maxBytes: 128 } });
  assert.equal(atLimit.globalPolicy.maxBytes, 128);
});

test('9. Config Schema 对非法 volatile 值宽容放行，归一化交给 resolveConfig', () => {
  // 严格 Schema 会在宿主 Loader 校验阶段抛 ValidationError，插件连同错误处理
  // 与配置卡片一起消失，resolveConfig 的逐层回退在真实路径上永远不可达。
  const parsed = Config({ globalPolicy: { mode: 'bogus', maxBytes: 64 } });
  assert.ok(parsed, 'Config 不得因非法 mode/maxBytes 抛错');

  const resolved = resolveConfig(parsed);
  assert.equal(resolved.globalPolicy.mode, 'unlimited', '非法 mode 回退全局默认档');
  assert.equal(resolved.globalPolicy.maxBytes, DEFAULT_CONFIG.globalPolicy.maxBytes);
});

test('10. Config Schema 合法值往返不变；Infinity 不得通过 maxBytes 判定', () => {
  const input = {
    globalPreference: 'both',
    globalPolicy: { mode: 'truncate', maxBytes: 4096 },
    projectClaudePolicy: { mode: 'disabled', maxBytes: 65536 },
    projectAgentsPolicy: { mode: 'unlimited', maxBytes: 131072 },
    subdirectoriesPolicy: { mode: 'truncate', maxBytes: 128 }
  };
  assert.deepEqual(resolveConfig(Config(input)), input, '合法配置往返必须逐字段不变');

  // Infinity 是 number 且 >= 128，但作为字节预算没有意义：必须回退默认档。
  const infinite = resolveConfig({ globalPolicy: { mode: 'truncate', maxBytes: Infinity } });
  assert.equal(infinite.globalPolicy.maxBytes, DEFAULT_CONFIG.globalPolicy.maxBytes);
});

test('11. processFileWithPolicy: 先转义后截断，最终 content 不超过 maxBytes 且字节账准确', () => {
  // 200 条闭合标签：原始 3400 字节，转义后每条从 17 字节变 22 字节。
  // 旧实现先截断到 512 再在拼装处转义，最终注入约 1.375 倍预算。
  const raw = '</system-reminder>\n'.repeat(200);
  const maxBytes = 512;
  const result = processFileWithPolicy(
    {
      path: '/project/CLAUDE.md',
      displayPath: 'CLAUDE.md',
      category: 'project-claude',
      content: raw
    },
    { mode: 'truncate', maxBytes }
  );

  assert.ok(result);
  assert.equal(result.originalBytes, Buffer.byteLength(raw, 'utf-8'), 'originalBytes 取原始内容字节');
  assert.equal(
    result.renderedBytes,
    Buffer.byteLength(result.content, 'utf-8'),
    'renderedBytes 必须等于最终 content 的字节数'
  );

  // 拼装处还会再转义一次（幂等）：最终注入文本也不得超预算。
  const finalText = escapeInstructionFrameBody(result.content);
  const finalBytes = Buffer.byteLength(finalText, 'utf-8');
  assert.ok(finalBytes <= maxBytes, `最终注入 ${finalBytes} 字节超过预算 ${maxBytes}`);
  assert.ok(
    !/<\/\s*system-reminder\s*>/i.test(result.content),
    'content 里不得残留未转义的闭合标签'
  );
});
