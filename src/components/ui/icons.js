import {
  ArrowUp, Bot, Brain, ChevronDown, CircleCheck, CircleX, ClipboardList, Database, Eye, FileText, Folder,
  Info, Layers, LayoutGrid, ListTree, LoaderCircle, MessageCircleMore, Monitor, Moon, Paperclip, Plus, Puzzle, Redo2,
  RotateCw, Save, Search, Settings, ShieldCheck, SlidersHorizontal, Square, Sun, Undo2, UserRound, Wrench,
  WrapText, X, Ellipsis, createElement,
} from 'lucide'

/**
 * 语义图标名 → Lucide 图形。
 * 页面与组件只使用语义名；替换图形只改这里，不改页面。
 */
const icons = {
  arrowUp: ArrowUp,
  stop: Square,
  chevronDown: ChevronDown,
  brain: Brain,
  check: CircleCheck,
  fail: CircleX,
  loader: LoaderCircle,
  paperclip: Paperclip,
  wrench: Wrench,
  folder: Folder,
  assignments: ClipboardList,
  skills: Layers,
  extensions: Puzzle,
  account: UserRound,
  settings: Settings,
  model: Database,
  plugins: SlidersHorizontal,
  agents: Bot,
  modules: LayoutGrid,
  eye: Eye,
  search: Search,
  sun: Sun,
  moon: Moon,
  monitor: Monitor,
  fileText: FileText,
  info: Info,
  message: MessageCircleMore,
  plus: Plus,
  shield: ShieldCheck,
  close: X,
  refresh: RotateCw,
  save: Save,
  undo: Undo2,
  redo: Redo2,
  wrap: WrapText,
  toc: ListTree,
  more: Ellipsis,
}

export function icon(name, className = '') {
  const node = icons[name]
  if (!node) throw new Error(`Unknown icon: ${name}`)
  return createElement(node, {
    class: `icon ${className}`.trim(),
    'aria-hidden': 'true',
    'stroke-width': 1.8,
  }).outerHTML
}
