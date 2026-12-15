/**
 * 技能 / 拓展卡片：名称 + 当前工作区启用状态 + 简要用途 + 版本与概览。
 * 与作业卡片同密度：单行名称、单行用途、单行元信息；选中只用描边表达。
 */
export function assetCardHtml({ id, title, description, status, statusTone, meta, selected }) {
  return `<button class="item-card${selected ? ' is-selected' : ''}" type="button" data-asset-id="${id}" aria-pressed="${selected}" aria-label="${title}，${status}">
    <span class="item-top">
      <span class="item-title">${title}</span>
      <span class="status-pill ${statusTone}">${status}</span>
    </span>
    <span class="item-desc">${description}</span>
    <span class="item-meta" title="${meta}">${meta}</span>
  </button>`
}
