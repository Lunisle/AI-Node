# AI-Node（模块化 AI 笔记助手）

AI-Node 是一个面向课程学习的**本地优先**桌面应用：用自有的三栏界面管理课程工作区里的文件与笔记，把 **DeepSeek Harness（DSH）** 作为内嵌的 AI 区托管在右侧，并通过提示词与作业模块把 AI 能力组织成可复用的学习流程。

- **界面**：Electron 外壳，原生 DOM + Vite；左侧 60px 导航条（资源管理器 / AI 聊天 / 提示词 / 作业），中间是编辑区或提示词区，右侧是 AI 区（可最大化）。
- **AI 区**：以独立进程启动 `dsh web`，用 `<webview>` 托管 DSH 网页。登录、模型、权限、会话、上下文与缓存都由 DSH 自己管理；壳只负责启停进程、跟随工作区、转发提示词。
- **编辑区**：CodeMirror 6，支持 Markdown / 纯文本 / 常见代码文件；Markdown 可切换预览、标题目录、自动换行、浅/深配色与字号，编辑区始终铺满可用宽度并自带横/纵向滚动条。
- **工作区**：壳跟随 DSH 当前工作区；初始化时建立 `ainote/note`、`ainote/homework`、`.ainote/manifest.json`，并自动向 AI 发送初始化提示词。
- **提示词**：模板化提示词（固定模块 + 可填写模块 + 可选的附件路径），点“注入”写入 DSH 输入框。
- **作业**：全局作业库（`hwItem_XX.json`），三列看板（待办 / 待确认 / 已完成），支持编辑、状态流转、删除、手动新增与 AI 按协议提取。

## 目录结构

| 路径 | 内容 |
| --- | --- |
| `electron/main.cjs` | 主进程：窗口、协议、IPC、配置目录、DSH 宿主 |
| `electron/preload.cjs` | 预加载桥（`window.ainote`） |
| `electron/services/` | 配置、工作区、提示词、作业、编辑器注册表、DSH 宿主与同步、技能等 |
| `electron/builtin/` | 内置提示词、初始化提示词模板、作业提取协议、技能 |
| `src/` | 渲染层：`app/` 外壳与面板、`components/` 组件、`dialogs/` 弹窗、`pages/` 页面、`styles/` 样式、`services/` API |
| `editors/codemirror/` | CodeMirror 6 编辑器插件（`editor.json` 声明设置项与文件类型） |
| `vendor/` | 随项目分发的 Node 运行时与 DSH 运行时（**不入版本库**，见下文） |
| `dist/` | `vite build` 产物（不入库） |

配置与数据都放在 Electron 的用户数据目录，不写死在仓库路径里：

- Windows：`%APPDATA%\ainote-rebuild\`
- `config\`：`settings.json`、`prompts\`、`assignments\`、`init-prompt.txt`、`supported-files.json`、`skills\`、`editors.json`
- `dsh-home\`：DSH 的独立数据目录（工作区表、会话、技能仓库 `skills\`）
- `library\`：内置库缓存

## 一、克隆仓库

仓库地址以实际托管地址为准，示例：

```powershell
mkdir D:\GitCode -Force
cd D:\GitCode
git clone <仓库地址> AI-Node
cd AI-Node
```

把 `<仓库地址>` 换成团队提供的 Git 地址。克隆后不会带 `node_modules/`、`dist/`、`temp/` 与 `vendor/`（见 `.gitignore`）。

## 二、构建与启动

环境要求：Windows 10/11 x64，Node.js 24（或 20+）与 npm；`electron` 会随 `npm install` 安装。若使用仓库自带的内置 Node 运行时，也可以不依赖系统 Node 直接启动（见下表）。

### 1. 补齐 `vendor/`（AI 区必需）

`vendor/` 约 1.3 GB，未纳入版本库，里面是：

| 子目录 | 作用 | 是否必需 |
| --- | --- | --- |
| `vendor/node/node.exe` | 运行 DSH 的 Node 24 运行时 | 可选；缺失时用 Electron 自带 Node（`ELECTRON_RUN_AS_NODE`）兜底 |
| `vendor/dsh/node_modules/@deepseek-ai/dsh/` | DeepSeek Harness 0.2.3-alpha.2 运行时 | **必需**，缺失时 AI 区无法启动 |

获取方式（任选其一）：

1. 从团队发布的完整目录包 / 上一台机器上的 `AI-Node\vendor`（或旧项目 `app\vendor`）整体复制到本目录的 `vendor\`；
2. 只重建 DSH 运行时（可访问对应 npm 源时）：

   ```powershell
   New-Item -ItemType Directory -Force vendor\dsh | Out-Null
   npm install --prefix vendor/dsh @deepseek-ai/dsh@0.2.3-alpha.2
   ```

   确认存在 `vendor\dsh\node_modules\@deepseek-ai\dsh\lib\bin.js`。`vendor\node` 没有也可以。

可选的环境变量：`AINOTE_DSH`（指定 DSH 的 `bin.js`）、`AINOTE_NODE`（指定 Node 可执行文件）。

### 2. 安装依赖并构建

```powershell
npm install     # 安装 Electron / Vite / CodeMirror 等
npm run build   # 生成 dist/
```

### 3. 启动

```powershell
npm start       # 等价于 electron .
```

开发模式（可选）：

```powershell
npm run dev       # 只起 Vite 渲染层
```

首次启动时会在 `%APPDATA%\ainote-rebuild` 下生成配置目录结构；AI 区启动成功后右上角显示“AI 助手 已连接”，首次使用需在 DSH 页面内登录账号或配置 API Key（DSH 自己的模态框/设置）。若要在另一台机器上使用同一份配置，可整体拷贝该目录。

打包（可选，需要 `vendor/` 齐全）：

```powershell
npm run pack:shell # 只打壳安装包（不含 AI 运行时）-> release2/
npm run pack:ai    # AI 组件包 Ainote-AI-Pack-0.2.0.7z（7z 级别 3）-> release2/
npm run pack:win   # 双包一起打：先 pack:shell 再 pack:ai
```

### 4. 安装与卸载（双包：壳安装包 + AI 组件包）

`npm run pack:win` 在 `release2\` 生成两个产物（`release2/` 不入库）：

- `模块化AI笔记助手 Setup 0.2.0.exe`：只含壳（Electron + 界面代码，约 120–150 MB），装完即可打开界面；
- `Ainote-AI-Pack-0.2.0.7z`：AI 组件包（DSH 运行时与 Node，级别 3 压缩，约 320–350 MB）。

安装步骤：

1. 双击 `模块化AI笔记助手 Setup 0.2.0.exe`。
2. 在安装向导中选择安装目录（默认在用户目录 `%LOCALAPPDATA%\Programs\模块化AI笔记助手`，可点“浏览”改成任意路径，例如 `D:\Apps\AI-Node`）；勾选是否创建桌面快捷方式后继续。
3. 把 `Ainote-AI-Pack-0.2.0.7z` 放到安装包同目录（或任意位置），打开壳后右侧 AI 区会提示“尚未安装 AI 组件”：
   - 若组件包与程序/下载目录同在，界面会检测到并显示“安装 AI 组件”，点一下即可；
   - 否则点“安装 AI 组件”手动选择 `.7z` 文件。
   壳会把组件包解压到 `%APPDATA%\ainote-rebuild\ai-runtime\vendor\{dsh,node}`（约 1–4 分钟），完成后自动重启 AI 服务。AI 区启动成功后右上角显示“AI 助手 已连接”，首次使用需在 DSH 页面内登录账号或配置 API Key。
   - **AI 组件包位置**：自动检测会看壳的安装目录、系统“下载”目录和当前目录；也支持点“选择其他组件包”后从任意文件夹选中 `Ainote-AI-Pack-*.7z` 解压（路径传参与解压链路已修复，不再限制组件包必须在安装目录）。
4. 首次运行会在 `%APPDATA%\ainote-rebuild` 自动生成配置目录（`config\`、`dsh-home\` 等），其中 `config\editors\` 是随包释放的内置编辑器（默认 `codemirror`），可在 设置 → 编辑区 中启停/移除，或自行添加带 `editor.json`、`index.js` 的编辑器目录；**配置文件与 AI 运行时都不包含在壳安装包里**：换机器或重装时如需保留个人提示词、人设、工作区、编辑器与登录态，手动拷贝该目录即可。
5. 静默安装（适合脚本部署，`/D=` 必须是最后一个参数，路径不要加引号）：

   ```powershell
   "模块化AI笔记助手 Setup 0.2.0.exe" /S /D=D:\Apps\AI-Node
   ```

6. 卸载：开始菜单/系统“应用和功能”中卸载，或运行安装目录下的 `Uninstall 模块化AI笔记助手.exe`；卸载不会删除 `%APPDATA%\ainote-rebuild` 里的用户配置与 AI 运行时。

说明：AI 组件包含约 10.6 万个文件，首次解压可能需要几分钟，属正常现象。安装包未做代码签名，Windows 可能提示“未知发布者”。

## 三、功能验证

下面按模块给出可复现的检查步骤。任何改动或迁移机器后，建议按顺序走一遍。

### 1. 界面切换逻辑：“0000”法

四个导航入口按顺序记作四位：**① 资源管理器（文件树） ② AI 聊天 ③ 提示词 ④ 作业**；“1”表示该入口点亮且对应区域展开/打开，“0”表示关闭或未激活。启动后默认是 `0000`。

| 操作 | 状态 | 界面现象 |
| --- | --- | --- |
| 启动应用 | `0000` | 只有导航条；中间显示“从左侧打开一个文件夹/工作区已就绪” |
| 点 ① 资源管理器 | `1000` | 文件树出现在左侧；中间编辑区铺满；AI/提示词/作业未打开 |
| 点 ② AI 聊天 | `1100` | 文件树 + 编辑区 + 右侧 AI 区三栏 |
| 点 ③ 提示词 | `1110` | 提示词区**替换**中间编辑区（编辑区隐藏），文件树与 AI 保留 |
| 再点 ③ | `1100` | 回到编辑区 |
| 点 ④ 作业 | `0001` | 整页作业管理（页内顶部 55px 标题栏、右上角“+ 新增作业”）；首页的布局状态保留，导航条只亮作业 |
| 再点 ④ | 回到首页 | 恢复进入作业前的布局 |
| 首页点 ① 或 ② | 对应位取反 | 文件树 / AI 区收起或展开；③ 在编辑区与提示词区间切换 |

补充规则：

- **最小窗口**：窗口变窄、空间不足时，先自动收起 AI 区，再收起文件树；编辑区永远保留（最小 265px）。空间恢复后可再次点亮入口或拉宽分隔条。
- **最大化 AI 区**：点 AI 区标题栏右上角的四格按钮，AI 区占满整个窗口（文件树与中列隐藏），该按钮保持高亮；此时点 ①/②/③ 只会提示“请先关闭最大化”且不退出最大化，点 ④ 可正常进入作业页并在返回时保持最大化；再次点最大化按钮退出。
- **退出/关闭**：再次点击已点亮的 ①② 会收起对应区域；点击 ③ 在编辑区/提示词间来回切换。
- 顶部 AI 区还有刷新按钮（重载 DSH 网页）；窗口标题、日志在终端可见。

### 2. 三区宽度可移动性

- 文件树与编辑区之间、编辑区与 AI 区之间各有一条 6px 宽的竖向分隔条，鼠标按住左右拖动即可调整宽度。
- 最小宽度：文件树 180px、编辑区 265px、AI 区 280px（无固定上限，上限为给编辑区留下 265px 后的剩余空间）。
- 把文件树拖到 180px 以下 ≈ 收起文件树；把 AI 区拖到 280px 以下 ≈ 收起 AI。拖宽过程中实时生效。
- 调整后的宽度会写入 `localStorage`（`ainote.home.layout.v1`），再次启动时恢复；中列处于编辑区还是提示词区也会记住。
- 关闭文件树或 AI 区时，编辑区自动占满剩余空间；最大化 AI 区时宽度由最大化接管。

### 3. 壳与 AI 的工作区同步

1. 启动后观察终端日志：应出现 `[dsh-sync] selected session -> ...` 与 `[main] follow dsh workspace -> ...`（与右侧 AI 区正在使用的工作区一致）。
2. 在右侧 DSH 界面切换工作区（或新建/添加工作区）：几秒内左侧文件树应自动切换到同一目录，文件树顶部显示工作区名与“已初始化”徽标，中间欢迎页也显示该工作区名。
3. 工作区初始化：如果目标目录没有 `ainote/` 与 `.ainote/manifest.json`，壳会自动创建 `ainote/note/`、`ainote/homework/`、`.ainote/manifest.json`，并自动向 DSH 输入框发送初始化提示词（固定规则 + 人设 + 作业提取协议 + 支持的文件类型），AI 应简短回复确认；失败会弹“初始化提示词未能发送到 AI”提示。
   - 注意：只有 **DSH 当前工作区** 才会被壳初始化；在壳里用“打开文件夹”打开的普通目录不会自动生成 `ainote/`。
   - 固定规则文本位于 `%APPDATA%\ainote-rebuild\config\init-prompt.txt`，可直接改文件；人设在“设置 - 通用”里修改并点“应用”。
4. 设置 - 工作区：
   - 上部“当前工作区”显示名称、绝对路径，可“复制路径”或点“选择工作区文件夹”打开新工作区；
   - 下部“工作区目录”列出已初始化/记录过的工作区，每行有“复制路径 / 打开 / 移除”；
   - “移除”会确认后删除磁盘上的整个工作区目录、`settings.json` 里的记录、DSH 工作区表及对应会话，并重启 DSH 宿主，使右侧 AI 区的工作区列表同步消失（AI 区会在短暂重启后恢复连接）。测试时请用临时目录验证，避免误删重要文件。

### 4. 提示词的使用方法

- 点导航条 ③ 打开提示词区。初始内置 5 个模板：出练习题、生成笔记、生成大纲、提炼要点、笔记生成-HTStyle（`electron/builtin/prompts` 提供种子，首次启动复制到 `%APPDATA%\ainote-rebuild\config\prompts\`）。
- 每张卡片有三个按钮：
  - **填写**：打开填写弹窗。浅灰行是固定模块（只读），蓝色行是可填写模块（输入框，占位文字提示内容；留空则按规则不替换或保留原样）。带回形针的字段可多选工作区文件或目录，选中的文件以蓝色芯片显示（带 × 移除），完整路径随该字段进入提示词。填好点“注入”。
  - **编辑**：打开编辑器，每行一张卡片：固定行灰底、填写行蓝底；可修改文字、上下移动、删除，左下角可“新增固定行 / 新增填写行”；“保存”写回 JSON，“删除”删除该提示词。
  - **注入**：把拼好的提示词写入右侧 DSH 聊天输入框并聚焦（**不自动发送**，由你在 DSH 中确认后发送）。注入前请先确保 AI 区已展开（点亮“AI 聊天”入口）；AI 区未展开或尚未就绪时会提示“AI 还没就绪，已复制到剪贴板”，并把文本复制到剪贴板。
- 右上角“+ 新建”创建新提示词：标题 + 固定模块 + 填写模块（以换行分隔的文本行）。
- 提示词 JSON 位于 `%APPDATA%\ainote-rebuild\config\prompts\prompt_XX.json`，包含 `title` 与 `modules`（`{ type: "fixed" | "fill", text }`）。内置版本升级不会覆盖用户修改过的文件。

### 5. 作业的使用方法

- 点导航条 ④ 进入整页“作业管理”（顶部标题栏 55px，右上角“+ 新增作业”）。
- 作业数据来自 `%APPDATA%\ainote-rebuild\config\assignments\`：
  - **AI 提取**：初始化提示词会附带作业提取协议与协议文件路径（`config\assignments\protocol.md`）。AI 把批次 JSON 数组写入 `config\assignments\inbox\*.json`，壳自动转换成 `hwItem_01.json` 等并进入“待确认”。
  - **手动新增**：点“+ 新增作业”，弹窗填写作业名称（必填）、作业科目、截至日期、来源文件地址、作业内容，确认后保存为新的 `hwItem_XX.json`，进入“待确认”。
- 看板三列：**待办 / 待确认 / 已完成**。每张卡片显示名称、科目标签、截至日期与内容摘要（内容框可滚动）。
- 点卡片右侧弹出“作业详情”（基本信息、作业内容）；点空白处或右上角 × 关闭。
- 详情底部按钮随状态变化：
  - 待确认：删除 / 编辑 / 确认作业 —— 编辑打开弹窗（同新增表单，确认/取消），确认后进入待办；
  - 待办：删除 / 待确认（退回）/ 完成 —— 完成后进入已完成；
  - 已完成：删除 / 待确认（退回待确认）。
- 作业库是全局的，不按科目/文档拆分；状态流转直接改写对应 `hwItem_XX.json`；“删除”会删除对应 JSON 文件。
- 工作区里的 `ainote/homework/` 用于 AI 把“该作业的答案/完成指导书”等成品写入该目录（由提示词和 AI 决定），不是作业信息库。

### 6. 其他功能

- **资源管理器 / 文件树**：顶部“打开文件夹”/刷新按钮；展开文件夹、点击文件打开；已初始化工作区带“已初始化”徽标。打开文件会自动从提示词区切回编辑区并选中该文件。
- **编辑区**：CodeMirror 6 编辑器，支持 `.md/.markdown/.txt/.json/.js/.mjs/.cjs/.ts/.tsx/.jsx/.css/.html/.yml/.yaml`。顶部两行：第一行左侧文件名 × （关闭）与右侧工具条，第二行通栏相对路径；工具条依次是 保存（Ctrl+S）、重新载入磁盘内容、预览/源码切换、标题目录（仅 Markdown 预览时可用）、撤销、重做、自动换行。底部状态栏显示 `Markdown · 已保存/未保存`（或预览）与行列号。预览支持 Markdown 表格、代码块、引用等；打开即预览、字号、浅/深配色、自动换行等默认值在“设置 - 编辑区”里配置。
- **设置**（导航条左下角齿轮）：
  - 通用：初始化提示词（不可修改部分来自 `config\init-prompt.txt` 只读显示 + 可修改人设编辑框），点“应用”保存本页（目前即人设）；顶部“打开配置目录”一键打开配置文件夹；
  - 工作区：当前工作区与工作区目录（见上）；
  - 技能：列出 DSH 技能仓库（`%APPDATA%\ainote-rebuild\dsh-home\skills\`，例如 humanizer-zh）的名称与描述；
  - 编辑区：编辑器列表（CodeMirror 6），可停用/启用、移除（删除硬盘目录）、进入“设置”调整字号/配色/自动换行/打开即预览并应用。
- **AI 区**：顶部标题“AI 助手 DeepSeek Harness”+ 状态点（已连接/启动中）、刷新（重载 DSH 页面）、最大化。DSH 页面内部负责账号登录、模型选择、权限模式、会话与历史等；AI 区关闭或启动失败时可点界面中的“重试”。
- **首次运行**：如果 AI 区弹“开始使用”模态框，说明 DSH 尚未登录；登录 DeepSeek 账号或添加 API Key 即可，之后所有会话与缓存由 DSH 管理。

### 7. 常见问题

- **AI 区一直显示“启动中/未启动”**：检查 `vendor\dsh\node_modules\@deepseek-ai\dsh\lib\bin.js` 是否存在；终端搜索 `[main]` 开头的错误；可用 `AINOTE_DSH` 指定入口。
- **换了机器/换了路径**：源码不包含绝对路径；只要 `vendor\` 补齐、`%APPDATA%\ainote-rebuild` 配置按需复制即可运行。工作区记录中保存的是绝对路径，旧机器上的工作区条目在删除/移动目录后可用“设置 - 工作区”的“移除”清理。
- **想恢复默认配置**：关闭应用后重命名/删除 `%APPDATA%\ainote-rebuild` 下的 `config` 与 `dsh-home`（会清空提示词、作业、工作区记录与 DSH 登录状态）。
