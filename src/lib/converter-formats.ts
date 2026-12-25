/**
 * 转换格式能力真相源。
 *
 * 与 Rust `src-tauri/src/converter.rs` 的 `allowed_targets_for_extension`
 * 保持同源：相同的扩展名、相同的目标集合、相同地排除自身。
 * PDF 输入仅支持纯本地文字层提取（TXT / Markdown），不含 OCR。
 */

export interface ConverterTarget {
  /** 传给后端的规范化 token（小写、无点）。 */
  value: string
  /** UI 显示名。 */
  label: string
  /** 目标能力说明。 */
  note?: string
}

export type ConverterFormatMap = Record<string, ConverterTarget[]>

const IMAGE_TARGETS: ConverterTarget[] = [
  { value: 'png', label: 'PNG' },
  { value: 'jpg', label: 'JPG' },
  { value: 'webp', label: 'WebP' },
  { value: 'bmp', label: 'BMP' },
  { value: 'ico', label: 'ICO' },
  { value: 'gif', label: 'GIF' },
  { value: 'tiff', label: 'TIFF' },
]

const AUDIO_TARGETS: ConverterTarget[] = [
  { value: 'mp3', label: 'MP3' },
  { value: 'wav', label: 'WAV' },
  { value: 'flac', label: 'FLAC' },
  { value: 'aac', label: 'AAC' },
  { value: 'ogg', label: 'OGG' },
]

const VIDEO_TARGETS: ConverterTarget[] = [
  { value: 'mp4', label: 'MP4' },
  { value: 'mkv', label: 'MKV' },
  { value: 'webm', label: 'WebM' },
  { value: 'gif', label: 'GIF' },
]

const DOC_TARGETS: ConverterTarget[] = [
  { value: 'html', label: 'HTML' },
  { value: 'txt', label: 'TXT' },
  { value: 'docx', label: 'DOCX' },
  { value: 'epub', label: 'EPUB' },
  { value: 'md', label: 'Markdown' },
]

const DATA_TARGETS: ConverterTarget[] = [
  { value: 'json', label: 'JSON' },
  { value: 'yaml', label: 'YAML' },
  { value: 'toml', label: 'TOML' },
  { value: 'csv', label: 'CSV' },
]

/** PDF 目标：纯本地文字提取，不做 OCR，也不提供 PDF 输出。 */
const PDF_TARGETS: ConverterTarget[] = [
  { value: 'txt', label: 'TXT', note: '纯本地文字提取，不含 OCR' },
  { value: 'md', label: 'Markdown', note: '纯本地文字提取，不含 OCR' },
]

const EXTENSION_ALIASES: Record<string, string> = {
  jpeg: 'jpg',
  markdown: 'md',
  htm: 'html',
  tif: 'tiff',
  yml: 'yaml',
}

export function normalizeConverterExtension(ext: string): string {
  const lower = ext.trim().replace(/^\.+/, '').toLowerCase()
  return EXTENSION_ALIASES[lower] ?? lower
}

function withoutSelf(targets: ConverterTarget[], ext: string): ConverterTarget[] {
  const self = normalizeConverterExtension(ext)
  return targets.filter((target) => target.value !== self)
}

function buildEntries(
  extensions: string[],
  targets: ConverterTarget[],
): Array<[string, ConverterTarget[]]> {
  return extensions.map((ext) => [ext, withoutSelf(targets, ext)])
}

function dataTargetsFor(ext: string): ConverterTarget[] {
  const self = normalizeConverterExtension(ext)
  return DATA_TARGETS.filter(
    (target) => target.value !== self && !(self === 'csv' && target.value === 'toml'),
  )
}

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'ico', 'gif', 'tif', 'tiff']
const AUDIO_EXTENSIONS = ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'opus', 'wma', 'aif', 'aiff', 'alac']
const VIDEO_EXTENSIONS = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'wmv', 'flv', 'm4v', 'ts', 'mpeg', 'mpg', '3gp', 'ogv']
const DOC_EXTENSIONS = ['docx', 'md', 'markdown', 'html', 'htm', 'txt', 'epub', 'doc', 'odt', 'rtf', 'tex', 'latex', 'rst', 'org']
const DATA_EXTENSIONS = ['json', 'yaml', 'yml', 'toml', 'csv']

/** 与 Rust `allowed_targets_for_extension` 同源的「扩展名 → 目标格式」映射。 */
export const CONVERTER_TARGETS: ConverterFormatMap = {
  pdf: PDF_TARGETS,
  ...Object.fromEntries(buildEntries(IMAGE_EXTENSIONS, IMAGE_TARGETS)),
  ...Object.fromEntries(buildEntries(AUDIO_EXTENSIONS, AUDIO_TARGETS)),
  ...Object.fromEntries(buildEntries(VIDEO_EXTENSIONS, VIDEO_TARGETS)),
  ...Object.fromEntries(buildEntries(DOC_EXTENSIONS, DOC_TARGETS)),
  ...Object.fromEntries(DATA_EXTENSIONS.map((ext) => [ext, dataTargetsFor(ext)])),
}

export function targetsForExtension(ext: string): ConverterTarget[] {
  return CONVERTER_TARGETS[normalizeConverterExtension(ext)] ?? []
}

const LABEL_BY_VALUE: Record<string, string> = {
  png: 'PNG',
  jpg: 'JPG',
  jpeg: 'JPG',
  webp: 'WebP',
  bmp: 'BMP',
  ico: 'ICO',
  gif: 'GIF',
  tif: 'TIFF',
  tiff: 'TIFF',
  mp3: 'MP3',
  wav: 'WAV',
  flac: 'FLAC',
  aac: 'AAC',
  ogg: 'OGG',
  mp4: 'MP4',
  mkv: 'MKV',
  webm: 'WebM',
  mov: 'MOV',
  avi: 'AVI',
  wmv: 'WMV',
  flv: 'FLV',
  m4v: 'M4V',
  ts: 'TS',
  mpeg: 'MPEG',
  mpg: 'MPG',
  '3gp': '3GP',
  ogv: 'OGV',
  html: 'HTML',
  htm: 'HTML',
  txt: 'TXT',
  docx: 'DOCX',
  epub: 'EPUB',
  md: 'Markdown',
  markdown: 'Markdown',
  json: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  csv: 'CSV',
}

/** 把后端 token（如 md / webp）或 UI 标签统一成显示名。 */
export function formatLabel(value: string): string {
  const key = normalizeConverterExtension(value)
  if (!key) return '—'
  return LABEL_BY_VALUE[key] ?? key.toUpperCase()
}
