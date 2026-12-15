/**
 * 页面切换的唯一入口。
 *
 * 职责边界：
 * - 定义页面顺序、默认页与开发模式的 ?page= 深链；
 * - 执行切换并调用离开／进入生命周期；
 * - 通过 onChange 通知外壳重绘，不直接操作 DOM、布局或弹窗。
 *
 * 新增主页面时：在 PAGE_ORDER 中排位，并在 App.js 的 PAGE_MODULES 中登记页面模块。
 */
export const PAGE_ORDER = ['workspace', 'assignments', 'skills']
export const DEFAULT_PAGE = 'workspace'
const DEV_QUERY_KEY = 'page'

export function readInitialPage() {
  if (!import.meta.env.DEV) return null
  return new URLSearchParams(location.search).get(DEV_QUERY_KEY)
}

export function createNavigation({ pages, onChange, initialPage = DEFAULT_PAGE }) {
  let currentId = null

  function resolve(id) {
    if (id && pages.has(id)) return id
    if (pages.has(initialPage)) return initialPage
    return PAGE_ORDER.find((key) => pages.has(key))
  }

  function enter(targetId, fromId) {
    currentId = targetId
    const to = pages.get(targetId)
    onChange?.(to, fromId ? pages.get(fromId) : null)
    to.onEnter?.()
    return to
  }

  function start(id = readInitialPage()) {
    return enter(resolve(id), null)
  }

  function go(id) {
    if (!pages.has(id) || id === currentId) return false
    const from = pages.get(currentId)
    from.onLeave?.()
    enter(id, currentId)
    return true
  }

  function list() {
    return PAGE_ORDER.filter((id) => pages.has(id)).map((id) => pages.get(id))
  }

  return {
    start,
    go,
    list,
    get current() { return currentId },
    get page() { return pages.get(currentId) },
  }
}
