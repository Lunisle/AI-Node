import { icon } from '../components/ui/icons.js'

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
}

const FIELDS = [
  { key: 'name', label: '作业名称', placeholder: '必填', required: true },
  { key: 'subject', label: '作业科目', placeholder: '如：软件工程' },
  { key: 'dueDate', label: '截至日期', placeholder: '如：2026-09-15' },
  { key: 'source', label: '来源文件地址', placeholder: '如：课件/第1章.pdf' },
  { key: 'content', label: '作业内容', placeholder: '作业要求与内容', multiline: true },
]

/**
 * 作业新增 / 编辑弹窗。确认后调用 onSave(patch)，关闭弹窗由调用方在保存成功后执行。
 */
export function openAssignmentDialog({ item = null, onSave } = {}) {
  const isEdit = Boolean(item)
  const overlay = document.createElement('div')
  overlay.className = 'modal-backdrop'
  overlay.innerHTML = `
    <section class="settings-dialog assignment-dialog" role="dialog" aria-modal="true" aria-labelledby="assignment-dialog-title">
      <header class="dialog-head">
        <h2 id="assignment-dialog-title">${isEdit ? '编辑作业' : '新增作业'}</h2>
        <button class="icon-button" type="button" data-action="cancel" aria-label="关闭">${icon('close')}</button>
      </header>
      <div class="assignment-dialog-body">
        ${FIELDS.map((field) => `
        <label class="assignment-field">
          <span>${field.label}${field.required ? ' *' : ''}</span>
          ${field.multiline
            ? `<textarea data-field="${field.key}" rows="7" placeholder="${field.placeholder}">${escapeHtml(item?.[field.key])}</textarea>`
            : `<input data-field="${field.key}" maxlength="300" placeholder="${field.placeholder}" value="${escapeHtml(item?.[field.key])}">`}
        </label>`).join('')}
        <p class="setting-note assignment-dialog-error" data-error hidden></p>
      </div>
      <footer class="settings-footer">
        <button class="button button-secondary" type="button" data-action="cancel">取消</button>
        <button class="button button-primary" type="button" data-action="confirm">确认</button>
      </footer>
    </section>`

  const error = overlay.querySelector('[data-error]')
  const close = () => {
    document.removeEventListener('keydown', onKeydown)
    overlay.remove()
  }
  const onKeydown = (event) => {
    if (event.key === 'Escape') close()
  }
  const submit = async () => {
    const patch = {}
    for (const field of FIELDS) {
      patch[field.key] = overlay.querySelector(`[data-field="${field.key}"]`)?.value.trim() || ''
    }
    if (!patch.name) {
      error.textContent = '作业名称不能为空'
      error.hidden = false
      overlay.querySelector('[data-field="name"]')?.focus()
      return
    }
    error.hidden = true
    try {
      await onSave?.(patch)
      close()
    } catch (err) {
      error.textContent = err?.message || '保存失败'
      error.hidden = false
    }
  }

  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close()
    if (event.target.closest('[data-action="cancel"]')) close()
    if (event.target.closest('[data-action="confirm"]')) void submit()
  })
  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && event.target.tagName !== 'TEXTAREA') {
      event.preventDefault()
      void submit()
    }
  })
  document.addEventListener('keydown', onKeydown)
  document.body.appendChild(overlay)
  overlay.querySelector('[data-field="name"]')?.focus()
}
