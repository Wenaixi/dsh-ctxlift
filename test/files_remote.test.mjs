import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import {
  resolveGlobalInstructionFile,
  discoverInstructionFiles,
  saveGlobalInstructionFile,
  MAX_SOURCE_BYTES
} from '../lib/engine/files.js';
import { InstructionsGuardService } from '../lib/remote.js';
import { Context } from '@deepseek-ai/cordis';
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol';

function createTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-test-${prefix}-`));
}

/** TypertRemoteService 的构造是 (ctx, customDshHome)，单测用最小 Context 即可 */
function createService(customDshHome) {
  return new InstructionsGuardService(new Context(), customDshHome);
}

function cleanTempDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // 忽略清理异常
  }
}

test('1. resolveGlobalInstructionFile: 支持 CLAUDE.md 与 AGENTS.md 双模自由切换', () => {
  const tempHome = createTempDir('global-mode');
  try {
    const agentsPath = path.join(tempHome, 'AGENTS.md');
    const claudePath = path.join(tempHome, 'CLAUDE.md');

    fs.writeFileSync(agentsPath, '# 全局 AGENTS 规范\n', 'utf-8');
    fs.writeFileSync(claudePath, '# 全局 CLAUDE 规范\n', 'utf-8');

    // 1. 偏好为 claude
    const claudeRes = resolveGlobalInstructionFile('claude', tempHome);
    assert.equal(claudeRes.activeFilename, 'CLAUDE.md');
    assert.ok(claudeRes.content.includes('全局 CLAUDE 规范'));

    // 2. 偏好为 agents
    const agentsRes = resolveGlobalInstructionFile('agents', tempHome);
    assert.equal(agentsRes.activeFilename, 'AGENTS.md');
    assert.ok(agentsRes.content.includes('全局 AGENTS 规范'));
  } finally {
    cleanTempDir(tempHome);
  }
});

test('2. discoverInstructionFiles: 偏好为 both 时同时载入两者', () => {
  const tempHome = createTempDir('both-mode');
  const tempProject = createTempDir('proj-root');
  try {
    fs.mkdirSync(path.join(tempProject, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 全局 AGENTS\n', 'utf-8');
    fs.writeFileSync(path.join(tempHome, 'CLAUDE.md'), '# 全局 CLAUDE\n', 'utf-8');
    fs.writeFileSync(path.join(tempProject, 'CLAUDE.md'), '# 项目根 CLAUDE\n', 'utf-8');

    const discovered = discoverInstructionFiles(tempProject, 'both', tempHome, tempHome);
    assert.equal(discovered.length, 3);
    // 非默认 home：展示用环境变量名，绝不暴露绝对路径
    assert.equal(discovered[0].displayPath, '$DSH_HOME/AGENTS.md');
    assert.equal(discovered[1].displayPath, '$DSH_HOME/CLAUDE.md');
    assert.equal(discovered[2].displayPath, 'CLAUDE.md');
  } finally {
    cleanTempDir(tempHome);
    cleanTempDir(tempProject);
  }
});

test('3. InstructionsGuardService: RPC 原子保存与文件写入', async () => {
  const tempHome = createTempDir('rpc-save');
  try {
    const service = createService(tempHome);

    const saveRes = await service.saveGlobalContent({
      filename: 'CLAUDE.md',
      content: '# 网页端在线编辑的全局 CLAUDE\n这是来自 Web GUI 的更新！'
    });

    assert.equal(saveRes.ok, true);
    assert.ok(saveRes.sizeBytes > 0);
    assert.ok(fs.existsSync(saveRes.path));

    // 再次读取验证内容一致性
    const info = await service.getGlobalInfo();
    assert.equal(info.activeFilename, 'CLAUDE.md');
    assert.ok(info.content.includes('这是来自 Web GUI 的更新！'));
  } finally {
    cleanTempDir(tempHome);
  }
});

test('4. InstructionsGuardService: 切到不存在的文件显示空文本，保存时自动创建', async () => {
  const tempHome = createTempDir('rpc-switch');
  try {
    const service = createService(tempHome);
    // 先只写一个 AGENTS.md
    await service.saveGlobalContent({
      filename: 'AGENTS.md',
      content: '# 原始全局工作守则\n核心守则不变。'
    });

    // 切到不存在的 CLAUDE.md：只读选择，返回空内容，且不落盘
    const switchRes = await service.switchGlobalFilename({ target: 'CLAUDE.md' });
    assert.equal(switchRes.ok, true);
    assert.equal(switchRes.activeFilename, 'CLAUDE.md');
    assert.equal(switchRes.exists, false);
    assert.equal(switchRes.content, '');
    assert.equal(switchRes.sizeBytes, 0);
    assert.equal(fs.existsSync(path.join(tempHome, 'CLAUDE.md')), false, '切换本身不应创建文件');
    assert.equal(fs.existsSync(path.join(tempHome, 'AGENTS.md')), true, '不能碰已存在的文件');

    // 用户输入后保存：自动创建 CLAUDE.md
    const saveRes = await service.saveGlobalContent({
      filename: 'CLAUDE.md',
      content: '# 新的全局 CLAUDE\n由编辑器创建'
    });
    assert.equal(saveRes.ok, true);
    assert.equal(fs.readFileSync(path.join(tempHome, 'CLAUDE.md'), 'utf-8'), '# 新的全局 CLAUDE\n由编辑器创建');
    // AGENTS.md 内容保持原样，不被克隆污染
    const agentsContent = fs.readFileSync(path.join(tempHome, 'AGENTS.md'), 'utf-8');
    assert.equal(agentsContent, '# 原始全局工作守则\n核心守则不变。');

    // 保存后再次选择，读回的是刚创建的文件
    const afterRes = await service.switchGlobalFilename({ target: 'CLAUDE.md' });
    assert.equal(afterRes.exists, true);
    assert.ok(afterRes.content.includes('由编辑器创建'));
  } finally {
    cleanTempDir(tempHome);
  }
});

test('5. both 偏好下空文件不算已注入，页签 activeForEngine 为 false', async () => {
  const tempHome = createTempDir('both-empty');
  try {
    // 空 AGENTS.md + 非空 CLAUDE.md：渲染层会 trim 掉空内容，
    // 注入清单必须与渲染层同口径，不能只判文件存在。
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '', 'utf-8');
    fs.writeFileSync(path.join(tempHome, 'CLAUDE.md'), '# 非空 CLAUDE\n', 'utf-8');

    const service = new InstructionsGuardService(new Context(), {
      customDshHome: tempHome,
      getPreference: () => 'both'
    });

    const info = await service.getGlobalInfo();
    assert.deepEqual(info.injectedFilenames, ['CLAUDE.md'], '空文件不得出现在注入清单里');

    const res = await service.switchGlobalFilename({ target: 'AGENTS.md' });
    assert.equal(res.exists, true);
    assert.equal(res.activeForEngine, false, '空文件不参与注入，页签不能标成已生效');
  } finally {
    cleanTempDir(tempHome);
  }
});

test('6. saveGlobalInstructionFile: 领域层原子写入独立可测（无需 Cordis Context）', async () => {
  const tempHome = createTempDir('domain-save');
  try {
    const res = await saveGlobalInstructionFile(
      'AGENTS.md',
      '# 纯粹领域保存测试\n不依赖任何容器！',
      tempHome
    );
    assert.equal(res.ok, true);
    assert.ok(fs.existsSync(res.path));
    const content = fs.readFileSync(res.path, 'utf-8');
    assert.ok(content.includes('不依赖任何容器！'));
  } finally {
    cleanTempDir(tempHome);
  }
});

test('7. 全局层 disabled 时 injectedFilenames 为空且页签 activeForEngine 为 false', async () => {
  const tempHome = createTempDir('global-disabled');
  try {
    // 文件存在且有内容：唯一的「不注入」理由只能是策略
    fs.writeFileSync(path.join(tempHome, 'AGENTS.md'), '# 有内容但全局层被禁用\n', 'utf-8');

    const disabled = new InstructionsGuardService(new Context(), {
      customDshHome: tempHome,
      getPreference: () => 'agents',
      getGlobalPolicy: () => ({ mode: 'disabled' })
    });

    const info = await disabled.getGlobalInfo();
    assert.deepEqual(info.injectedFilenames, [], '全局层禁用时不得报成已注入');

    const res = await disabled.switchGlobalFilename({ target: 'AGENTS.md' });
    assert.equal(res.exists, true);
    assert.equal(res.activeForEngine, false, '文件存在但被禁用，页签不能标成已生效');

    // 对照：同一份文件在策略放行时确实注入，证明上面的空清单来自策略而非文件为空
    const enabled = new InstructionsGuardService(new Context(), {
      customDshHome: tempHome,
      getPreference: () => 'agents',
      getGlobalPolicy: () => ({ mode: 'unlimited' })
    });
    assert.deepEqual((await enabled.getGlobalInfo()).injectedFilenames, ['AGENTS.md']);
  } finally {
    cleanTempDir(tempHome);
  }
});

test('8. 写类 RPC 的强类型防御：非法 content / filename / target 必须被拒绝且不改动文件', async () => {
  // CLAUDE.md 安全红线第 1 条与 remote.ts 的「RPC 是跨进程 JSON」注释都依赖
  // 这两道运行时校验。没有负向测试时，删掉校验整个套件仍然全绿。
  const tempHome = createTempDir('rpc-guard');
  try {
    const service = createService(tempHome);
    const known = '# 已存在的受保护内容\n';
    await service.saveGlobalContent({ filename: 'AGENTS.md', content: known });

    // content 非字符串：必须由 remote 层拒绝（错误信息也要来自 remote 层，
    // 而不是靠领域层兜底——那会让 remote 的守卫看起来被测过）
    await assert.rejects(
      service.saveGlobalContent({ filename: 'AGENTS.md', content: null }),
      /saveGlobalContent requires a string "content"/,
      'content 非字符串必须被 remote 层拒绝'
    );
    assert.equal(fs.readFileSync(path.join(tempHome, 'AGENTS.md'), 'utf-8'), known, '拒绝后文件不得被改动');

    // filename 非法：小写 claude.md 绝不能落到 AGENTS.md 上（静默误写）
    await assert.rejects(
      service.saveGlobalContent({ filename: 'claude.md', content: 'x' }),
      /saveGlobalContent requires "filename"/
    );
    assert.equal(fs.readFileSync(path.join(tempHome, 'AGENTS.md'), 'utf-8'), known, '非法 filename 绝不能覆盖 AGENTS.md');
    assert.equal(fs.existsSync(path.join(tempHome, 'CLAUDE.md')), false, '非法 filename 也不得创建 CLAUDE.md');

    // 只读选择的 target 同样要校验
    await assert.rejects(
      service.switchGlobalFilename({ target: 'claude.md' }),
      /switchGlobalFilename requires a "target"/
    );
  } finally {
    cleanTempDir(tempHome);
  }
});

test('9. saveGlobalContent: 超限内容与被保护目标都必须拒绝且原文件不变', async () => {
  const tempHome = createTempDir('rpc-protect');
  const ONE_MIB = 1024 * 1024;
  try {
    const service = createService(tempHome);
    const target = path.join(tempHome, 'AGENTS.md');
    const original = '# 原始内容\n';
    fs.writeFileSync(target, original, 'utf-8');

    // 保存 >1 MiB 内容：读取侧根本读不回来，允许写入只会让下一次读取看到「空文件」。
    await assert.rejects(
      service.saveGlobalContent({ filename: 'AGENTS.md', content: 'a'.repeat(ONE_MIB + 1) }),
      /larger than|refuses/
    );
    assert.equal(fs.readFileSync(target, 'utf-8'), original, '超限保存被拒后原文件必须逐字节不变');

    // 目标本身不可读（超过上限）：即使新内容很小也不许覆盖它。
    const bigTarget = path.join(tempHome, 'CLAUDE.md');
    const bigOriginal = 'b'.repeat(ONE_MIB + 1);
    fs.writeFileSync(bigTarget, bigOriginal, 'utf-8');
    await assert.rejects(
      service.saveGlobalContent({ filename: 'CLAUDE.md', content: 'tiny' }),
      /not readable|refuses/
    );
    assert.equal(fs.readFileSync(bigTarget, 'utf-8'), bigOriginal, '被保护目标必须原字节不变');
  } finally {
    cleanTempDir(tempHome);
  }
});

test('10. saveGlobalContent 成功后失效指令文件缓存（粗粒度 mtime 也不会读回旧内容）', async () => {
  const tempHome = createTempDir('rpc-cache');
  try {
    const service = createService(tempHome);
    const target = path.join(tempHome, 'AGENTS.md');
    // 整秒时间戳：跨平台都能精确还原，模拟 mtime 精度只有 1-2 秒的盘
    const fixed = new Date(Math.floor((Date.now() - 60000) / 1000) * 1000);
    fs.writeFileSync(target, 'AAAA', 'utf-8');
    fs.utimesSync(target, fixed, fixed);

    // 先读一次，把旧内容放进 stat 门缓存
    const before = await service.switchGlobalFilename({ target: 'AGENTS.md' });
    assert.equal(before.content, 'AAAA');

    // 等长改写；保存后把 mtime 还原，模拟粗粒度文件系统上的同一时间戳
    await service.saveGlobalContent({ filename: 'AGENTS.md', content: 'BBBB' });
    fs.utimesSync(target, fixed, fixed);

    const after = await service.switchGlobalFilename({ target: 'AGENTS.md' });
    assert.equal(after.content, 'BBBB', '保存后必须重新读盘，不能命中旧缓存');
  } finally {
    cleanTempDir(tempHome);
  }
});

test('11. saveGlobalContent: baseHash 过期时拒绝写入，磁盘保持另一窗口的版本', async () => {
  const tempHome = createTempDir('rpc-stale');
  try {
    const service = createService(tempHome);
    const target = path.join(tempHome, 'AGENTS.md');
    await service.saveGlobalContent({ filename: 'AGENTS.md', content: 'A 窗口的原始内容\n' });

    // 窗口 A 加载：拿到内容与内容指纹
    const loaded = await service.switchGlobalFilename({ target: 'AGENTS.md' });
    assert.equal(
      loaded.contentHash,
      createHash('sha1').update(loaded.content, 'utf-8').digest('hex'),
      'contentHash 必须是内容的 SHA-1，编辑器保存时原样回传'
    );

    // 窗口 B 绕过本服务直接改盘：A 手里的 baseHash 从此过期
    fs.writeFileSync(target, 'B 窗口写入的新内容\n', 'utf-8');

    // A 拿旧指纹保存：必须被拒，且一个字节都不能写
    const conflicted = await service.saveGlobalContent({
      filename: 'AGENTS.md',
      content: 'A 基于旧内容的新草稿\n',
      baseHash: loaded.contentHash
    });
    assert.equal(conflicted.ok, false);
    assert.equal(conflicted.conflict, true, '必须明确报告冲突，而不是普通失败');
    assert.equal(
      fs.readFileSync(target, 'utf-8'),
      'B 窗口写入的新内容\n',
      '冲突时磁盘必须保持另一窗口的版本'
    );
    // 冲突信息里带回磁盘现状，界面可直接显示「已被改成多大」
    assert.equal(conflicted.sizeBytes, Buffer.byteLength('B 窗口写入的新内容\n', 'utf-8'));

    // 重新加载拿到最新指纹后再保存必须成功（可失败检验的另一半：
    // 不是把所有带 baseHash 的保存一律拒绝）
    const reloaded = await service.switchGlobalFilename({ target: 'AGENTS.md' });
    assert.equal(reloaded.content, 'B 窗口写入的新内容\n', '冲突后重新加载必须读到对方的内容');
    const saved = await service.saveGlobalContent({
      filename: 'AGENTS.md',
      content: 'A 合并后的最终内容\n',
      baseHash: reloaded.contentHash
    });
    assert.equal(saved.ok, true);
    assert.equal(fs.readFileSync(target, 'utf-8'), 'A 合并后的最终内容\n');

    // 不带 baseHash 的旧调用方保持原行为（无条件写入）
    const legacy = await service.saveGlobalContent({ filename: 'AGENTS.md', content: '旧客户端写入\n' });
    assert.equal(legacy.ok, true);
  } finally {
    cleanTempDir(tempHome);
  }
});

test('12. saveGlobalContent: 非字符串 baseHash 必须被拒绝，绝不静默退回无条件覆盖', async () => {
  const tempHome = createTempDir('rpc-basehash-guard');
  try {
    const service = createService(tempHome);
    await service.saveGlobalContent({ filename: 'AGENTS.md', content: '受保护内容\n' });
    await assert.rejects(
      service.saveGlobalContent({ filename: 'AGENTS.md', content: '覆盖尝试\n', baseHash: 42 }),
      /baseHash/
    );
    assert.equal(fs.readFileSync(path.join(tempHome, 'AGENTS.md'), 'utf-8'), '受保护内容\n');
  } finally {
    cleanTempDir(tempHome);
  }
});

test('13. saveGlobalContent 在 RPC 预检通过后目标变为超限文件仍必须拒绝覆盖', async (t) => {
  const tempHome = createTempDir('rpc-precheck-toctou');
  try {
    const target = path.join(tempHome, 'AGENTS.md');
    fs.writeFileSync(target, 'small', 'utf-8');
    const big = 'b'.repeat(MAX_SOURCE_BYTES + 1);
    const service = createService(tempHome);
    const realExists = fs.existsSync;
    let swapped = false;
    const existsMock = t.mock.method(fs, 'existsSync', (p) => {
      if (!swapped && typeof p === 'string' && path.resolve(p) === path.resolve(tempHome)) {
        // RPC 的 resolve/readable 预检已通过；进入领域保存、拿锁前把目标换成超限文件。
        swapped = true;
        fs.writeFileSync(target, big, 'utf-8');
      }
      return realExists.call(fs, p);
    });
    try {
      await assert.rejects(
        service.saveGlobalContent({ filename: 'AGENTS.md', content: 'tiny' }),
        /not a readable instruction file|not readable|larger than|refuses/
      );
    } finally {
      existsMock.mock.restore();
    }
    assert.equal(swapped, true, '夹具必须真的在 RPC 预检通过后、领域层保存前替换目标');
    assert.equal(fs.statSync(target).size, big.length, '被保护目标大小必须不变');
    assert.equal(fs.readFileSync(target, 'utf-8'), big, '被保护目标必须逐字节不变');
  } finally {
    cleanTempDir(tempHome);
  }
});

test('saveGlobalContent：rename 已提交后 stat 失败不得误报保存失败，且缓存必须清掉旧内容', async (t) => {
  const tempHome = createTempDir('rpc-post-commit-stat');
  const target = path.join(tempHome, 'AGENTS.md');
  const fixed = new Date(Math.floor((Date.now() - 60000) / 1000) * 1000);
  try {
    fs.writeFileSync(target, 'AAAA', 'utf-8');
    fs.utimesSync(target, fixed, fixed);
    const service = createService(tempHome);
    const before = await service.switchGlobalFilename({ target: 'AGENTS.md' });
    assert.equal(before.content, 'AAAA', '前置：先把旧内容放进指令缓存');

    const realRename = fs.renameSync;
    let committed = false;
    const renameMock = t.mock.method(fs, 'renameSync', (from, to) => {
      const result = realRename.call(fs, from, to);
      if (path.resolve(String(to)) === path.resolve(target)) committed = true;
      return result;
    });
    const realStat = fs.statSync;
    let injected = false;
    const statMock = t.mock.method(fs, 'statSync', (p, ...rest) => {
      if (
        committed &&
        !injected &&
        typeof p === 'string' &&
        path.resolve(p) === path.resolve(target)
      ) {
        injected = true;
        const err = new Error('EIO: i/o error, stat');
        err.code = 'EIO';
        throw err;
      }
      return realStat.call(fs, p, ...rest);
    });
    try {
      const res = await service.saveGlobalContent({ filename: 'AGENTS.md', content: 'BBBB' });
      assert.equal(res.ok, true, 'rename 已提交后 stat 失败不得误报保存失败');
      assert.equal(fs.readFileSync(target, 'utf-8'), 'BBBB', '磁盘必须已是提交后的新内容');
      assert.equal(injected, true, '夹具必须真的注入提交后 stat 失败');
      // 还原旧整秒 mtime，模拟 FAT/SMB 等粗粒度时间盘上的等长改写。
      fs.utimesSync(target, fixed, fixed);
      const info = await service.getGlobalInfo();
      assert.equal(info.content, 'BBBB', '缓存必须在保存 finally 清掉，粗粒度 mtime 也不得读回旧 AAAA');
      const switched = await service.switchGlobalFilename({ target: 'AGENTS.md' });
      assert.equal(switched.content, 'BBBB');
    } finally {
      renameMock.mock.restore();
      statMock.mock.restore();
    }
  } finally {
    cleanTempDir(tempHome);
  }
});

test('14. 真实 Typert 协议只暴露约定三个 Remote 方法且命名空间正确', () => {
  const tempHome = createTempDir('rpc-protocol');
  try {
    const service = createService(tempHome);
    assert.deepEqual(
      remoteMethods(service).map((m) => m.method),
      ['getGlobalInfo', 'saveGlobalContent', 'switchGlobalFilename'],
      '真实 @Remote 装饰器元数据必须恰好暴露这三个方法'
    );
    assert.equal(service.typertRemote?.serviceKey, 'instructionsGuard');
    assert.equal(service.typertRemote?.namespace, 'dsh-ctxlift');
  } finally {
    cleanTempDir(tempHome);
  }
});
