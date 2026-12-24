/**
 * curl 命令解析器 —— 纯文本、纯函数，只做本地解析，绝不执行输入。
 *
 * 覆盖浏览器 "Copy as cURL" 的常见写法：
 * - 反斜杠（bash）/ 反引号（PowerShell）/ 脱字符（cmd）行尾续行
 * - 单引号、双引号、$'...' 转义字符串
 * - -H / --header、-A / --user-agent、-e / --referer、-b / --cookie、
 *   -u / --user（Basic Authorization）、-X / --request、
 *   -d / --data / --data-raw / --data-binary、--url 与位置 URL
 */

export interface CurlParseSuccess {
  ok: true
  url: string
  headers: Record<string, string>
  referer: string
  userAgent: string
  authorization: string
  cookie: string
  method: string
  data?: string
}

export interface CurlParseError {
  ok: false
  error: string
}

export type CurlParseResult = CurlParseSuccess | CurlParseError

interface TokenizeResult {
  tokens: string[]
  error?: string
}

/** ANSI-C 转义串 $'...'：返回转义后的值与结束位置（不含右引号）。 */
function readAnsiC(input: string, start: number): { value: string; end: number } | null {
  let value = ''
  let i = start
  while (i < input.length) {
    const ch = input[i]
    if (ch === "'") return { value, end: i + 1 }
    if (ch !== '\\') {
      value += ch
      i += 1
      continue
    }
    const next = input[i + 1]
    if (next === undefined) return null
    switch (next) {
      case 'n':
        value += '\n'
        i += 2
        break
      case 'r':
        value += '\r'
        i += 2
        break
      case 't':
        value += '\t'
        i += 2
        break
      case 'a':
        value += '\x07'
        i += 2
        break
      case 'b':
        value += '\b'
        i += 2
        break
      case 'f':
        value += '\f'
        i += 2
        break
      case 'v':
        value += '\v'
        i += 2
        break
      case 'e':
      case 'E':
        value += '\x1b'
        i += 2
        break
      case 'x': {
        let hex = ''
        let j = i + 2
        while (j < input.length && hex.length < 2 && /[0-9a-fA-F]/.test(input[j])) hex += input[j++]
        if (hex.length > 0) {
          value += String.fromCharCode(parseInt(hex, 16))
          i = j
        } else {
          value += 'x'
          i += 2
        }
        break
      }
      case 'u': {
        const hex = input.slice(i + 2, i + 6)
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          value += String.fromCharCode(parseInt(hex, 16))
          i += 6
        } else {
          value += 'u'
          i += 2
        }
        break
      }
      case '0':
      case '1':
      case '2':
      case '3':
      case '4':
      case '5':
      case '6':
      case '7': {
        let oct = ''
        let j = i + 1
        while (j < input.length && oct.length < 3 && /[0-7]/.test(input[j])) oct += input[j++]
        value += String.fromCharCode(parseInt(oct, 8))
        i = j
        break
      }
      default:
        // \' \" \\ \? 等：去掉反斜杠，保留字符本身
        value += next
        i += 2
    }
  }
  return null
}

function tokenizeCurl(input: string): TokenizeResult {
  const tokens: string[] = []
  let current = ''
  let inToken = false
  let quote: "'" | '"' | null = null
  let i = 0

  const finish = () => {
    if (inToken) {
      tokens.push(current)
      current = ''
      inToken = false
    }
  }

  while (i < input.length) {
    const ch = input[i]

    if (quote === "'") {
      // PowerShell 单引号内用 '' 表示一个字面单引号
      if (ch === "'" && input[i + 1] === "'") {
        current += "'"
        i += 2
        continue
      }
      if (ch === "'") {
        quote = null
        i += 1
        continue
      }
      current += ch
      i += 1
      continue
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null
        i += 1
        continue
      }
      if (ch === '\\' && i + 1 < input.length) {
        const next = input[i + 1]
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          current += next
          i += 2
          continue
        }
        if (next === '\n') {
          i += 2
          continue
        }
        current += ch
        i += 1
        continue
      }
      // PowerShell 双引号内用反引号转义
      if (ch === '`' && i + 1 < input.length) {
        current += input[i + 1]
        i += 2
        continue
      }
      current += ch
      i += 1
      continue
    }

    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      finish()
      i += 1
      continue
    }
    if (ch === "'") {
      quote = "'"
      inToken = true
      i += 1
      continue
    }
    if (ch === '"') {
      quote = '"'
      inToken = true
      i += 1
      continue
    }
    if (ch === '\\' && i + 1 < input.length) {
      current += input[i + 1]
      inToken = true
      i += 2
      continue
    }
    if ((ch === '`' || ch === '^') && i + 1 < input.length) {
      current += input[i + 1]
      inToken = true
      i += 2
      continue
    }
    if (ch === '$' && input[i + 1] === "'") {
      const ansi = readAnsiC(input, i + 2)
      if (!ansi) return { tokens: [], error: 'cURL 命令中的引号没有闭合' }
      current += ansi.value
      inToken = true
      i = ansi.end
      continue
    }
    current += ch
    inToken = true
    i += 1
  }

  if (quote) return { tokens: [], error: 'cURL 命令中的引号没有闭合' }
  finish()
  return { tokens }
}

/** 去掉换行续行符与终端提示符，统一 CRLF。 */
function normalizeCurlInput(input: string): string {
  let text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  // bash: 行尾 \；PowerShell: 行尾 `；cmd: 行尾 ^
  text = text
    .replace(/\\[ \t]*\n/g, ' ')
    .replace(/`[ \t]*\n/g, ' ')
    .replace(/\^[ \t]*\n/g, ' ')
  // 从终端复制时可能带上的提示符：$ curl ... / > ... / PS C:\...> curl ...
  text = text.replace(/^[ \t]*(?:PS[^\n>]*>|[$>])[ \t]+/gm, '')
  return text
}

function isUrlCandidate(value: string): boolean {
  if (!value) return false
  try {
    const parsed = new URL(value)
    return (
      ['http:', 'https:', 'ftp:', 'ftps:', 'sftp:', 'ws:', 'wss:', 'magnet:', 'ed2k:', 'thunder:', 'file:'].includes(parsed.protocol) ||
      parsed.hostname.length > 0
    )
  } catch {
    return false
  }
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0
    out += alphabet[a >> 2]
    out += alphabet[((a & 3) << 4) | (b >> 4)]
    out += i + 1 < bytes.length ? alphabet[((b & 15) << 2) | (c >> 6)] : '='
    out += i + 2 < bytes.length ? alphabet[c & 63] : '='
  }
  return out
}

/** 常见 curl 取值选项：只吞掉参数，不做任何网络或文件访问。 */
const CORE_VALUE_OPTIONS = new Set([
  '--url', '--header', '--user-agent', '--referer', '--cookie', '--user', '--request',
  '--data', '--data-raw', '--data-binary', '--data-ascii', '--data-urlencode', '--json',
])

const OTHER_VALUE_OPTIONS = new Set([
  '--abstract-unix-socket', '--alt-svc', '--aws-sigv4', '--cacert', '--capath', '--cert', '--cert-type',
  '--ciphers', '--connect-timeout', '--connect-to', '--continue-at', '--cookie-jar', '--crlfile', '--curves',
  '--dns-interface', '--dns-ipv4-addr', '--dns-ipv6-addr', '--dns-servers', '--doh-url', '--dump-header',
  '--ech', '--etag-compare', '--etag-save', '--expect100-timeout', '--form', '--form-string', '--ftp-account',
  '--ftp-alternative-to-user', '--ftp-method', '--ftp-port', '--ftp-ssl-ccc-mode', '--happy-eyeballs-timeout-ms',
  '--header-file', '--hostpubmd5', '--hostpubsha256', '--hsts', '--interface', '--ip-tos', '--keepalive-time',
  '--key', '--key-type', '--krb', '--libcurl', '--limit-rate', '--local-port', '--login-options', '--mail-auth',
  '--mail-from', '--mail-rcpt', '--max-filesize', '--max-redirs', '--max-time', '--netrc-file', '--noproxy',
  '--oauth2-bearer', '--output', '--output-dir', '--pass', '--pinnedpubkey', '--preproxy', '--proto',
  '--proto-default', '--proto-redir', '--proxy', '--proxy-cacert', '--proxy-capath', '--proxy-cert',
  '--proxy-cert-type', '--proxy-ciphers', '--proxy-crlfile', '--proxy-header', '--proxy-key', '--proxy-key-type',
  '--proxy-pass', '--proxy-pinnedpubkey', '--proxy-service-name', '--proxy-tls13-ciphers', '--proxy-tlsauthtype',
  '--proxy-tlspassword', '--proxy-tlsuser', '--proxy-tlsv1', '--proxy-user', '--proxy1.0', '--pubkey', '--quote',
  '--range', '--request-target', '--resolve', '--retry', '--retry-delay', '--retry-max-time', '--sasl-authzid',
  '--service-name', '--socks4', '--socks4a', '--socks5', '--socks5-hostname', '--socks5-user', '--speed-limit',
  '--speed-time', '--stderr', '--telnet-option', '--tftp-blksize', '--tls-max', '--tls13-ciphers', '--tlsauthtype',
  '--tlspassword', '--tlsuser', '--trace', '--trace-ascii', '--unix-socket', '--upload-file', '--url-query',
  '--variable', '--write-out', '--xattr',
])

const SHORT_VALUE_OPTIONS: Record<string, string> = {
  '-H': '--header',
  '-A': '--user-agent',
  '-e': '--referer',
  '-b': '--cookie',
  '-u': '--user',
  '-X': '--request',
  '-d': '--data',
  '-F': '--form',
  '-o': '--output',
  '-m': '--max-time',
  '-x': '--proxy',
  '-U': '--proxy-user',
  '-E': '--cert',
  '-K': '--config',
  '-D': '--dump-header',
  '-w': '--write-out',
  '-T': '--upload-file',
  '-r': '--range',
  '-y': '--speed-limit',
  '-Y': '--speed-time',
  '-c': '--cookie-jar',
  '-C': '--continue-at',
  '-P': '--ftp-port',
  '-Q': '--quote',
  '-t': '--telnet-option',
  '-z': '--time-cond',
}

export function parseCurlCommand(input: string): CurlParseResult {
  if (typeof input !== 'string' || !input.trim()) {
    return { ok: false, error: '请粘贴 cURL 命令' }
  }

  const tokenized = tokenizeCurl(normalizeCurlInput(input))
  if (tokenized.error) return { ok: false, error: tokenized.error }
  const tokens = tokenized.tokens
  if (tokens.length === 0) return { ok: false, error: '请粘贴 cURL 命令' }

  const headers: Record<string, string> = {}
  const urlCandidates: string[] = []
  const dataParts: string[] = []
  let hasData = false
  let explicitMethod: string | undefined

  const setHeader = (name: string, value: string) => {
    const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase())
    headers[key ?? name] = value
  }
  const appendCookie = (value: string) => {
    const key = Object.keys(headers).find((k) => k.toLowerCase() === 'cookie')
    if (key) headers[key] = `${headers[key]}; ${value}`
    else headers.Cookie = value
  }

  /** 返回值 true 表示已识别并消费；false 表示普通选项。 */
  const applyOption = (name: string, value: string): boolean => {
    switch (name) {
      case '--header': {
        const colon = value.indexOf(':')
        if (colon > 0) {
          const headerName = value.slice(0, colon).trim()
          if (headerName) setHeader(headerName, value.slice(colon + 1).trim())
        }
        return true
      }
      case '--user-agent':
        setHeader('User-Agent', value)
        return true
      case '--referer':
        setHeader('Referer', value)
        return true
      case '--cookie':
        appendCookie(value)
        return true
      case '--user': {
        const credentials = value.includes(':') ? value : `${value}:`
        setHeader('Authorization', `Basic ${toBase64(credentials)}`)
        return true
      }
      case '--request':
        explicitMethod = value.trim().toUpperCase()
        return true
      case '--data':
      case '--data-raw':
      case '--data-binary':
      case '--data-ascii':
      case '--data-urlencode':
        dataParts.push(value)
        hasData = true
        return true
      case '--json':
        dataParts.push(value)
        hasData = true
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
          setHeader('Content-Type', 'application/json')
        }
        return true
      case '--url':
        urlCandidates.push(value)
        return true
      default:
        return false
    }
  }

  let i = 0
  while (i < tokens.length) {
    const token = tokens[i]

    if (token === '--') {
      for (let j = i + 1; j < tokens.length; j++) {
        if (isUrlCandidate(tokens[j])) urlCandidates.push(tokens[j])
      }
      break
    }

    if (token.startsWith('--')) {
      const eq = token.indexOf('=')
      const name = eq >= 0 ? token.slice(0, eq) : token
      let value: string | undefined = eq >= 0 ? token.slice(eq + 1) : undefined

      if (name === '--head') explicitMethod = 'HEAD'

      if (CORE_VALUE_OPTIONS.has(name)) {
        if (value === undefined) {
          if (i + 1 >= tokens.length) return { ok: false, error: `选项 ${name} 缺少参数` }
          value = tokens[++i]
        }
        applyOption(name, value)
      } else if (OTHER_VALUE_OPTIONS.has(name)) {
        if (value === undefined && i + 1 < tokens.length) i += 1
      }
      // 其余长选项按布尔开关忽略（-L / --compressed / --insecure 等）
      i += 1
      continue
    }

    if (token.startsWith('-') && token.length > 1) {
      const shortName = token.slice(0, 2)
      const mapped = SHORT_VALUE_OPTIONS[shortName]
      if (mapped) {
        let value: string | undefined = token.length > 2 ? token.slice(2) : undefined
        if (value?.startsWith('=')) value = value.slice(1)
        if (value === undefined) {
          if (i + 1 >= tokens.length) return { ok: false, error: `选项 ${shortName} 缺少参数` }
          value = tokens[++i]
        }
        applyOption(mapped, value)
      } else if (token === '-I') {
        explicitMethod = 'HEAD'
      }
      // 其余短选项（-L、-s、-S、--compressed 等）直接忽略
      i += 1
      continue
    }

    if (isUrlCandidate(token)) urlCandidates.push(token)
    i += 1
  }

  const url = urlCandidates.find((candidate) => isUrlCandidate(candidate))
  if (!url) {
    if (urlCandidates.length > 0) return { ok: false, error: `无法识别的 URL：${urlCandidates[0]}` }
    return { ok: false, error: '未找到 URL：请在 cURL 命令中提供下载链接或 --url <url>' }
  }

  const headerValue = (name: string): string => {
    const key = Object.keys(headers).find((k) => k.toLowerCase() === name)
    return key ? headers[key] : ''
  }

  const result: CurlParseSuccess = {
    ok: true,
    url,
    headers,
    referer: headerValue('referer'),
    userAgent: headerValue('user-agent'),
    authorization: headerValue('authorization'),
    cookie: headerValue('cookie'),
    method: explicitMethod || (hasData ? 'POST' : 'GET'),
  }
  if (hasData) result.data = dataParts.join('&')
  return result
}
