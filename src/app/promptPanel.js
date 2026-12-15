import { icon } from '../components/ui/icons.js'
import { prompts as promptsApi } from '../services/api.js'
import { composePrompt, openPromptEditDialog, openPromptFillDialog } from '../dialogs/PromptDialog.js'

/**
 * 提示词区：替换中列显示，不挤占编辑区。
 *
 * 每条模板是一个独立 JSON 文件（固定模块 + 填写模块），存于用户目录 prompts 文件夹。
 * 卡片只展示标题、简介和「填写 / 编辑 / 注入」三个按钮。
 */
export function createPromptPanel({ toast, inject }) {
  const element = document.createElement('section')
  element.className = 'prompt-panel page-view'
  element.innerHTML = `
    <header class="prompt-heading">
      <h1>提示词</h1>
      <button class="button button-primary" type="button" data-action="new">${icon('plus')}<span>新建</span></button>
    </header>
    <div class="prompt-list" data-prompt-list></div>`

  const list = element.querySelector('[data-prompt-list]')
  element.querySelector('[data-action="new"]').addEventListener('click', () => editTemplate(null))

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // 剪贴板不可用时静默失败，用户仍可手动选中复制
    }
  }

  async function injectText(text) {
    const ok = await inject(text)
    if (!ok) {
      await copyText(text)
      toast('AI 还没就绪，已复制到剪贴板')
      return
    }
    toast('已注入 AI 输入框')
  }

  function editTemplate(template) {
    openPromptEditDialog({
      template,
      toast,
      onSave: async (data) => {
        try {
          await promptsApi.save(data)
          await load()
          toast('已保存')
          return true
        } catch (error) {
          toast(error?.message || '保存失败')
          return false
        }
      },
      onDelete: async (id) => {
        try {
          await promptsApi.remove(id)
          await load()
          toast('已删除')
          return true
        } catch (error) {
          toast(error?.message || '删除失败')
          return false
        }
      },
    })
  }

  function card(template) {
    const node = document.createElement('article')
    node.className = 'prompt-card'
    node.innerHTML = `
      <div class="prompt-card-copy">
        <h2 class="prompt-card-title"></h2>
        <p class="prompt-card-summary"></p>
      </div>
      <div class="prompt-card-actions">
        <button class="button button-small" type="button" data-action="fill">填写</button>
        <button class="button button-small button-secondary" type="button" data-action="edit">编辑</button>
        <button class="button button-small button-secondary" type="button" data-action="inject">注入</button>
      </div>`
    node.querySelector('.prompt-card-title').textContent = template.title
    node.querySelector('.prompt-card-summary').textContent = template.summary || ''

    node.querySelector('[data-action="fill"]').addEventListener('click', () => {
      openPromptFillDialog({
        template,
        onInject: (text) => injectText(text),
      })
    })
    node.querySelector('[data-action="edit"]').addEventListener('click', () => editTemplate(template))
    node.querySelector('[data-action="inject"]').addEventListener('click', () => {
      void injectText(composePrompt(template.modules))
    })
    return node
  }

  async function load() {
    try {
      const templates = await promptsApi.list()
      list.textContent = ''
      if (!templates.length) {
        const empty = document.createElement('p')
        empty.className = 'empty-hint'
        empty.textContent = '还没有提示词模板。'
        list.append(empty)
        return
      }
      for (const template of templates) list.append(card(template))
    } catch (error) {
      list.innerHTML = `<p class="empty-hint">读取失败：${String(error?.message || '未知错误')}</p>`
    }
  }

  void load()
  return { element, refresh: load }
}
