'use strict'

const { dialog } = require('electron')
const { WorkspaceService } = require('./workspace.cjs')
const { buildSkillsView } = require('./skills-view.cjs')

function ok(data) {
  return { ok: true, data }
}

function fail(error) {
  return {
    ok: false,
    reason: error?.reason || 'INTERNAL',
    message: error?.message || '工作区操作失败',
  }
}

/** 弹文件夹选择框，选中后交给 service.open；取消返回 {canceled:true}。
 *  手动打开只读取，不初始化——只有 DSH 的工作区才初始化。 */
async function pickAndOpen(service, window) {
  const options = {
    title: '打开或新建工作区',
    buttonLabel: '选择文件夹',
    properties: ['openDirectory'],
  }
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || !result.filePaths[0]) return { canceled: true }
  return service.open(result.filePaths[0], { init: false })
}

/**
 * 工作区与文件 IPC。
 *
 * 打开 = 打开已有工作区，或用一个空文件夹初始化新工作区；初始化会创建
 * 可见的 笔记/、作业/ 与隐藏的 .ainote/，并写入第一条工作区记录。
 * 读取返回内容版本；保存必须带打开时的版本，磁盘变了就返回 CONFLICT。
 */
function registerWorkspaceIpc({ ipcMain, getWindow, getLibrary, onOpened }) {
  const service = new WorkspaceService()
  const skillsView = () => buildSkillsView({ library: getLibrary?.(), service })

  const opened = (data) => {
    if (data && !data.canceled) onOpened?.(data)
    return data
  }

  ipcMain.handle('workspace:skills', async () => {
    try {
      return ok(await skillsView())
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('workspace:skillEnable', async (_event, payload) => {
    try {
      const id = payload?.id
      const library = getLibrary?.()
      let version = payload?.version
      if (!version && library) {
        const { skills } = await library.listSkills()
        version = skills.find((skill) => skill.id === id)?.version
      }
      await service.skillEnable(id, version)
      return ok(await skillsView())
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('workspace:skillDisable', async (_event, payload) => {
    try {
      await service.skillDisable(payload?.id)
      return ok(await skillsView())
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('workspace:open', async () => {
    try {
      const preset = process.env.AINOTE_TEST_OPEN_PATH
      return ok(opened(preset ? await service.open(preset) : await pickAndOpen(service, getWindow?.() || null)))
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('workspace:openPath', async (_event, payload) => {
    try {
      return ok(opened(await service.open(payload?.path, { init: false })))
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('workspace:info', async () => {
    try {
      const info = service.current
      if (!info) return ok({ opened: false })
      return ok({
        opened: true,
        path: info.path,
        name: info.name,
        writable: info.writable,
        created: info.created,
        workspaceId: info.workspaceId,
        schemaVersion: info.schemaVersion,
        dataVersion: info.dataVersion,
      })
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('workspace:readFile', async (_event, payload) => {
    try {
      return ok(await service.readFile(payload?.path))
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('workspace:saveFile', async (_event, payload) => {
    try {
      return ok(await service.saveFile(payload?.path, payload?.text, payload?.baseVersion))
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('workspace:createFile', async (_event, payload) => {
    try {
      return ok(await service.createFile(payload?.path, payload?.text ?? ''))
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('workspace:listMaterials', async () => {
    try {
      return ok(service.listMaterials())
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('workspace:pickMaterials', async () => {
    try {
      const preset = process.env.AINOTE_TEST_MATERIALS
      if (preset) return ok({ canceled: false, filePaths: JSON.parse(preset) })
      const window = getWindow?.() || null
      const options = {
        title: '添加材料（只读）',
        buttonLabel: '添加',
        properties: ['openFile', 'multiSelections'],
      }
      const result = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options)
      if (result.canceled || result.filePaths.length === 0) return ok({ canceled: true, filePaths: [] })
      return ok({ canceled: false, filePaths: result.filePaths })
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('workspace:addMaterials', async (_event, payload) => {
    try {
      return ok(await service.addMaterials(payload?.paths))
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('workspace:removeMaterial', async (_event, payload) => {
    try {
      return ok(await service.removeMaterial(payload?.id))
    } catch (error) {
      return fail(error)
    }
  })

  ipcMain.handle('workspace:close', async () => {
    try {
      await service.close()
      return ok({ closed: true })
    } catch (error) {
      return fail(error)
    }
  })

  return service
}

module.exports = { registerWorkspaceIpc }
