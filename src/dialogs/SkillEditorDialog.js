import { icon } from '../components/ui/icons.js'
import { library } from '../services/api.js'

const LIMITS = {
  name: 60,
  description: 200,
  content: 8000,
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * 技能编辑弹窗：名称、简介、正文。
 *
 * 保存走 `library:skillSave`；新建时 id 由主进程按名称生成（`user.<slug>`），
 * 编辑时 id 不变、正文变化自动递增 patch 版本。
 * 返回 Promise：保存成功 resolve 保存后的技能对象，取消或关闭 resolve null。
 */
export function openSkillEditor({ skill, toast } = {}) {
  const editing = Boolean(skill?.id)
  const initial = {
    name: skill?.name || '',
    description: skill?.description || '',
    content: skill?.content || '',
  }

  return new Promise((resolve) => {
    const overlay = document.createElement('div')
    overlay.className = 'modal-backdrop'
    overlay.innerHTML = `
      <section class="skill-dialog" role="dialog" aria-modal="true" aria-labelledby="skill-dialog-title">
        <header class="dialog-head">
          <h2 id="skill-dialog-title">${editing ? '编辑技能' : '新建技能'}</h2>
          <div class="dialog-actions">
            <button class="icon-button" type="button" data-action="close" aria-label="关闭技能编辑">${icon('close')}</button>
          </div>
        </header>
        <div class="skill-dialog-body">
          <label class="skill-field">
            <span class="skill-field-label">名称<span class="skill-count" data-count="name">${initial.name.length}/${LIMITS.name}</span></span>
            <input class="settings-input" type="text" data-field="name" maxlength="${LIMITS.name}"
              placeholder="如：结构化笔记风格" value="${escapeHtml(initial.name)}">
          </label>
          <label class="skill-field">
            <span class="skill-field-label">简介<span class="skill-count" data-count="description">${initial.description.length}/${LIMITS.description}</span></span>
            <input class="settings-input" type="text" data-field="description" maxlength="${LIMITS.description}"
              placeholder="一句话说明它影响什么，如：要点前置符号、层级不超过三级" value="${escapeHtml(initial.description)}">
          </label>
          <label class="skill-field">
            <span class="skill-field-label">正文<span class="skill-count" data-count="content">${initial.content.length}/${LIMITS.content}</span></span>
            <textarea class="settings-input skill-content-input" data-field="content" rows="14" maxlength="${LIMITS.content}"
              placeholder="写给模型的写作要求，例如：&#10;- 每条要点前加 ▶&#10;- 小节标题不超过三级&#10;- 不编造未提供的数字">${escapeHtml(initial.content)}</textarea>
          </label>
          <p class="skill-field-hint">正文会原样注入提示词。写“怎么表达”，不要写“怎么使用工具”——工具权限由应用控制。</p>
          <p class="skill-error" data-error hidden></p>
        </div>
        <footer class="skill-dialog-foot">
          <button class="button" type="button" data-action="cancel">取消</button>
          <button class="button button-primary" type="button" data-action="save">${editing ? '保存' : '创建'}</button>
        </footer>
      </section>`

    const dialog = overlay.querySelector('.skill-dialog')
    const errorLine = overlay.querySelector('[data-error]')
    const saveButton = overlay.querySelector('[data-action="save"]')
    const fields = {
      name: overlay.querySelector('[data-field="name"]'),
      description: overlay.querySelector('[data-field="description"]'),
      content: overlay.querySelector('[data-field="content"]'),
    }
    const previousFocus = document.activeElement
    let closed = false
    let saving = false

    function close(result) {
      if (closed) return
      closed = true
      document.removeEventListener('keydown', onKeydown, true)
      overlay.remove()
      if (previousFocus instanceof HTMLElement) previousFocus.focus()
      resolve(result || null)
    }

    function onKeydown(event) {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      close(null)
    }

    function showError(message) {
      errorLine.textContent = message
      errorLine.hidden = false
    }

    function updateCounts() {
      for (const [key, limit] of Object.entries(LIMITS)) {
        overlay.querySelector(`[data-count="${key}"]`).textContent = `${fields[key].value.length}/${limit}`
      }
    }

    function validate() {
      const name = fields.name.value.trim()
      const description = fields.description.value.trim()
      const content = fields.content.value.trim()
      if (!name) return { error: '名称不能为空' }
      if (name.length > LIMITS.name) return { error: `名称不能超过 ${LIMITS.name} 个字符` }
      if (!description) return { error: '简介不能为空' }
      if (!content) return { error: '正文不能为空' }
      return { value: { name, description, content } }
    }

    async function save() {
      if (saving) return
      const checked = validate()
      if (checked.error) {
        showError(checked.error)
        fields.name.focus()
        return
      }
      saving = true
      saveButton.disabled = true
      saveButton.textContent = '保存中…'
      errorLine.hidden = true
      try {
        const payload = editing ? { id: skill.id, ...checked.value } : checked.value
        const result = await library.skillSave(payload)
        toast?.(editing ? `已保存「${result.skill.name}」` : `已创建「${result.skill.name}」`)
        close(result.skill)
      } catch (error) {
        showError(error.message || '保存失败')
        saving = false
        saveButton.disabled = false
        saveButton.textContent = editing ? '保存' : '创建'
      }
    }

    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) {
        close(null)
        return
      }
      const action = event.target.closest('[data-action]')?.dataset.action
      if (action === 'close' || action === 'cancel') close(null)
      else if (action === 'save') void save()
    })

    overlay.addEventListener('input', (event) => {
      if (event.target.matches('[data-field]')) updateCounts()
    })

    overlay.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void save()
    })

    document.addEventListener('keydown', onKeydown, true)
    document.body.append(overlay)
    dialog.setAttribute('tabindex', '-1')
    fields.name.focus()
    fields.name.select()
  })
}
