import { icon } from '../components/ui/icons.js'
import { appApi } from '../services/api.js'

/** 按顺序拼接所有非空模块（卡片上的直接注入用）。 */
export function composePrompt(modules) {
  return (modules || [])
    .map((item) => String(item?.text ?? '').trim())
    .filter(Boolean)
    .join('\n\n')
}

/** 填写模式的拼接：固定行原样保留，填写行用用户输入的值；空值跳过。 */
function composeFilled(modules, values) {
  let out = ''
  modules.forEach((mod, index) => {
    if (mod.type === 'fill') {
      const value = String(values.get(index) ?? '').trim()
      if (!value) return
      if (out && !out.endsWith('\n') && !out.endsWith('：') && !out.endsWith(':')) out += '\n'
      out += value
      return
    }
    const text = String(mod.text ?? '').trim()
    if (!text) return
    if (out && !out.endsWith('\n') && !out.endsWith('：') && !out.endsWith(':')) out += '\n'
    out += text
  })
  return out.trim()
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function mountDialog(html) {
  const overlay = document.createElement('div')
  overlay.className = 'modal-backdrop'
  overlay.innerHTML = html
  const close = () => overlay.remove()
  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close()
  })
  document.body.append(overlay)
  return { overlay, close }
}

function rowIndex(index) {
  const span = document.createElement('span')
  span.className = 'prompt-row-index'
  span.textContent = String(index + 1)
  return span
}

/**
 * 填写模式：只有文字和填写框。
 * 固定行 = 文字（可含换行，原样显示）；填写行 = 输入框，模板文本作为占位提示，填写后消失。
 */
export function openPromptFillDialog({ template, onInject }) {
  const { overlay, close } = mountDialog(`
    <section class="settings-dialog prompt-dialog prompt-fill-dialog" role="dialog" aria-modal="true" aria-labelledby="prompt-fill-title">
      <header class="dialog-head">
        <h2 id="prompt-fill-title">${escapeHtml(template.title)}</h2>
        <button class="icon-button" type="button" data-action="cancel" aria-label="关闭">${icon('close')}</button>
      </header>
      <div class="prompt-dialog-body prompt-fill-body">
        <div class="prompt-fill-flow" data-fill-flow></div>
      </div>
      <footer class="settings-footer">
        <button class="button button-secondary" type="button" data-action="cancel">取消</button>
        <button class="button button-primary" type="button" data-action="inject">注入</button>
      </footer>
    </section>`)

  const flow = overlay.querySelector('[data-fill-flow]')
  const modules = (template.modules || []).map((item) => ({
    type: item.type === 'fill' ? 'fill' : 'fixed',
    text: String(item.text ?? ''),
  }))
  const values = new Map()

  for (const mod of modules) {
    if (mod.type === 'fill') {
      const index = modules.indexOf(mod)
      const field = document.createElement('div')
      field.className = 'prompt-fill-field'
      const chips = document.createElement('div')
      chips.className = 'prompt-fill-chips'
      chips.hidden = true
      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'prompt-fill-input'
      input.placeholder = mod.text
      input.spellcheck = false
      const pick = document.createElement('button')
      pick.type = 'button'
      pick.className = 'prompt-fill-pick'
      pick.title = '选择文件'
      pick.setAttribute('aria-label', '选择文件')
      pick.innerHTML = icon('paperclip')
      const selected = []
      const sync = () => {
        const base = input.value.trim()
        values.set(index, [base, ...selected].filter(Boolean).join('\n'))
      }
      const renderChips = () => {
        chips.textContent = ''
        selected.forEach((file, order) => {
          const chip = document.createElement('span')
          chip.className = 'prompt-fill-chip'
          chip.title = file
          chip.innerHTML = icon('fileText')
          const name = document.createElement('span')
          name.className = 'prompt-fill-chip-name'
          name.textContent = file.split(/[\\/]/).pop() || file
          const remove = document.createElement('button')
          remove.type = 'button'
          remove.className = 'prompt-fill-chip-remove'
          remove.setAttribute('aria-label', '移除文件')
          remove.textContent = '×'
          remove.addEventListener('click', () => {
            selected.splice(order, 1)
            renderChips()
            sync()
          })
          chip.append(name, remove)
          chips.append(chip)
        })
        chips.hidden = !selected.length
      }
      input.addEventListener('input', sync)
      pick.addEventListener('click', async () => {
        try {
          const files = await appApi.pickFiles()
          if (!Array.isArray(files) || !files.length) return
          for (const file of files) if (!selected.includes(file)) selected.push(file)
          renderChips()
          sync()
        } catch {
          // 选择文件失败不阻塞填写
        }
      })
      field.append(chips, input, pick)
      flow.append(field)
    } else if (mod.text.trim()) {
      const text = document.createElement('div')
      text.className = 'prompt-fill-text'
      text.textContent = mod.text
      flow.append(text)
    }
  }
  for (const button of overlay.querySelectorAll('[data-action="cancel"], [data-action="close"]')) {
    button.addEventListener('click', close)
  }
  const injectBtn = overlay.querySelector('[data-action="inject"]')
  injectBtn.addEventListener('click', async () => {
    injectBtn.disabled = true
    try {
      const base = composeFilled(modules, values)
      await onInject(base)
      close()
    } finally {
      injectBtn.disabled = false
    }
  })

  const firstInput = flow.querySelector('input')
  firstInput?.focus()
  return { close }
}

/** 编辑模式：标题 + 行式模块列表（固定行浅灰、填写行浅蓝），可增删、上下移动。 */
export function openPromptEditDialog({ template = null, onSave, onDelete, toast }) {
  const isNew = !template
  const rows = template && template.modules?.length
    ? template.modules.map((item) => ({ type: item.type === 'fill' ? 'fill' : 'fixed', text: String(item.text ?? '') }))
    : [{ type: 'fixed', text: '' }, { type: 'fill', text: '' }]

  const { overlay, close } = mountDialog(`
    <section class="settings-dialog prompt-dialog prompt-edit-dialog" role="dialog" aria-modal="true" aria-labelledby="prompt-edit-title">
      <header class="dialog-head">
        <h2 id="prompt-edit-title">${isNew ? '新建提示词' : '编辑提示词'}</h2>
        <button class="icon-button" type="button" data-action="cancel" aria-label="关闭">${icon('close')}</button>
      </header>
      <div class="prompt-dialog-body">
        <input class="prompt-title-input" data-title maxlength="60" placeholder="标题" value="${escapeHtml(template?.title || '')}">
        <p class="setting-note prompt-file-note">${isNew ? '保存后会在配置文件目录/prompts 下生成 prompt_XX.json' : `文件：${escapeHtml(template?.file || template?.id || '')}`}</p>
        <div class="prompt-rows" data-rows></div>
      </div>
      <footer class="settings-footer prompt-edit-footer">
        <div class="prompt-add-group">
          <button class="button button-secondary" type="button" data-action="add-fixed">新增固定行</button>
          <button class="button button-secondary" type="button" data-action="add-fill">新增填写行</button>
        </div>
        ${isNew ? '' : '<button class="button button-danger" type="button" data-action="delete">删除</button>'}
        <button class="button button-secondary" type="button" data-action="cancel">取消</button>
        <button class="button button-primary" type="button" data-action="save">保存</button>
      </footer>
    </section>`)

  const titleInput = overlay.querySelector('[data-title]')
  const rowsHost = overlay.querySelector('[data-rows]')
  const saveBtn = overlay.querySelector('[data-action="save"]')
  const deleteBtn = overlay.querySelector('[data-action="delete"]')

  function renderRows(focusLast = false) {
    rowsHost.textContent = ''
    if (!rows.length) {
      const empty = document.createElement('p')
      empty.className = 'empty-hint'
      empty.textContent = '还没有行，点击左下角按钮添加。'
      rowsHost.append(empty)
    }
    rows.forEach((mod, index) => {
      const row = document.createElement('div')
      row.className = `prompt-row is-${mod.type}`

      const area = document.createElement('textarea')
      area.className = 'prompt-row-text'
      area.spellcheck = false
      area.value = mod.text
      area.addEventListener('input', () => {
        mod.text = area.value
      })

      const tools = document.createElement('div')
      tools.className = 'prompt-row-tools'
      const makeTool = (action, label) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'prompt-row-tool'
        btn.dataset.action = action
        btn.title = label
        btn.setAttribute('aria-label', label)
        btn.textContent = action === 'up' ? '↑' : action === 'down' ? '↓' : '×'
        btn.addEventListener('click', () => {
          if (action === 'up' && index > 0) {
            ;[rows[index - 1], rows[index]] = [rows[index], rows[index - 1]]
            renderRows()
          } else if (action === 'down' && index < rows.length - 1) {
            ;[rows[index + 1], rows[index]] = [rows[index], rows[index + 1]]
            renderRows()
          } else if (action === 'remove') {
            rows.splice(index, 1)
            renderRows()
          }
        })
        return btn
      }
      tools.append(makeTool('up', '上移一行'), makeTool('down', '下移一行'), makeTool('remove', '删除此行'))

      row.append(rowIndex(index), area, tools)
      rowsHost.append(row)
    })
    if (focusLast) {
      const areas = rowsHost.querySelectorAll('textarea')
      const last = areas[areas.length - 1]
      last?.focus()
    }
  }

  renderRows()

  function addRow(type) {
    rows.push({ type, text: '' })
    renderRows(true)
  }

  overlay.querySelector('[data-action="add-fixed"]').addEventListener('click', () => addRow('fixed'))
  overlay.querySelector('[data-action="add-fill"]').addEventListener('click', () => addRow('fill'))

  for (const button of overlay.querySelectorAll('[data-action="cancel"], [data-action="close"]')) {
    button.addEventListener('click', close)
  }

  saveBtn.addEventListener('click', async () => {
    const title = titleInput.value.trim()
    if (!title) {
      toast?.('请填写标题')
      titleInput.focus()
      return
    }
    saveBtn.disabled = true
    try {
      const ok = await onSave({
        id: template?.id,
        title,
        modules: rows.map((item) => ({ type: item.type, text: item.text })),
      })
      if (ok) close()
    } finally {
      saveBtn.disabled = false
    }
  })

  deleteBtn?.addEventListener('click', async () => {
    if (!window.confirm(`确定删除「${template.title}」吗？`)) return
    deleteBtn.disabled = true
    try {
      const ok = await onDelete(template.id)
      if (ok) close()
    } finally {
      deleteBtn.disabled = false
    }
  })

  titleInput.focus()
  titleInput.select()
  return { close }
}
