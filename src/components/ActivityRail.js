import { icon } from './ui/icons.js'

/**
 * 左侧导航条：四个入口固定顺序 [文件树][AI 聊天][提示词][作业]。
 *
 * 点亮（active）表示"当前在看哪块"，展开（expanded）表示"这块是否正显示"。
 * 两者分开：空间不足时灯不灭、栏自动收起，用户点一下即可回来。
 */
const ENTRIES = [
  { id: 'explorer', label: '文件树', glyph: 'folder' },
  { id: 'ai', label: 'AI 聊天', glyph: 'message' },
  { id: 'prompts', label: '提示词', glyph: 'skills' },
  { id: 'assignments', label: '作业', glyph: 'assignments' },
]

export function createActivityRail({ onSelect, onOpenSettings }) {
  const element = document.createElement('nav')
  element.className = 'activity-rail'
  element.setAttribute('aria-label', '导航')

  const buttons = new Map()
  const list = document.createElement('div')
  list.className = 'rail-list'

  for (const entry of ENTRIES) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'rail-button'
    button.dataset.entry = entry.id
    button.title = entry.label
    button.setAttribute('aria-label', entry.label)
    button.setAttribute('aria-expanded', 'false')
    button.innerHTML = `${icon(entry.glyph)}<span class="rail-label">${entry.label}</span>`
    button.addEventListener('click', () => onSelect(entry.id))
    list.append(button)
    buttons.set(entry.id, button)
  }

  const settings = document.createElement('button')
  settings.type = 'button'
  settings.className = 'rail-button rail-settings'
  settings.title = '设置'
  settings.setAttribute('aria-label', '设置')
  settings.innerHTML = icon('settings')
  settings.addEventListener('click', () => onOpenSettings())

  element.append(list, settings)

  return {
    element,
    /** 点亮某一入口；收起状态下灯仍亮。 */
    setLit(lit) {
      for (const [entryId, button] of buttons) {
        const active = Boolean(lit?.[entryId])
        button.classList.toggle('is-active', active)
        button.setAttribute('aria-current', active ? 'true' : 'false')
      }
    },
    setActive(id) {
      for (const [entryId, button] of buttons) {
        const active = entryId === id
        button.classList.toggle('is-active', active)
        button.setAttribute('aria-current', active ? 'true' : 'false')
      }
    },
    /** 展开状态用于 aria-expanded 与样式（点亮但收起时加 is-collapsed）。 */
    setExpanded(states) {
      for (const [entryId, button] of buttons) {
        const expanded = Boolean(states[entryId])
        button.classList.toggle('is-expanded', expanded)
        button.classList.toggle('is-collapsed', !expanded)
        button.setAttribute('aria-expanded', String(expanded))
      }
    },
  }
}
