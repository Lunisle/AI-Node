import { icon } from './ui/icons.js'

/**
 * 页面主操作菜单：一个主按钮展开若干操作。
 * 支持本地动作与外链动作（外链用新标签打开），并处理 Esc、外部点击与方向键。
 */
export function createActionMenu({ label, iconName = 'plus', items }) {
  const element = document.createElement('div')
  element.className = 'action-menu'

  function itemHtml(item) {
    const hint = item.hint ? `<span class="menu-note">${item.hint}</span>` : ''
    if (item.href) {
      return `<a class="menu-item" role="menuitem" href="${item.href}" target="_blank" rel="noopener noreferrer" data-menu-id="${item.id}">
        <span class="menu-label">${item.label}</span>${hint}
      </a>`
    }
    return `<button class="menu-item" type="button" role="menuitem" data-menu-id="${item.id}">
      <span class="menu-label">${item.label}</span>${hint}
    </button>`
  }

  element.innerHTML = `
    <button class="button button-primary action-menu-trigger" type="button" aria-haspopup="menu" aria-expanded="false">
      ${icon(iconName)}<span>${label}</span>${icon('chevronDown', 'action-menu-chevron')}
    </button>
    <div class="action-menu-list" role="menu" hidden>
      ${items.map(itemHtml).join('')}
    </div>`

  const trigger = element.querySelector('.action-menu-trigger')
  const list = element.querySelector('.action-menu-list')

  function open({ focusFirst = false } = {}) {
    list.hidden = false
    trigger.setAttribute('aria-expanded', 'true')
    if (focusFirst) list.querySelector('.menu-item')?.focus()
  }

  function close({ focusTrigger = false } = {}) {
    list.hidden = true
    trigger.setAttribute('aria-expanded', 'false')
    if (focusTrigger) trigger.focus()
  }

  trigger.addEventListener('click', (event) => {
    if (list.hidden) open({ focusFirst: event.detail === 0 })
    else close()
  })

  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      open({ focusFirst: true })
    }
  })

  list.addEventListener('keydown', (event) => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return
    event.preventDefault()
    const focusables = [...list.querySelectorAll('.menu-item')]
    const current = focusables.indexOf(document.activeElement)
    const next = event.key === 'ArrowDown'
      ? (current + 1) % focusables.length
      : (current - 1 + focusables.length) % focusables.length
    focusables[next]?.focus()
  })

  element.addEventListener('click', (event) => {
    const target = event.target.closest('[data-menu-id]')
    if (!target) return
    const item = items.find((entry) => entry.id === target.dataset.menuId)
    // 外链由浏览器打开新标签，其余动作关闭菜单后执行
    close({ focusTrigger: !item?.href })
    if (item && !item.href) item.onSelect?.()
  })

  document.addEventListener('click', (event) => {
    if (!element.contains(event.target)) close()
  })

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || list.hidden) return
    event.stopPropagation()
    close({ focusTrigger: true })
  })

  return { element }
}
