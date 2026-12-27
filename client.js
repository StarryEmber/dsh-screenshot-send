// Browser half of dsh-screenshot-send.
// Registers one client command contribution so the composer's + / slash menu
// gains "Screenshot & send". Running it asks the Host to hide the DSH window,
// open a region picker over the desktop, and return the cropped PNG; the PNG is
// then staged as a normal draft image attachment through ui-conversation.

window.__ModuleLoader__.load({
  id: '@local/dsh-screenshot-send',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const CAPTURE_PATH = '/screenshot-send/capture'
    const COMMAND_NAME = 'screenshot'

    const TEXT = {
      zh: {
        label: '截图发送',
        description: '隐藏 DSH 窗口，框选屏幕区域并添加到输入框',
        added: '截图已添加到输入框，可补充文字后发送',
        canceled: '已取消截图',
        busy: '截图正在进行中',
        failed: '截图失败',
        unavailable: '当前输入框无法添加截图，请等当前消息处理完成后再试',
      },
      en: {
        label: 'Screenshot & send',
        description: 'Hide DSH, pick a screen region, and add it to the composer',
        added: 'Screenshot added to the composer; add text if you like, then send',
        canceled: 'Screenshot canceled',
        busy: 'A screenshot is already in progress',
        failed: 'Screenshot failed',
        unavailable: 'The composer cannot accept a screenshot right now',
      },
    }

    function CameraIcon(props) {
      const size = (props && props.size) || 16
      return h('svg', {
        viewBox: '0 0 24 24',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        style: (props && props.style) || undefined,
      },
        h('path', { d: 'M3.5 8.5h3l1.4-2.2h8.2L17.5 8.5h3a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-17A1.5 1.5 0 0 1 2 18v-8a1.5 1.5 0 0 1 1.5-1.5Z' }),
        h('circle', { cx: 12, cy: 14, r: 3.6 }),
      )
    }

    function languageOf(ctx) {
      try {
        const locale = ctx.get('locale')
        const snap = locale && typeof locale.getSnapshot === 'function' ? locale.getSnapshot() : undefined
        const id = snap && (snap.locale || snap.id || snap.preference)
        if (typeof id === 'string' && id.toLowerCase().startsWith('en')) return 'en'
      } catch {
        /* default to zh */
      }
      return 'zh'
    }

    function bindingOf(ctx, sessionId) {
      try {
        const sessions = ctx.get('sessions')
        return sessions && typeof sessions.binding === 'function' ? sessions.binding(sessionId) : undefined
      } catch {
        return undefined
      }
    }

    function inputOf(ctx, binding) {
      const conversation = ctx.get('conversation')
      if (!conversation || typeof conversation.input?.for !== 'function') return undefined
      try {
        return conversation.input.for(binding.ctx)
      } catch {
        return undefined
      }
    }

    function canAcceptFiles(input) {
      if (!input) return false
      try {
        if (typeof input.canPickFiles === 'function') return input.canPickFiles() === true
        const snapshot = input.state?.getSnapshot?.()
        return snapshot?.phase === 'plain'
      } catch {
        return false
      }
    }

    async function errorTextOf(response, fallback) {
      try {
        const data = await response.json()
        if (data && typeof data.error === 'string' && data.error.trim() !== '') return data.error
      } catch {
        /* non-JSON error body */
      }
      return fallback
    }

    // ui-commands hard-codes the Add section as file/goal/plan/feedback and
    // sends every other client contribution to Commands. There is no public
    // section option, so after its command source has built the empty-query
    // rows we move only our row into the existing Add section. Behavior,
    // picking, availability, and search still come from the official
    // commandUi.register contribution below.
    function placeInAddSection(triggers, commandName) {
      const sources = triggers && triggers.live && Array.isArray(triggers.live.sources)
        ? triggers.live.sources
        : undefined
      const source = sources && sources.find(item => item && item.trigger === '/' && item.name === 'command')
      if (!source || typeof source.candidates !== 'function') return undefined

      const original = source.candidates
      const wrapped = async (session, request) => {
        const rows = await original.call(source, session, request)
        if (!request || request.query !== '' || !Array.isArray(rows)) return rows

        const mine = rows.find(row => row && row.name === commandName)
        if (!mine) return rows
        const rest = rows.filter(row => !(row && row.name === commandName))
        const anchor = rest.find(row => row && row.section !== undefined
          && (row.name === 'file' || row.name === 'goal' || row.name === 'plan' || row.name === 'feedback'))
        if (!anchor) return rows

        const section = anchor.section
        const fileAt = rest.findIndex(row => row && row.name === 'file')
        let insertAt = fileAt >= 0 ? fileAt + 1 : -1
        if (insertAt < 0) {
          for (let index = 0; index < rest.length; index += 1) {
            if (rest[index] && rest[index].section === section) insertAt = index + 1
          }
        }
        if (insertAt < 0) return rows

        return [
          ...rest.slice(0, insertAt),
          { ...mine, section },
          ...rest.slice(insertAt),
        ]
      }
      source.candidates = wrapped
      return () => {
        if (source.candidates === wrapped) source.candidates = original
      }
    }

    return {
      inject: ['commandUi', 'sessions', 'locale'],
      apply(ctx) {
        let busy = false

        const contribution = {
          name: COMMAND_NAME,
          label: () => TEXT[languageOf(ctx)].label,
          description: () => TEXT[languageOf(ctx)].description,
          icon: CameraIcon,
          available(session) {
            const binding = bindingOf(ctx, session.sessionId)
            return binding !== undefined && canAcceptFiles(inputOf(ctx, binding))
          },
          ui: {
            kind: 'action',
            run(session) {
              void runCapture(session)
            },
          },
        }

        async function runCapture(session) {
          const sessionId = session.sessionId
          const lang = languageOf(ctx)
          const text = TEXT[lang]
          let noticeTarget = undefined

          try {
            const binding = bindingOf(ctx, sessionId)
            if (binding === undefined) return
            const input = inputOf(ctx, binding)
            if (!input) return
            noticeTarget = input

            if (busy) {
              input.notify('info', text.busy)
              return
            }
            if (!canAcceptFiles(input)) {
              input.notify('error', text.unavailable)
              return
            }

            busy = true
            const response = await fetch(CAPTURE_PATH, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ lang }),
              cache: 'no-store',
              credentials: 'same-origin',
            })

            // The DSH window is visible again once the Host answers.
            if (response.status === 204) {
              input.notify('info', text.canceled)
              return
            }
            const contentType = response.headers.get('content-type') || ''
            if (!response.ok || !contentType.toLowerCase().includes('image/png')) {
              const detail = await errorTextOf(response, text.failed)
              input.notify('error', detail)
              return
            }

            const blob = await response.blob()
            const file = new File([blob], `screenshot-${Date.now()}.png`, { type: 'image/png' })

            const conversation = ctx.get('conversation')
            const currentBinding = bindingOf(ctx, sessionId)
            const currentInput = currentBinding === undefined ? undefined : inputOf(ctx, currentBinding)
            if (!conversation || typeof conversation.createDrafts !== 'function' || !currentInput) {
              input.notify('error', text.unavailable)
              return
            }
            noticeTarget = currentInput

            const drafts = conversation.createDrafts(sessionId, [file], true)
            if (!currentInput.addAttachments(drafts.map(draft => draft.id))) {
              for (const draft of drafts) conversation.releaseDraftAttachment(draft.id)
              currentInput.notify('error', text.unavailable)
              return
            }
            currentInput.focus()
            currentInput.notify('info', text.added)
          } catch (error) {
            const message = error instanceof Error && error.message ? `: ${error.message}` : ''
            if (noticeTarget) noticeTarget.notify('error', `${text.failed}${message}`)
          } finally {
            busy = false
          }
        }

        ctx.effect(() => ctx.commandUi.register(contribution), 'screenshot-send: command contribution')
        ctx.effect(() => placeInAddSection(ctx.get('inputTriggers'), COMMAND_NAME), 'screenshot-send: place command in Add section')
      },
    }
  },
})
