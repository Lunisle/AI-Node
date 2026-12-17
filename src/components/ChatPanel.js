import { icon } from './ui/icons.js'
import { dsh as dshApi } from '../services/api.js'

/**
 * AI 面板：右侧直接托管 DSH 的网页。
 *
 * 登录、模型、权限、上下文与缓存命中都发生在 DSH 自己的页面里，壳不再实现聊天。
 * 壳只负责三件事：把服务起起来、把状态显示清楚、服务挂了给出重试入口。
 */
export function createChatPanel(ctx) {
  const { toast } = ctx
  const element = document.createElement('aside')
  element.className = 'chat-panel'
  element.setAttribute('aria-label', 'AI 助手')

  element.innerHTML = `
    <header class="panel-heading">
      <h2>AI 助手<span class="chat-channel">DeepSeek Harness</span></h2>
      <div class="panel-actions">
        <button class="icon-button" type="button" data-action="maximize" aria-label="最大化 AI 区" title="最大化 AI 区">${icon('modules')}</button>
        <button class="icon-button" type="button" data-action="reload" aria-label="重启 AI 服务" title="重启 AI 服务">${icon('refresh')}</button>
      </div>
    </header>
    <div class="chat-host" data-chat-host>
      <div class="chat-empty" data-chat-state>
        ${icon('message', 'chat-empty-icon')}
        <p data-state-title>正在连接 AI 服务</p>
        <span class="chat-empty-hint" data-state-hint>第一次启动需要几秒钟。</span>
        <div class="chat-empty-actions">
          <button class="button secondary" type="button" data-action="retry" hidden>重试</button>
          <button class="button secondary" type="button" data-action="install-pick" hidden>选择其他组件包</button>
          <button class="button primary" type="button" data-action="install" hidden>安装 AI 组件</button>
        </div>
      </div>
      <webview data-chat-view hidden></webview>
    </div>`

  const host = element.querySelector('[data-chat-host]')
  const view = element.querySelector('[data-chat-view]')
  const stateBox = element.querySelector('[data-chat-state]')
  const stateTitle = element.querySelector('[data-state-title]')
  const stateHint = element.querySelector('[data-state-hint]')
  const retryButton = element.querySelector('[data-action="retry"]')
  const installButton = element.querySelector('[data-action="install"]')
  const installPickButton = element.querySelector('[data-action="install-pick"]')

  let unsubscribe = () => {}
  let starting = false
  let installing = false
  let runtimeInfo = null
  let lastStatus = null

  function showState(title, hint, { retry = false, install = false, pick = false } = {}) {
    view.hidden = true
    stateBox.hidden = false
    stateTitle.textContent = title
    stateHint.textContent = hint
    retryButton.hidden = !retry
    installButton.hidden = !install
    installPickButton.hidden = !pick
  }

  function showView(url) {
    if (!url) return
    stateBox.hidden = true
    view.hidden = false
    if (view.getAttribute('src') === url) return
    view.setAttribute('src', url)
    view.setAttribute('partition', 'persist:ainote-dsh')
  }

  async function start() {
    if (starting) return
    starting = true
    showState('正在连接 AI 服务', '第一次启动需要几秒钟。')
    try {
      const status = await dshApi.start()
      if (status?.state === 'ready') showView(status.url)
      else if (status?.state === 'failed') showState('AI 服务没有起来', status.message || '请重试或查看设置里的说明。', { retry: true })
    } catch (error) {
      showState('AI 服务没有起来', error?.message || String(error), { retry: true })
    } finally {
      starting = false
    }
  }

  function applyStatus(status) {
    if (!status) return
    lastStatus = status
    if (status.state === 'ready' && status.url) {
      showView(status.url)
      return
    }
    if (status.state === 'starting') {
      showState('正在启动 AI 服务', '稍等几秒。')
      return
    }
    if (status.state === 'failed') {
      const missing = status.code === 'AI_MISSING' || runtimeInfo?.installed === false
      if (missing) {
        showMissing()
        return
      }
      showState('AI 服务已停止', status.message || '点击重试重新启动。', { retry: true })
      return
    }
    showState('AI 服务未运行', '点击重试启动。', { retry: true })
  }

  function showMissing() {
    const name = runtimeInfo?.candidate?.name
    showState(
      '尚未安装 AI 组件',
      name
        ? `检测到组件包 ${name}，点击“安装 AI 组件”解压到用户目录；也可以从其他文件夹选择组件包。`
        : '请选择 AI 组件包（Ainote-AI-Pack-*.7z），解压到用户目录后即可使用 AI。',
      { install: true, pick: Boolean(name) },
    )
  }

  async function refreshRuntime() {
    try {
      runtimeInfo = await dshApi.runtime()
    } catch {
      runtimeInfo = null
    }
    return runtimeInfo
  }

  async function runInstall(packPath) {
    if (installing) return
    installing = true
    installButton.disabled = true
    installPickButton.disabled = true
    try {
      const pack = packPath || ''
      if (!pack) return
      showState('正在安装 AI 组件', '正在解压组件包，约需 1–4 分钟，请勿关闭窗口。')
      await dshApi.installPack(pack)
      await refreshRuntime()
      await start()
    } catch (error) {
      showState('安装 AI 组件失败', error?.message || String(error), { install: true, retry: true, pick: true })
    } finally {
      installing = false
      installButton.disabled = false
      installPickButton.disabled = false
    }
  }

  installButton.addEventListener('click', async () => {
    let pack = runtimeInfo?.candidate?.path || ''
    if (!pack) {
      const picked = await dshApi.pickPack()
      if (!picked || picked.canceled || !picked.path) return
      pack = picked.path
    }
    await runInstall(pack)
  })

  installPickButton.addEventListener('click', async () => {
    const picked = await dshApi.pickPack()
    if (!picked || picked.canceled || !picked.path) return
    await runInstall(picked.path)
  })

  element.querySelector('[data-action="reload"]').addEventListener('click', async () => {
    toast.show('正在重启 AI 服务')
    view.hidden = true
    view.removeAttribute('src')
    await dshApi.stop().catch(() => {})
    await start()
  })
  retryButton.addEventListener('click', () => { void start() })
  element.querySelector('[data-action="maximize"]').addEventListener('click', () => {
    element.dispatchEvent(new CustomEvent('ainote:toggle-max', { bubbles: true }))
  })

  try {
    unsubscribe = dshApi.onStatus(applyStatus)
    dshApi.state().then(applyStatus).catch(() => {})
    refreshRuntime().then((info) => {
      if (info && !info.installed && lastStatus && lastStatus.state !== 'ready' && lastStatus.state !== 'starting') {
        showMissing()
      }
    })
    void start()
  } catch (error) {
    showState('未连接桌面能力', error?.message || '请通过 Electron 外壳启动。', { retry: true })
  }

  return {
    element,
    async setPrompt(text) {
      if (!text || view.hidden) return false
      const script = `(() => {
        const nodes = [...document.querySelectorAll('textarea, [contenteditable="true"]')]
        const box = nodes.filter((n) => n.offsetWidth > 0 && n.offsetHeight > 0).pop()
        if (!box) return 'no-composer'
        const value = ${JSON.stringify(text)}
        box.focus()
        if (box.tagName === 'TEXTAREA') {
          const proto = Object.getPrototypeOf(box)
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(box, value)
          box.dispatchEvent(new Event('input', { bubbles: true }))
        } else {
          const range = document.createRange()
          range.selectNodeContents(box)
          const selection = window.getSelection()
          selection.removeAllRanges()
          selection.addRange(range)
          document.execCommand('insertText', false, value)
          if (!box.textContent.trim()) {
            box.textContent = value
            box.dispatchEvent(new InputEvent('input', { bubbles: true }))
          }
        }
        return box.tagName + ':' + (box.value ?? box.textContent).slice(0, 12)
      })()`
      try {
        const result = await view.executeJavaScript(script)
        return typeof result === 'string' && result !== 'no-composer'
      } catch {
        return false
      }
    },
    /**
     * 注入并发送一条提示词（初始化工作区时用）。
     * DSH 尚未就绪时轮询等待，直到输入框和发送按钮都可用。
     */
    async sendPrompt(text, timeoutMs = 45000) {
      if (!text) return false
      const deadline = Date.now() + timeoutMs
      const script = `(async () => {
        const nodes = [...document.querySelectorAll('textarea, [contenteditable="true"]')]
        const box = nodes.filter((n) => n.offsetWidth > 0 && n.offsetHeight > 0).pop()
        if (!box) return 'no-composer'
        const value = ${JSON.stringify(text)}
        box.focus()
        if (box.tagName === 'TEXTAREA') {
          const proto = Object.getPrototypeOf(box)
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(box, value)
          box.dispatchEvent(new Event('input', { bubbles: true }))
        } else {
          const range = document.createRange()
          range.selectNodeContents(box)
          const selection = window.getSelection()
          selection.removeAllRanges()
          selection.addRange(range)
          document.execCommand('insertText', false, value)
          if (!box.textContent.trim()) {
            box.textContent = value
            box.dispatchEvent(new InputEvent('input', { bubbles: true }))
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 400))
        const sendButton = [...document.querySelectorAll('button')].find((b) =>
          (b.getAttribute('aria-label') || b.getAttribute('title') || '').includes('发送'),
        )
        if (!sendButton || sendButton.disabled) return 'no-send'
        sendButton.click()
        return 'sent'
      })()`
      while (Date.now() < deadline) {
        if (!view.hidden && view.getAttribute('src')) {
          try {
            const result = await view.executeJavaScript(script)
            if (result === 'sent') return true
          } catch {
            // webview 正在加载或跳转，稍后重试
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 600))
      }
      return false
    },
    destroy() {
      unsubscribe()
    },
  }
}
