// Host half of dsh-screenshot-send.
// One authenticated, same-origin POST route runs a Windows screen-region picker:
// hide the foreground window (and every visible DeepSeek Harness window), grab
// the virtual desktop, let the user frame a region, restore the windows, and
// answer with the cropped PNG bytes. The Client half turns those bytes into a
// normal draft image attachment.

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CAPTURE_SCRIPT = join(HERE, 'scripts', 'capture.ps1')
const ROUTE = '/screenshot-send/capture'

const HINTS = {
  zh: '拖动框选区域 · 双击或 Enter 全屏 · 右键或 Esc 取消',
  en: 'Drag to select · Double-click or Enter for full screen · Right-click or Esc to cancel',
}

const ERRORS = {
  zh: {
    busy: '已有截图正在进行中',
    windowsOnly: '截图发送目前只支持 Windows 桌面端',
    helperMissing: '找不到截图脚本，请重新安装插件',
    failed: '截图失败',
    empty: '截图没有生成图片',
  },
  en: {
    busy: 'A screenshot is already in progress',
    windowsOnly: 'Screenshot & send currently supports Windows only',
    helperMissing: 'Capture script is missing; reinstall the plugin',
    failed: 'Screenshot failed',
    empty: 'The screenshot produced no image',
  },
}

export const inject = ['webServer']

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  })
  res.end(body)
}

function readBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sameOrigin(req) {
  const origin = req.headers?.origin
  const host = req.headers?.host
  if (origin === undefined) return true
  if (host === undefined) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

function powershellPath() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
  const full = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return existsSync(full) ? full : 'powershell.exe'
}

function runCaptureHelper(outFile, errorFile, hint) {
  return new Promise((resolve, reject) => {
    const args = [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-STA',
      '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
      '-File', CAPTURE_SCRIPT,
      '-OutFile', outFile,
      '-ErrorFile', errorFile,
      '-Hint', hint,
    ]
    const child = spawn(powershellPath(), args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    child.on('error', reject)
    child.on('close', (code) => { resolve({ code: code ?? 1, stdout, stderr }) })
  })
}

async function capture(lang) {
  const text = ERRORS[lang] ?? ERRORS.zh
  const dir = await mkdtemp(join(tmpdir(), 'dsh-screenshot-'))
  const outFile = join(dir, 'capture.png')
  const errorFile = join(dir, 'error.txt')
  try {
    const result = await runCaptureHelper(outFile, errorFile, HINTS[lang] ?? HINTS.zh)
    if (result.code === 2) return { status: 204 }
    if (result.code !== 0) {
      let detail = ''
      try { detail = (await readFile(errorFile, 'utf8')).trim() } catch { /* no sidecar */ }
      if (!detail) detail = result.stderr.trim()
      return { status: 500, error: detail ? `${text.failed}: ${detail.slice(0, 500)}` : text.failed }
    }
    let png
    try { png = await readFile(outFile) } catch { return { status: 500, error: text.empty } }
    if (png.length === 0) return { status: 500, error: text.empty }
    return { status: 200, png }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

export function apply(ctx) {
  if (process.platform !== 'win32') {
    ctx.logger?.info?.('screenshot-send: capture route is inactive outside Windows')
    return
  }

  let inFlight = false

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE,
    handler: async (req, res) => {
      const originOk = sameOrigin(req)
      const method = String(req.method || 'GET').toUpperCase()
      if (!originOk) {
        sendJson(res, 403, { ok: false, error: 'cross-origin request refused' })
        return
      }
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }

      let body = {}
      try {
        const raw = await readBody(req)
        body = raw ? JSON.parse(raw) : {}
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid JSON body' })
        return
      }
      const locale = body?.lang === 'en' ? 'en' : 'zh'
      const text = ERRORS[locale]

      if (!existsSync(CAPTURE_SCRIPT)) {
        sendJson(res, 500, { ok: false, error: text.helperMissing })
        return
      }
      if (inFlight) {
        sendJson(res, 409, { ok: false, error: text.busy })
        return
      }

      inFlight = true
      try {
        const outcome = await capture(locale)
        if (outcome.status === 204) {
          res.writeHead(204, { 'cache-control': 'no-store' })
          res.end()
          return
        }
        if (outcome.status !== 200) {
          sendJson(res, outcome.status, { ok: false, error: outcome.error })
          return
        }
        res.writeHead(200, {
          'content-type': 'image/png',
          'content-length': outcome.png.length,
          'cache-control': 'no-store',
        })
        res.end(outcome.png)
      } catch (error) {
        sendJson(res, 500, { ok: false, error: `${text.failed}: ${error instanceof Error ? error.message : String(error)}` })
      } finally {
        inFlight = false
      }
    },
  }), 'screenshot-send: capture route')
}
