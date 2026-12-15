'use strict'

function ok(data) {
  return { ok: true, data }
}

function fail(error) {
  return {
    ok: false,
    reason: error?.reason || 'INTERNAL',
    message: error?.message || '全局库操作失败',
    details: error?.details,
    errors: Array.isArray(error?.errors) ? error.errors : undefined,
  }
}

/**
 * 全局库 IPC：技能的增删改与全局启用状态。
 *
 * 工作区里的“启用”不在这里，走 `workspace:skillEnable/skillDisable`；
 * 这里只碰 `userData/library/`。
 */
const registered = new Set()

/**
 * Electron 对同一通道重复 `handle` 会直接抛错，且会中断后面所有注册。
 * 这里改成覆盖并留一行日志。
 */
function bind(ipcMain, channel, handler) {
  if (registered.has(channel)) {
    console.warn(`[ipc-library] ${channel} 重复注册，已覆盖旧处理器`)
    if (typeof ipcMain.removeHandler === 'function') ipcMain.removeHandler(channel)
  }
  registered.add(channel)
  ipcMain.handle(channel, handler)
}

function registerLibraryIpc({ ipcMain, library }) {
  bind(ipcMain, 'library:skills', async () => {
    try {
      return ok(await library.listSkills())
    } catch (error) {
      return fail(error)
    }
  })

  bind(ipcMain, 'library:skillSave', async (_event, payload) => {
    try {
      return ok(await library.saveSkill(payload || {}))
    } catch (error) {
      return fail(error)
    }
  })

  bind(ipcMain, 'library:skillDelete', async (_event, payload) => {
    try {
      return ok(await library.deleteSkill(payload?.id))
    } catch (error) {
      return fail(error)
    }
  })

  bind(ipcMain, 'library:skillSetGlobal', async (_event, payload) => {
    try {
      return ok(await library.setSkillGlobal(payload?.id, payload?.enabled))
    } catch (error) {
      return fail(error)
    }
  })
}

module.exports = { registerLibraryIpc }
