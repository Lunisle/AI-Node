/**
 * 轻提示：只报告当前状态或未接入原因，不表示操作成功。
 */
export function createToast() {
  const element = document.createElement('div')
  element.className = 'toast'
  element.setAttribute('role', 'status')
  element.setAttribute('aria-live', 'polite')
  element.hidden = true

  let timer

  function show(message) {
    clearTimeout(timer)
    element.textContent = message
    element.hidden = false
    timer = setTimeout(() => { element.hidden = true }, 3600)
  }

  return { element, show }
}
