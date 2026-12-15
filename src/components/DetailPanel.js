import { icon } from './ui/icons.js'

/**
 * 右侧详情侧栏外壳：标题行、可滚动正文、可选底部操作。
 * 详情内容由页面渲染；关闭按钮只向上报告，是否隐藏由 App 的右侧槽位决定。
 */
export function createDetailPanel({ title, onClose }) {
  const element = document.createElement('aside')
  element.className = 'detail-panel page-view'
  element.setAttribute('aria-label', title)

  element.innerHTML = `
    <header class="detail-heading">
      <h2>${title}</h2>
      <button class="icon-button" type="button" data-detail-close aria-label="关闭详情">${icon('close')}</button>
    </header>
    <div class="detail-body" data-detail-body></div>
    <footer class="detail-foot" data-detail-foot hidden></footer>`

  const body = element.querySelector('[data-detail-body]')
  const footer = element.querySelector('[data-detail-foot]')

  element.querySelector('[data-detail-close]').addEventListener('click', () => onClose?.())

  function setTitle(text) {
    element.querySelector('h2').textContent = text
    element.setAttribute('aria-label', text)
  }

  function setBody(html) {
    body.innerHTML = html
  }

  function setFooter(html) {
    footer.innerHTML = html
    footer.hidden = !html
  }

  return { element, body, footer, setTitle, setBody, setFooter }
}
