/**
 * 陈旧锁 ABA 子进程夹具（B-01）：用真实 lib/engine/files.js 保存，仅注入确定性交错。
 *
 * A 在读完死 PID 锁记录后暂停，等 B 回收旧锁、创建新活锁并通过 baseHash 预检、
 * 停在提交 rename 前；父进程再放行 A，观察 A 是否会误删 B 的新活锁并抢入临界区。
 * B 在临时文件提交 rename 前写 B-ready-commit 并等 go-B。
 *
 * 用法：node save-stale-lock-child.mjs <A|B> <homeDir> <coordDir> <content> <baseHash>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [role, home, coord, content, baseHash] = process.argv.slice(2);
const lockPath = path.join(home, 'AGENTS.md.lock');
const targetPath = path.join(home, 'AGENTS.md');

const realReadFileSync = fs.readFileSync.bind(fs);
const realWriteFileSync = fs.writeFileSync.bind(fs);
const realRenameSync = fs.renameSync.bind(fs);

const sleeper = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  Atomics.wait(sleeper, 0, 0, ms);
}

function waitFor(file, timeoutMs = 15000) {
  const started = Date.now();
  while (!fs.existsSync(file)) {
    if (Date.now() - started > timeoutMs) throw new Error(`child ${role} timeout waiting for ${file}`);
    sleepSync(5);
  }
}

if (role === 'A') {
  let pausedOnLockRead = false;
  fs.readFileSync = function patchedReadFileSync(p, ...rest) {
    const out = realReadFileSync(p, ...rest);
    if (!pausedOnLockRead && typeof p === 'string' && path.resolve(p) === lockPath) {
      pausedOnLockRead = true;
      realWriteFileSync(path.join(coord, 'A-read-stale'), '1');
      waitFor(path.join(coord, 'go-A'));
    }
    return out;
  };
}

if (role === 'B') {
  fs.renameSync = function patchedRenameSync(from, to) {
    if (String(from).includes('.AGENTS.md.tmp-') && path.resolve(String(to)) === targetPath) {
      realWriteFileSync(path.join(coord, 'B-ready-commit'), '1');
      waitFor(path.join(coord, 'go-B'));
    }
    return realRenameSync(from, to);
  };
}

const { saveGlobalInstructionFile } = await import(
  pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'engine', 'files.js')).href
);

try {
  const result = await saveGlobalInstructionFile('AGENTS.md', content, home, { baseHash });
  realWriteFileSync(path.join(coord, `${role}.result.json`), JSON.stringify({ returned: true, res: result }));
  process.stdout.write(JSON.stringify({ role, res: result }));
} catch (error) {
  realWriteFileSync(
    path.join(coord, `${role}.result.json`),
    JSON.stringify({ returned: false, error: String(error && error.message ? error.message : error) })
  );
  process.stdout.write(JSON.stringify({ role, error: String(error && error.message ? error.message : error) }));
  process.exitCode = 1;
}
