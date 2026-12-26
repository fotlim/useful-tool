#!/usr/bin/env node
/**
 * 今日壁纸插件打包器
 *
 * 仅使用 Node 内置模块（fs / path / zlib / crypto）生成标准 ZIP：
 *   - 读取 plugins-packages/wallpaper/（递归，排除 dist/）
 *   - 严格校验 manifest id / version、入口文件与工作台卡片入口
 *   - 输出 plugins-packages/dist/useful.wallpaper-1.0.0.zip
 *   - 输出同名 .sha256（内容为 `<hex>  <zip文件名>`）
 */

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..')
const PLUGIN_ID = 'useful.wallpaper'
const PLUGIN_VERSION = '1.0.0'
const PLUGIN_DIR = path.join(REPO_ROOT, 'plugins-packages', 'wallpaper')
const OUTPUT_DIR = path.join(REPO_ROOT, 'plugins-packages', 'dist')
const ZIP_NAME = `${PLUGIN_ID}-${PLUGIN_VERSION}.zip`
const ZIP_PATH = path.join(OUTPUT_DIR, ZIP_NAME)
const SHA_PATH = `${ZIP_PATH}.sha256`

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function dosDateTime(input) {
  const date = input instanceof Date && Number.isFinite(input.getTime()) ? input : new Date()
  const year = Math.max(1980, Math.min(2107, date.getFullYear()))
  return {
    time: ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | (Math.floor(date.getSeconds() / 2) & 0x1f),
    date: (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f),
  }
}

function fail(message) {
  throw new Error(message)
}

function assertSafeRelative(relativePath, label) {
  if (typeof relativePath !== 'string' || relativePath.trim() === '') fail(`${label} 不能为空`)
  if (path.isAbsolute(relativePath) || /^[a-zA-Z]:/.test(relativePath)) fail(`${label} 必须是相对路径：${relativePath}`)
  const parts = relativePath.split(/[\\/]/)
  if (parts.includes('..')) fail(`${label} 不允许包含 ..：${relativePath}`)
  const absolute = path.resolve(PLUGIN_DIR, relativePath)
  const rootWithSeparator = PLUGIN_DIR + path.sep
  if (absolute !== PLUGIN_DIR && !absolute.startsWith(rootWithSeparator)) fail(`${label} 越出插件目录：${relativePath}`)
  return absolute
}

function readManifest() {
  const manifestPath = path.join(PLUGIN_DIR, 'manifest.json')
  if (!fs.existsSync(manifestPath)) fail(`manifest.json 不存在：${manifestPath}`)
  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    fail(`manifest.json 解析失败：${error.message}`)
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) fail('manifest.json 必须是 JSON 对象')
  if (manifest.schemaVersion !== 1) fail(`manifest.schemaVersion 必须为 1（实际 ${JSON.stringify(manifest.schemaVersion)}）`)
  if (manifest.id !== PLUGIN_ID) fail(`manifest.id 必须为 ${PLUGIN_ID}（实际 ${JSON.stringify(manifest.id)}）`)
  if (manifest.version !== PLUGIN_VERSION) fail(`manifest.version 必须为 ${PLUGIN_VERSION}（实际 ${JSON.stringify(manifest.version)}）`)
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) fail(`manifest.version 不是语义化版本：${manifest.version}`)
  if (manifest.capabilityScope !== 'sandbox') fail(`manifest.capabilityScope 必须为 sandbox（实际 ${JSON.stringify(manifest.capabilityScope)}）`)
  if (Object.prototype.hasOwnProperty.call(manifest, 'nativeBindings')) fail('sandbox 插件禁止声明 nativeBindings')

  const entryPath = assertSafeRelative(manifest.entry, 'manifest.entry')
  if (!fs.existsSync(entryPath) || !fs.statSync(entryPath).isFile()) fail(`manifest.entry 文件不存在：${manifest.entry}`)

  if (!Array.isArray(manifest.dashboardWidgets) || manifest.dashboardWidgets.length < 1 || manifest.dashboardWidgets.length > 2) {
    fail('manifest.dashboardWidgets 必须为 1–2 项')
  }
  const widgetEntries = []
  manifest.dashboardWidgets.forEach((widget, index) => {
    if (!widget || typeof widget !== 'object') fail(`dashboardWidgets[${index}] 不是对象`)
    if (!widget.entry) fail(`dashboardWidgets[${index}].entry 缺失`)
    const widgetPath = assertSafeRelative(widget.entry, `dashboardWidgets[${index}].entry`)
    if (!fs.existsSync(widgetPath) || !fs.statSync(widgetPath).isFile()) fail(`工作台卡片入口不存在：${widget.entry}`)
    widgetEntries.push(widget.entry)
  })

  if (manifest.icon) {
    const iconPath = assertSafeRelative(manifest.icon, 'manifest.icon')
    if (!fs.existsSync(iconPath) || !fs.statSync(iconPath).isFile()) fail(`manifest.icon 文件不存在：${manifest.icon}`)
  }

  const expectedZipName = `${manifest.id}-${manifest.version}.zip`
  if (expectedZipName !== ZIP_NAME) fail(`输出文件名与 manifest 不一致：期望 ${expectedZipName}，实际 ${ZIP_NAME}`)

  return { manifest, entry: manifest.entry, widgetEntries }
}

function collectFiles() {
  const files = []
  function walk(directory) {
    const entries = fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'dist') continue
        walk(fullPath)
      } else if (entry.isFile()) {
        files.push(fullPath)
      } else if (entry.isSymbolicLink()) {
        const stat = fs.statSync(fullPath)
        if (stat.isFile()) files.push(fullPath)
      }
    }
  }
  walk(PLUGIN_DIR)
  return files.sort((a, b) => {
    const relA = path.relative(PLUGIN_DIR, a).split(path.sep).join('/')
    const relB = path.relative(PLUGIN_DIR, b).split(path.sep).join('/')
    return relA < relB ? -1 : relA > relB ? 1 : 0
  })
}

function buildZip(files) {
  const chunks = []
  const centralRecords = []
  let offset = 0

  for (const filePath of files) {
    const relativePath = path.relative(PLUGIN_DIR, filePath).split(path.sep).join('/')
    const data = fs.readFileSync(filePath)
    const stat = fs.statSync(filePath)
    const checksum = crc32(data)
    const compressed = deflateRawSync(data, { level: 9 })
    const useDeflate = compressed.length < data.length
    const payload = useDeflate ? compressed : data
    const nameBuffer = Buffer.from(relativePath, 'utf8')
    const stamp = dosDateTime(stat.mtime)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0x0800, 6) // UTF-8 filename flag
    localHeader.writeUInt16LE(useDeflate ? 8 : 0, 8)
    localHeader.writeUInt16LE(stamp.time, 10)
    localHeader.writeUInt16LE(stamp.date, 12)
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(payload.length, 18)
    localHeader.writeUInt32LE(data.length, 22)
    localHeader.writeUInt16LE(nameBuffer.length, 26)
    localHeader.writeUInt16LE(0, 28)

    chunks.push(localHeader, nameBuffer, payload)
    centralRecords.push({
      relativePath,
      checksum,
      method: useDeflate ? 8 : 0,
      compressedSize: payload.length,
      uncompressedSize: data.length,
      time: stamp.time,
      date: stamp.date,
      offset,
    })
    offset += localHeader.length + nameBuffer.length + payload.length
  }

  const centralDirectoryOffset = offset
  for (const record of centralRecords) {
    const nameBuffer = Buffer.from(record.relativePath, 'utf8')
    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(0x031e, 4) // version made by: Unix / 3.0
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0x0800, 8)
    centralHeader.writeUInt16LE(record.method, 10)
    centralHeader.writeUInt16LE(record.time, 12)
    centralHeader.writeUInt16LE(record.date, 14)
    centralHeader.writeUInt32LE(record.checksum, 16)
    centralHeader.writeUInt32LE(record.compressedSize, 20)
    centralHeader.writeUInt32LE(record.uncompressedSize, 24)
    centralHeader.writeUInt16LE(nameBuffer.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38)
    centralHeader.writeUInt32LE(record.offset, 42)
    chunks.push(centralHeader, nameBuffer)
    offset += centralHeader.length + nameBuffer.length
  }

  const centralDirectorySize = offset - centralDirectoryOffset
  const endOfCentralDirectory = Buffer.alloc(22)
  endOfCentralDirectory.writeUInt32LE(0x06054b50, 0)
  endOfCentralDirectory.writeUInt16LE(0, 4)
  endOfCentralDirectory.writeUInt16LE(0, 6)
  endOfCentralDirectory.writeUInt16LE(centralRecords.length, 8)
  endOfCentralDirectory.writeUInt16LE(centralRecords.length, 10)
  endOfCentralDirectory.writeUInt32LE(centralDirectorySize, 12)
  endOfCentralDirectory.writeUInt32LE(centralDirectoryOffset, 16)
  endOfCentralDirectory.writeUInt16LE(0, 20)
  chunks.push(endOfCentralDirectory)

  return Buffer.concat(chunks)
}

function verifyZip(buffer, expectedEntries) {
  let eocdOffset = -1
  const earliest = Math.max(0, buffer.length - 22 - 0xffff)
  for (let i = buffer.length - 22; i >= earliest; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) fail('ZIP 结构校验失败：找不到 End Of Central Directory')
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10)
  const centralSize = buffer.readUInt32LE(eocdOffset + 12)
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16)
  if (totalEntries !== expectedEntries) fail(`ZIP 结构校验失败：中央目录条目 ${totalEntries} ≠ 实际文件 ${expectedEntries}`)
  if (centralOffset + centralSize > eocdOffset) fail('ZIP 结构校验失败：中央目录越界')
  let cursor = centralOffset
  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) fail(`ZIP 结构校验失败：第 ${i + 1} 个中央目录项签名错误`)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    cursor += 46 + nameLength + extraLength + commentLength
  }
  if (cursor !== centralOffset + centralSize) fail('ZIP 结构校验失败：中央目录长度不一致')
}

function formatKiB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KiB`
}

function main() {
  if (!fs.existsSync(PLUGIN_DIR)) fail(`插件目录不存在：${PLUGIN_DIR}`)
  const { manifest, widgetEntries } = readManifest()
  const files = collectFiles()
  if (!files.length) fail('插件目录没有可打包文件')

  const zipBuffer = buildZip(files)
  verifyZip(zipBuffer, files.length)

  fs.mkdirSync(OUTPUT_DIR, { recursive: true })
  fs.writeFileSync(ZIP_PATH, zipBuffer)
  const sha256 = createHash('sha256').update(zipBuffer).digest('hex')
  fs.writeFileSync(SHA_PATH, `${sha256}  ${ZIP_NAME}`, 'utf8')

  console.log('插件打包完成')
  console.log(`  zip:      ${ZIP_PATH}`)
  console.log(`  size:     ${zipBuffer.length} bytes (${formatKiB(zipBuffer.length)})`)
  console.log(`  sha256:   ${sha256}`)
  console.log(`  sha file: ${SHA_PATH}`)
  console.log(`  entries:  ${files.length}`)
  console.log(`  entry:    ${manifest.entry}`)
  console.log(`  widgets:  ${widgetEntries.join(', ')}`)
}

try {
  main()
} catch (error) {
  console.error(`[plugin-pack-wallpaper] 错误：${error && error.message ? error.message : String(error)}`)
  process.exit(1)
}
