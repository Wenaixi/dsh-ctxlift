/**
 * 变体 tarball 自检的契约测试。
 *
 * check-variant-tarball.mjs 是 CI 对真实 tarball 跑的闸，本文件用内存条目逐项
 * 验证它确实会红：包名、patch name、patch id、loader id、PKG、NS 任何一处漂移
 * 都必须被点名，缺文件也不能静默通过。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkVariantEntries } from '../scripts/check-variant-tarball.mjs'
import { packDestination } from '../scripts/lib/pack-destination.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const TARGET = '@wenaixi/dsh-ctxlift'
const STABLE_ID = 'dsh-ctxlift'

/** 造一份最小但形态真实的 tarball 条目集，允许逐项改坏。 */
function entries({
  manifestName = TARGET,
  patchName = TARGET,
  patchId = STABLE_ID,
  loaderId = TARGET,
  packageConstant = TARGET,
  namespaceConstant = STABLE_ID,
  drop = null,
} = {}) {
  const manifest = JSON.stringify({ name: manifestName, version: '1.0.0' })
  const patch = `- insert:\n    - id: ${patchId}\n      name: '${patchName}'\n`
  const client = [
    'window.__ModuleLoader__.load({',
    `  id: "${loaderId}",`,
    '  factory: (require) => {',
    `    var NS = "${namespaceConstant}";`,
    `    var PKG = "${packageConstant}";`,
    '  },',
    '});',
    '',
  ].join('\n')
  const map = new Map([
    ['package/package.json', Buffer.from(manifest)],
    ['package/cordis.patch.yml', Buffer.from(patch)],
    ['package/lib/client.js', Buffer.from(client)],
  ])
  if (drop) map.delete(drop)
  return map
}

test('运行时寻址字段全部正确时通过', () => {
  assert.doesNotThrow(() => checkVariantEntries(entries(), TARGET, STABLE_ID))
})

test('package.json name 漂移必须报红', () => {
  assert.throws(() => checkVariantEntries(entries({ manifestName: STABLE_ID }), TARGET, STABLE_ID), /package\.json name/)
})

test('cordis.patch.yml name 漂移必须报红', () => {
  assert.throws(() => checkVariantEntries(entries({ patchName: STABLE_ID }), TARGET, STABLE_ID), /cordis\.patch\.yml name/)
})

test('cordis.patch.yml id 被改成包名必须报红（它是配置寻址路径）', () => {
  assert.throws(() => checkVariantEntries(entries({ patchId: TARGET }), TARGET, STABLE_ID), /cordis\.patch\.yml id/)
})

test('客户端 loader id 漂移必须报红', () => {
  assert.throws(() => checkVariantEntries(entries({ loaderId: STABLE_ID }), TARGET, STABLE_ID), /loader id/)
})

test('客户端 PKG 漂移必须报红', () => {
  assert.throws(() => checkVariantEntries(entries({ packageConstant: STABLE_ID }), TARGET, STABLE_ID), /客户端 PKG/)
})

test('客户端 NS 漂移必须报红（它是语言/远程命名空间）', () => {
  assert.throws(() => checkVariantEntries(entries({ namespaceConstant: TARGET }), TARGET, STABLE_ID), /客户端 NS/)
})

test('tarball 缺文件时不得静默通过', () => {
  for (const file of ['package/package.json', 'package/cordis.patch.yml', 'package/lib/client.js']) {
    assert.throws(() => checkVariantEntries(entries({ drop: file }), TARGET, STABLE_ID), /缺少/)
  }
})

test('变体打包先 tsc 重建 Host 产物，再重建客户端', () => {
  const script = readFileSync(join(root, 'scripts', 'pack-variant.mjs'), 'utf8')
  const code = script
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n')
  const tsc = code.indexOf("'tsc'")
  const client = code.indexOf("'build-client.mjs'")
  assert.ok(tsc !== -1, 'pack-variant.mjs 必须调用 tsc 重建 Host 侧 lib/')
  assert.ok(client !== -1, 'pack-variant.mjs 必须调用 build-client.mjs')
  assert.ok(tsc < client, 'tsc 必须在 build-client 之前执行')
})

test('pack destination：Windows 加引号，POSIX 原样', () => {
  assert.equal(packDestination('C:\\Users\\a b\\AppData\\Local\\Temp\\out', 'win32'), '"C:\\Users\\a b\\AppData\\Local\\Temp\\out"')
  assert.equal(packDestination('/tmp/a b/out', 'linux'), '/tmp/a b/out')
  assert.equal(packDestination('/tmp/a b/out', 'darwin'), '/tmp/a b/out')
})
