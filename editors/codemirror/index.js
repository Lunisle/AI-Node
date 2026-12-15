/**
 * Markdown 编辑器模块入口。
 *
 * 对外接口：createEditor(ctx) → 编辑区实例，契约与壳的 editorHost 一致：
 * element / open / close / reset / save / reload / confirmDiscard / refreshFromDisk /
 * setReadonly / isDirty / getDoc / getText / focus / measure / togglePreview /
 * isPreviewing / subscribe / destroy。
 * 壳通过 ctx.editorParams 传入本编辑器 manifest 里声明的设置项。
 */
import { createEditorPane } from './EditorPane.js'

export const meta = { id: 'codemirror', kind: 'editor' }

export function createEditor(ctx) {
  return createEditorPane({ ctx, onOpen: ctx?.onOpen, onClose: ctx?.onClose })
}
