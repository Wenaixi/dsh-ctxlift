/**
 * DSH 插件图标契约与规范自动化测试
 * 严格对齐 dsh-app-boot/lib/index.js 中 iconOf 与 MAX_ICON_BYTES 的约束
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const MAX_ICON_BYTES = 256 * 1024; // 262,144 字节
// 512x512 是对外承诺的图标规格（CLAUDE.md 图标契约与 release-gates），单一事实来源。
const ICON_WIDTH = 512;
const ICON_HEIGHT = 512;
const ALLOWED_MEDIA_TYPES = new Map([
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp']
]);

test('1. 图标清单声明：package.json icon 字段合法性', () => {
  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));

  assert.ok(typeof pkg.icon === 'string' && pkg.icon.trim().length > 0, 'package.json 必须包含非空 icon 字段');
  assert.ok(!path.isAbsolute(pkg.icon), 'icon 必须为相对路径');
  assert.ok(!/^[A-Za-z][A-Za-z\d+.-]*:/.test(pkg.icon), 'icon 严禁为绝对协议 URL');
  assert.ok(!pkg.icon.startsWith('..'), 'icon 严禁向上路径穿越');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes(pkg.icon), 'package.json files 白名单中必须包含该图标文件');
});

test('2. 图标文件物理属性与 DSH 256 KiB 大小上限检验', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8'));
  const iconPath = path.join(rootDir, pkg.icon);

  assert.ok(fs.existsSync(iconPath), '图标文件必须实际存在于包根目录');
  const stat = fs.statSync(iconPath);
  assert.ok(stat.isFile(), '图标必须为普通文件');

  const ext = path.extname(iconPath).toLowerCase();
  assert.ok(ALLOWED_MEDIA_TYPES.has(ext), '图标扩展名必须属于 SVG/PNG/JPG/WEBP');
  const mediaType = ALLOWED_MEDIA_TYPES.get(ext);
  assert.ok(
    mediaType && mediaType.startsWith('image/'),
    `扩展名 ${ext} 必须映射到 image/* 媒体类型，实际：${mediaType}`
  );

  const bytes = fs.readFileSync(iconPath);
  if (ext === '.png') {
    assert.ok(bytes.length >= 33, 'PNG 必须至少包含签名与 IHDR chunk');
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG 文件头魔数必须有效');
    assert.equal(bytes.readUInt32BE(8), 13, '首个 chunk 必须是长度为 13 的 IHDR');
    assert.equal(bytes.subarray(12, 16).toString('ascii'), 'IHDR', 'PNG 必须包含 IHDR');
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    const bitDepth = bytes[24];
    const colorType = bytes[25];
    assert.equal(width, ICON_WIDTH, `PNG 宽度必须是承诺的 ${ICON_WIDTH}`);
    assert.equal(height, ICON_HEIGHT, `PNG 高度必须是承诺的 ${ICON_HEIGHT}`);
    assert.ok([1, 2, 4, 8, 16].includes(bitDepth), 'PNG 位深必须合法');
    assert.ok([0, 2, 3, 4, 6].includes(colorType), 'PNG 颜色类型必须合法');
  }
  assert.ok(bytes.length <= MAX_ICON_BYTES, `图标字节数 (${bytes.length}B) 必须 <= ${MAX_ICON_BYTES}B (256 KiB)`);
});
