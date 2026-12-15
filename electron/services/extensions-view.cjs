'use strict'

/**
 * 拓展视图：全局库 × 工作区启用记录。
 *
 * 与 skills-view 同构。额外处理三件事：
 *   - `grants`：本工作区实际授予的权限，逐工作区存，默认空；
 *   - `needsConsent`：已启用但授予不全，界面要重新弹授权；
 *   - `unsupportedPermissions`：清单里写了本期不开放的权限（网络/起进程），
 *     这类拓展可以留在库里，但不能在本工作区启用。
 */
async function buildExtensionsView({ library, service }) {
  if (!library) {
    return { opened: false, extensions: [], enabled: [], missing: [], stale: [], revision: 0 }
  }

  const { extensions } = await library.list()
  const opened = Boolean(service?.current)
  const record = opened
    ? await service.readExtensionRecord()
    : {
      enabled: extensions
        .filter((item) => item.enabledGlobally)
        .map((item) => ({ id: item.id, version: item.version, grants: [...item.permissions] })),
      revision: 0,
    }
  const enabled = Array.isArray(record?.enabled) ? record.enabled : []
  const revision = Number.isInteger(record?.revision) ? record.revision : 0

  const byId = new Map(extensions.map((item) => [item.id, item]))
  const enabledIds = new Set(enabled.map((item) => item.id))
  const missing = enabled.filter((item) => !byId.has(item.id)).map((item) => item.id)
  const stale = enabled
    .filter((item) => byId.has(item.id) && byId.get(item.id).version !== item.version)
    .map((item) => ({ id: item.id, enabledVersion: item.version, currentVersion: byId.get(item.id).version }))

  const view = extensions.map((item) => {
    const recordEntry = enabled.find((entry) => entry.id === item.id)
    const grants = recordEntry?.grants || []
    const missingGrants = item.permissions.filter((permission) => !grants.includes(permission))
    return {
      ...item,
      enabled: enabledIds.has(item.id),
      grants,
      missingGrants: opened ? missingGrants : [],
      needsConsent: opened && enabledIds.has(item.id) && missingGrants.length > 0,
    }
  })

  for (const id of missing) {
    const entry = enabled.find((item) => item.id === id)
    view.push({
      id,
      name: id,
      description: '该拓展已从全局库删除，工作区记录仍保留',
      version: entry?.version || '0.0.0',
      enabled: true,
      available: false,
      missing: true,
      runtime: 'none',
      permissions: [],
      capabilities: [],
      tools: [],
      grants: entry?.grants || [],
      missingGrants: [],
      needsConsent: false,
      enabledGlobally: false,
      unsupportedPermissions: [],
    })
  }

  return {
    opened,
    extensions: view,
    enabled: enabled.map((item) => item.id),
    missing,
    stale,
    revision,
  }
}

module.exports = { buildExtensionsView }
