/**
 * 并发保存竞态子进程夹具：两个进程持同一 baseHash 同时保存不同内容。
 *
 * 让「预检 → rename」窗口稳定重叠的两道栅栏：
 * 1. 等父进程创建 start 文件后才开始保存（两侧同时起跑）；
 * 2. 临时包住 fs.renameSync：第一次替换前写 ready-<id>，等对方的 ready
 *    出现或 2 秒超时再真正 rename。
 *
 * 修复前两个进程都会通过预检并各自 rename，双方都拿到 ok:true；
 * 加锁后后进入者阻塞在锁上，前者等满 2 秒超时后完成，后者随后预检得到 conflict。
 *
 * 参数：home 目录、内容文件、baseHash、栅栏目录、子进程标识。
 * 内容走文件而不是命令行参数：Windows 命令行长度上限装不下大文本。
 */
import fs from 'node:fs';
import path from 'node:path';
import { saveGlobalInstructionFile } from '../lib/engine/files.js';

const [home, contentFile, baseHash, barrierDir, id] = process.argv.slice(2);

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const startDeadline = Date.now() + 10_000;
while (!fs.existsSync(path.join(barrierDir, 'start'))) {
  if (Date.now() > startDeadline) {
    process.stdout.write(JSON.stringify({ threw: 'start barrier timeout' }));
    process.exit(2);
  }
  sleep(10);
}

const realRename = fs.renameSync;
let firstRename = true;
fs.renameSync = (from, to) => {
  if (firstRename) {
    firstRename = false;
    fs.writeFileSync(path.join(barrierDir, `ready-${id}`), '1');
    const renameDeadline = Date.now() + 2000;
    while (Date.now() < renameDeadline) {
      const names = fs.readdirSync(barrierDir);
      if (names.some((name) => name.startsWith('ready-') && name !== `ready-${id}`)) break;
      sleep(10);
    }
  }
  return realRename.call(fs, from, to);
};

try {
  const content = fs.readFileSync(contentFile, 'utf-8');
  const result = await saveGlobalInstructionFile('AGENTS.md', content, home, { baseHash });
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  process.stdout.write(JSON.stringify({ threw: String(error && error.message ? error.message : error) }));
}
