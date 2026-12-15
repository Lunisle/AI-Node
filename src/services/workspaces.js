const STORAGE_KEY = 'ainote.workspaces.v1'
const MAX_WORKSPACES = 12

function read() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    return Array.isArray(value)
      ? value.filter((item) => item && typeof item.path === 'string' && item.path)
      : []
  } catch {
    return []
  }
}

function write(list) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_WORKSPACES)))
  } catch {
    // 浏览器拒绝本地存储时不影响工作区本身。
  }
}

export function listWorkspaces() {
  return read()
}

export function rememberWorkspace({ path, name }) {
  if (!path) return listWorkspaces()
  const previous = read().filter((item) => item.path !== path)
  const next = [{ path, name: name || path, openedAt: Date.now() }, ...previous]
  write(next)
  return next.slice(0, MAX_WORKSPACES)
}

export function renameWorkspace(path, name) {
  const next = read().map((item) => (item.path === path ? { ...item, name } : item))
  write(next)
  return next
}

export function removeWorkspace(path) {
  const next = read().filter((item) => item.path !== path)
  write(next)
  return next
}
