import { icon } from './ui/icons.js'

/**
 * 管理页标题行（55 px）：页面名 + 可选演示标记 + 右侧操作区。
 *
 * 右侧可以传单个按钮（`actionLabel` + `onAction`），也可以传现成的操作元素
 * （例如 `ActionMenu`），由页面决定操作内容。
 */
export function createPageHeading({
  title,
  actionLabel,
  actionIcon = 'plus',
  onAction,
  demo = false,
  chipLabel = '原型演示数据',
  action = null,
}) {
  const element = document.createElement('header')
  element.className = 'page-heading'
  element.innerHTML = `
    <div class="title-group">
      <h1>${title}</h1>
      ${demo ? `<span class="demo-chip">${chipLabel}</span>` : ''}
    </div>
    <div class="page-actions"></div>`

  const actions = element.querySelector('.page-actions')

  if (action) {
    actions.append(action)
  } else if (actionLabel) {
    const button = document.createElement('button')
    button.className = 'button button-primary'
    button.type = 'button'
    button.dataset.pageAction = ''
    button.innerHTML = `${icon(actionIcon)}<span>${actionLabel}</span>`
    button.addEventListener('click', () => onAction?.())
    actions.append(button)
  }

  return { element }
}
