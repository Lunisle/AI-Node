import { icon } from './ui/icons.js'

/**
 * 列表页空态：图标、标题、说明与一个主操作。
 * 只在确无数据时显示，不用来掩盖加载失败或未接入状态。
 */
export function createEmptyState({ iconName, title, description, actionLabel, onAction }) {
  const element = document.createElement('div')
  element.className = 'grid-empty'
  element.innerHTML = `
    ${icon(iconName, 'grid-empty-icon')}
    <h2>${title}</h2>
    <p>${description}</p>
    <button class="button button-primary" type="button" data-empty-action>${actionLabel}</button>`

  element.querySelector('[data-empty-action]').addEventListener('click', () => onAction?.())

  return element
}
