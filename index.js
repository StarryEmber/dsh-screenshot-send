// Host half of dsh-screenshot-send.
// One authenticated, same-origin POST route runs a Windows screen-region picker:
// hide the foreground window (and every visible DeepSeek Harness window), grab
// the virtual desktop, let the user frame a region, restore the windows, and
// answer with the cropped PNG bytes. The Client half turns those bytes into a
// normal draft image attachment.
//
// Latency: a resident PowerShell helper compiles the C# picker once when the
// plugin loads and then answers capture commands over stdin/stdout, so a click
// no longer pays PowerShell startup or Add-Type compilation. If the helper
// cannot start or dies, capture() falls back to a one-shot spawn of the same
// script.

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

// Warm resident helper. Protocol (one line each):
//   helper -> host : READY                 (once, after the C# helper compiled)
//   host -> helper : base64(JSON) request  { out, err, hint, autoRect }
//   helper -> host : RESULT <code>         (0 = PNG written, 2 = canceled, 1 = error)
// The helper is single-flight by construction: the route's inFlight guard has
// already admitted only one capture when capture() is called.
function createCaptureHelper(pwsh) {
  let child = null
  let buffer = ''
  let stderrTail = ''
  let pending = null
  let ready = false
  let readyTimer = null
  let disposed = false

  function clearReadyTimer() {
    if (readyTimer !== null) {
      clearTimeout(readyTimer)
      readyTimer = null
    }
  }

  function failPending(error) {
    const waiter = pending
    pending = null
    waiter?.reject(error)
  }

  function stop() {
    clearReadyTimer()
    ready = false
    const proc = child
    child = null
    buffer = ''
    if (proc && proc.exitCode === null) {
      try { proc.stdin.write('EXIT\n') } catch { /* pipe already gone */ }
      try { proc.stdin.end() } catch { /* pipe already gone */ }
      try { proc.kill() } catch { /* already gone */ }
    }
    failPending(new Error('capture helper stopped'))
  }

  function onStdout(chunk) {
    buffer += chunk
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '').trim()
      buffer = buffer.slice(index + 1)
      if (line === '') continue
      if (line === 'READY') {
        ready = true
        clearReadyTimer()
        continue
      }
      if (line.startsWith('RESULT ')) {
        const code = Number(line.slice(7).trim())
        const waiter = pending
        pending = null
        waiter?.resolve(Number.isFinite(code) ? code : 1)
      }
    }
  }

  function start() {
    if (disposed || child) return
    const proc = spawn(pwsh, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-STA',
      '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
      '-File', CAPTURE_SCRIPT, '-Server',
    ], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child = proc
    buffer = ''
    stderrTail = ''
    ready = false
    clearReadyTimer()
    // A helper that never becomes READY is stuck; retire it so the next
    // capture starts a fresh one (and any waiter falls back to one-shot).
    readyTimer = setTimeout(() => {
      if (child === proc && !ready) stop()
    }, 20000)
    if (typeof readyTimer.unref === 'function') readyTimer.unref()

    proc.stdout.setEncoding('utf8')
    proc.stderr.setEncoding('utf8')
    proc.stdout.on('data', onStdout)
    proc.stderr.on('data', (chunk) => { stderrTail = (stderrTail + chunk).slice(-2000) })
    proc.stdin.on('error', () => { /* surfaced through the exit handler */ })
    proc.on('error', (error) => {
      if (child === proc) {
        clearReadyTimer()
        child = null
        ready = false
      }
      failPending(error)
    })
    proc.on('exit', (code, signal) => {
      if (child === proc) {
        clearReadyTimer()
        child = null
        ready = false
      }
      const detail = stderrTail.trim()
      failPending(new Error(detail || `capture helper exited (${code ?? signal})`))
    })
  }

  function capture(request) {
    return new Promise((resolve, reject) => {
      start()
      const proc = child
      if (!proc || !proc.stdin.writable) {
        reject(new Error('capture helper is not running'))
        return
      }
      pending = { resolve, reject }
      const line = Buffer.from(JSON.stringify(request), 'utf8').toString('base64')
      try {
        proc.stdin.write(line + '\n')
      } catch (error) {
        pending = null
        reject(error)
      }
    })
  }

  return {
    start,
    capture,
    dispose() {
      disposed = true
      stop()
    },
    get stderrTail() {
      return stderrTail
    },
  }
}

async function capture(helper, lang) {
  const text = ERRORS[lang] ?? ERRORS.zh
  const hint = HINTS[lang] ?? HINTS.zh
  const dir = await mkdtemp(join(tmpdir(), 'dsh-screenshot-'))
  const outFile = join(dir, 'capture.png')
  const errorFile = join(dir, 'error.txt')
  try {
    let code = 1
    try {
      code = await helper.capture({ out: outFile, err: errorFile, hint, autoRect: '' })
    } catch (error) {
      // Warm helper unavailable (spawn failure, crash, or stuck warm-up):
      // fall back to the one-shot script so capture keeps working.
      const warmError = error instanceof Error && error.message ? error.message : String(error)
      const result = await runCaptureHelper(outFile, errorFile, hint)
      if (result.code === 0) {
        code = 0
      } else {
        if (result.code === 2) return { status: 204 }
        let detail = ''
        try { detail = (await readFile(errorFile, 'utf8')).trim() } catch { /* no sidecar */ }
        if (!detail) detail = result.stderr.trim()
        if (!detail) detail = warmError
        return { status: 500, error: detail ? `${text.failed}: ${detail.slice(0, 500)}` : text.failed }
      }
    }

    if (code === 2) return { status: 204 }
    if (code !== 0) {
      let detail = ''
      try { detail = (await readFile(errorFile, 'utf8')).trim() } catch { /* no sidecar */ }
      if (!detail) detail = helper.stderrTail.trim()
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

  const helper = createCaptureHelper(powershellPath())
  // Warm up during plugin load: PowerShell startup, WinForms loading and the
  // Add-Type compilation happen once here instead of inside the first click.
  helper.start()
  ctx.effect(() => () => helper.dispose(), 'screenshot-send: warm capture helper')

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
        const outcome = await capture(helper, locale)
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
