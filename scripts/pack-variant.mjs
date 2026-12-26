#!/usr/bin/env node
/**
 * 双包名变体打包：以同一份源码生成另一个包名的 npm tarball。
 *
 * 本仓库同时维护无 scope 的 dsh-ctxlift 与 scoped 别名 @wenaixi/dsh-ctxlift：
 * 两者内容一致、版本同号。直接复制 package.json 会漂移，所以在临时目录里重建产物，
 * 工作树保持干净。
 *
 * 用法：node scripts/pack-variant.mjs <目标包名>
 * 产物：<临时目录>/<包名>-<版本>.tgz，脚本末行打印绝对路径。
 *
 * 运行时寻址字段（源码实证）：
 * - package.json name 改成目标包名；
 * - cordis.patch.yml 的 name 必须等于安装后的包名，否则 resolveBundleDir 抛错；
 *   但 id 必须保持 dsh-ctxlift 稳定（配置寻址路径，不能随包名漂移）；
 * - 客户端产物由 build-client.mjs 从 package.json.name 派生 PKG，必须重建。
 */
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { packDestination } from './lib/pack-destination.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const targetName = process.argv[2]
if (typeof targetName !== 'string' || targetName.length === 0) {
  console.error('[pack-variant] 用法：node scripts/pack-variant.mjs <目标包名>')
  process.exit(2)
}

const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const sourceName = manifest.name
const version = manifest.version
if (targetName === sourceName) {
  console.error('[pack-variant] 目标包名与当前包名相同，变体打包无意义')
  process.exit(2)
}

const staged = mkdtempSync(join(tmpdir(), 'dsh-ctxlift-variant-'))
const cleanup = () => rmSync(staged, { recursive: true, force: true })
process.on('exit', cleanup)

function stagePath(relative) {
  const source = join(root, relative)
  if (!existsSync(source)) return false
  const target = join(staged, relative)
  cpSync(source, target, { recursive: true, dereference: true })
  return true
}

// 目录清单取自 package.json files，外加构建所需项
const always = ['package.json', 'cordis.patch.yml', 'LICENSE', 'README.md', 'README.zh-CN.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'dsh-ctxlift.png', 'tsconfig.build.json', 'tsconfig.json']
for (const entry of [...(manifest.files ?? []), ...always]) {
  stagePath(entry.replace(/\/$/, ''))
}
stagePath('scripts')
stagePath('src')

// 构建链依赖 node_modules（tsc 与 build-client 的模块解析），用链接避免整树拷贝。
// 链接类型必须按平台选择：'junction' 仅 Windows 有效，在 Linux/macOS 上会抛 EINVAL。
const modules = join(root, 'node_modules')
if (existsSync(modules)) symlinkSync(modules, join(staged, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')

// 1) 改写 package.json 的 name
const stagedManifestPath = join(staged, 'package.json')
const stagedManifest = JSON.parse(readFileSync(stagedManifestPath, 'utf8'))
stagedManifest.name = targetName
writeFileSync(stagedManifestPath, JSON.stringify(stagedManifest, null, 2) + '\n')

// 2) 改写 cordis.patch.yml 的 name，保留 id: dsh-ctxlift 稳定
const patchPath = join(staged, 'cordis.patch.yml')
const patch = readFileSync(patchPath, 'utf8')
const namePattern = /^(\s*name:\s*)(['"]?)dsh-ctxlift\2\s*$/m
if (!namePattern.test(patch)) {
  console.error('[pack-variant] FAIL: cordis.patch.yml 中未找到 name: dsh-ctxlift')
  process.exit(1)
}
const nextPatch = patch.replace(namePattern, (_match, prefix) => `${prefix}'${targetName}'`)
if (nextPatch === patch) {
  console.error('[pack-variant] FAIL: cordis.patch.yml name 未改写')
  process.exit(1)
}
if (!/^\s*-\s*id:\s*['"]?dsh-ctxlift['"]?\s*$/m.test(nextPatch)) {
  console.error('[pack-variant] FAIL: cordis.patch.yml 的 id 必须保持 dsh-ctxlift')
  process.exit(1)
}
writeFileSync(patchPath, nextPatch)

// 3) 在临时目录完整重建产物：先 tsc 编译 Host 侧 lib/，再生成客户端产物。
execFileSync(process.execPath, [join(staged, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'], { cwd: staged, stdio: 'inherit' })
execFileSync(process.execPath, [join(staged, 'scripts', 'build-client.mjs')], { cwd: staged, stdio: 'inherit' })

// 4) 自检：客户端两处运行时寻址必须等于目标包名，稳定命名空间保持 dsh-ctxlift。
const artifact = readFileSync(join(staged, 'lib', 'client.js'), 'utf8')
const loaderId = artifact.match(/__ModuleLoader__\.load\(\{[^}]*?\bid:\s*(['"])(.*?)\1/)?.[2]
const packageConstant = artifact.match(/^\s*var PKG = (['"])(.*?)\1/m)?.[2]
const namespaceConstant = artifact.match(/^\s*var NS = (['"])(.*?)\1/m)?.[2]
if (loaderId !== targetName || packageConstant !== targetName) {
  console.error(`[pack-variant] FAIL: 客户端运行时包名不符（loader id=${loaderId}，PKG=${packageConstant}，目标=${targetName}）`)
  process.exit(1)
}
if (namespaceConstant !== sourceName) {
  console.error(`[pack-variant] FAIL: 客户端命名空间应为稳定值 ${sourceName}，实际 ${namespaceConstant}`)
  process.exit(1)
}

// 5) 打包到临时目录，打印绝对路径供 CI 取用。
// Windows 下 npm 是 npm.cmd，execFileSync 直接调会 EINVAL，因此只能走 shell；
// 含空格的 --pack-destination 必须整体加引号（见 lib/pack-destination.mjs）。
const outDir = mkdtempSync(join(tmpdir(), 'dsh-ctxlift-variant-out-'))
const isWindows = process.platform === 'win32'
const destination = packDestination(outDir)
const packed = execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', destination], { cwd: staged, encoding: 'utf8', shell: isWindows }).trim().split('\n').pop()
const tarball = join(outDir, packed)
if (!existsSync(tarball)) {
  console.error('[pack-variant] FAIL: tarball 未生成')
  process.exit(1)
}

console.log(tarball)
