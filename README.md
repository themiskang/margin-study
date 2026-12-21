# MarginStudy

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE) [![Latest release](https://img.shields.io/github/v/release/themiskang/margin-study?color=blue)](https://github.com/themiskang/margin-study/releases)


<p align="center">
  <img src="docs/assets/preview-workspace.png" alt="MarginStudy 工作区预览" width="100%">
</p>

**三句话认识它**

1. 在 Obsidian 里做完整闭环：**阅读 → 摘录 → 卡片 → 脑图 → 复习**，不用在几个工具之间倒数据。
2. PDF 和网页都能批注，**手写可分层、可跨页**；摘录与卡片双向联动，文档改名或换文件夹后关联不断。
3. 数据全部在你自己的库里（Markdown/JSON），可导出、可跨库迁移，**不上传任何服务器**。

<p align="center">
  <img src="docs/assets/demo.gif" alt="MarginStudy 操作演示：工作区 → 阅读器选字摘录 → 摘录生成卡片入脑图" width="100%">
</p>

<p align="center">
  <img src="docs/assets/preview-handwriting.png" alt="手写分层与卡片" width="70%">
</p>

## 安装

支持通过 BRAT 安装和自动更新。将 `themiskang/margin-study` 加入 BRAT，启用 MarginStudy 即可离线打开 PDF。

手动安装只需三个文件：

1. 打开 [Releases](https://github.com/themiskang/margin-study/releases)，从最新版的 **Assets** 下载 `main.js`、`manifest.json` 和 `styles.css`。切勿下载 **Source code (zip)** 用于安装。
2. 在你的 Obsidian 库中建立目录 `.obsidian/plugins/margin-study/`，把三个文件放进去。
3. 重启 Obsidian → 设置 → 第三方插件 → 关闭安全模式 → 启用 **MarginStudy**。

要求 Obsidian 1.4.0 及以上。已知问题见 [已知问题](docs/known-issues.md)。

PDF Worker 随 `main.js` 更新。旧版遗留的 `pdf.worker.js` 可删除，也可保留。插件不会读取它。

> **第一次用？** 先看 [完整使用手册](docs/使用教程.md)：19 章、覆盖阅读/摘录/手写/卡片/脑图/复习/设置逐项说明，所有按钮名与默认值都对着源码核过。

## 文档

- [完整使用手册（19 章）](docs/使用教程.md)
- [当前状态](docs/STATUS.md) · [路线图](docs/ROADMAP.md) · [MN5 差距](docs/MN5-PARITY-GAP.md)
- [架构决策](docs/architecture/decisions-mn502.md) · [实现差异](docs/architecture/implementation-deltas.md) · [技术评审](docs/architecture/optimization-review.md)
- [5.0.2 规格](docs/specs/mn5-5.0.2-delta.md) · [完整验收定义](docs/specs/full-mn5-replication.md) · [菜单矩阵](docs/specs/page-menu-state-matrix.md)
- [阶段验收与历史归档](docs/archive/README.md)

## 当前能力

- 页内自由文字编辑与底部字体/字号、B/I/U、前景/背景色栏；局部富文字、独立草稿和安全片段持久化；实际 PDF/Word 保存与重载已复核。
- 学习工作区在 Obsidian 标签页中打开，默认保留标签栏、左侧功能区和双侧栏的开合状态。设置中的「隐藏宿主标签栏」可在工作区激活时隐藏标签栏和左侧功能区，切走后恢复。
- 文档内目录、缩略图、书签、手写标注、卡片五标签导航，当前文档来源过滤与原文定位；导航和文档阅读状态保存恢复。
- 普通PDF的顶部 Document - More 八个核心入口：书签、Edit PDF Pages、Crop、跳页、文档笔记本、卡片看板、阅读设置、显示文档标签；完整原版菜单仍有缺项。原完整工具移至“学习集更多设置→工作区设置…→阅读与批注的全部工具”。
- PDF 裁边提供八个红色手柄，可内裁或扩页。完成后保存页面边界，正文、批注、手写和缩略图同步对齐。按 `Esc` 可取消。
- 「编辑PDF页面」支持插入空白页、从 PDF 文件选页或从图片插页，以及旋转、移动和删除。当前会话可撤销和重做，重开文档会恢复已保存的页面顺序和编辑结果。「导出编辑后的 PDF」生成新文件，原 PDF 保留。
- 「留白」可在 PDF 页间或页边添加可书写区域，支持文字、手写和图片。可切换常规展开、页边和折叠显示。工作区从底栏添加；独立 PDF 从顶部「留白 / 页边设置」添加。
- 阅读设置五主题、PDF 横竖方式及 UI Theme 子集；暗色中性字显示与存储颜色分开，Word/HTML 先预留导航栏再恢复阅读位置；全套设置、图片原色校正和原生手势/动画仍待完成。
- 新建笔迹撤销真正移除无引用、无后续修改的记录；重做恢复完整身份与内容，既有来源容器和独立备注受到保护。原生 Undo/Redo/重载已复核；历史空记录保留。
- PDF、Word、静态 EPUB / HTML / Markdown 阅读与批注；PDF 旋转/裁剪/缩放的统一坐标、跨页选区、原文跳转历史。
- 在 Obsidian 的 Markdown 编辑器中选中文字，右键选择「摘录选中内容到脑图」。笔记右上角可打开学习工作区或切换「摘录自动进脑图」。
- 在独立 PDF、Word、EPUB、HTML 或 Markdown 阅读器中，使用工具栏的「学习工作区」「脑图」「复习」和「摘录自动进脑图」，支持在设置或工具栏一键切换「精简归类」菜单（将数十个按钮收拢为单行「视图」「标注与手写」「工具」下拉菜单，工作区传统模式支持单行顶栏）；设置页按「界面与页面菜单」「阅读与文档」「摘录、标注与卡片」「思维导图与手写」「数据、备份与本地连接」五大分类组织。
- 点击 PDF/Word/HTML/EPUB 页面上的已有高亮或区域摘录，浮窗可直接点击「在脑图中查看」「打开复习卡」「查看卡片」（精简模式下次要动作收进「更多」分类子菜单，并支持自定义浮窗常用按钮与顺序），侧边直接浮出轻量批注框；双击高亮或框选直接调范围、`Shift+双击` 直接微调遮盖/挖空边界，独立 PDF 摘录也可一键在工作区脑图定位或直接打开单卡复习。
- 支持框选/高亮/下划线快捷键（默认 `Alt+R`/`Alt+H`/`Alt+U`）、`Delete`/`Backspace` 删除选中标注、全格式文档（PDF/Word/Markdown/HTML/EPUB）滚轮缩放；关闭脑图只留「文档+卡片」时不再强行弹出脑图，脑图开启时点击标注自动居中并适度放大节点，脑图当前摘录父节点显示旗帜标识，常规视图直接清晰展示挖空原文与浅色图片遮盖。
- 复习窗口、卡组、练习与复习历史弹窗均支持拖拽移动、边角缩放与位置记忆；卡片看板、侧栏卡片列表、工作区复习侧栏与文档导航「卡片」页签支持新建卡片、直接复习、多选并一键离线导出 **PDF**（含答案/练习卷双模式）与 **Word（`.docx`）**；支持已有高亮内二次划词一键原位挖空、Markdown GIF 动图脑图/摘录保真、高对比度无灰雾摘录浮窗、精确字符框选、文档批注实时同步到脑图/看板、嵌套挖空遮盖、十字准星光标、防误删与可选「左键仅批注 / 右键功能菜单」。Store、脑图大画布增量渲染、PDF 并发队列与看板分片全面性能优化（公开自动检查基线 **187 项**）；独立阅读器同步兼容 `open-in-new-tab`（不重复开标签）、`Cmd/Ctrl+Shift+P` 自动礼让宿主/Hover Editor 模态窗。
- 主页「资料库」按 Obsidian 库真实文件夹层级折叠组织「本地文档」与「网页来源」，支持单目录/一键全部折展、多关键词实时筛选，以及「按文件夹 / 平铺」视图切换。
- 主页学习集、工作区左侧脑图列表、脑图「管理脑图」弹窗与复习卡组管理均支持显性删除（保留卡片本体并支持撤销）；工作区设置中的摘录后二次弹菜单默认关闭、单次摘录提示合并精简，并已将「矩形框选时自动横向吸附整行」等英文项汉化。
- 脑图 10 种分支样式提供带 SVG 拓扑预览图的图形化样式面板，支持从浮动栏「分支布局 → 更多分支样式…」、节点右键「分支样式…」、画布空白右键或顶部「脑图」胶囊「分支样式与外观…」打开，实时调节连线形态（自动/圆润曲线/圆角折线/直线）、分支配色（样式柔和色/统一中性色/跟随卡片色）与分支间距（紧凑/舒适/宽松），同父正交折线共享笔直主干总线；默认开启「自动整理脑图分支」，摘录、建节点、改挂、调序与折叠后自动对齐并支持单步撤销，顶部「脑图」胶囊支持「一键排列整理」与面板一键「套用 MarginNote 规整风格」；支持设置「脑图鼠标操作模式」（触控板优先默认 / 桌面鼠标模式：左键框选、中键/右键拖画布、滚轮直接缩放）及通用 `Space + 左键` 临时平移；任意节点（含游离节点、无卡片节点及多选节点）支持右键「指定 / 更改父节点…」「设为摘录父节点」「从此节点继续摘录（后续跟随）」，并支持划词/标注浮窗「摘录到…」直选与「跟随上次摘录」正序连续跟随。
- PDF 区域摘录框支持 8 手柄「调整选区」与「重新框选」（同步重映射已有图片遮盖），套索在区域框内再框选默认直接追加图片遮盖；PDF/Word/HTML/EPUB 文字高亮支持「重选范围」（保护已编辑/含挖空卡片），且在已有文字高亮内穿透再划高亮或下划线默认直接切换 `{{...}}` 文本挖空（按住 `Shift` 可新建独立标注）。
- 工作区在 Obsidian 左侧功能区、Markdown 笔记页头、工作区标签与右键菜单统一使用 MarginNote 风格分叉卡片脑图专属图标。
- 卡片编辑器底部格式栏直接提供「`{{…}}` 挖空」（`Cmd/Ctrl+Shift+C`）与「`c+` 独立编号挖空」（`Cmd/Ctrl+Shift+Alt+C`），支持未保存草稿与新建闪卡直接挖空；阅读器选区与标注浮窗支持一键「填空卡」。
- 自定义 AI 支持对可重试的 HTTP 429 自动退避重试，并安全透传脱敏后的上游错误码与失败阶段（支持直接定位如智谱 `1113` 套餐端点不匹配等问题）。
- 多文档学习集、最近合格脑图恢复、独立画布、共享内容引用、独立克隆、断开引用与按内容分割。
- 合并组员记录与当前实体恢复、来源/图片/互链保留、解除后继续保留已经完成的复习与后来编辑。
- 整卡遮挡、跨页临时揭晓/收回、singlePeek、强调即挖空、选中文本挖空及纯视图显隐。
- 显式复习队列、按脑图隔离的四档 ts-fsrs 调度、普通文本挖空及 cN 扩展、矩形图片遮挡题、复习批注/手绘/快照和撤销。
- 串行保存、外部修改检测与冲突处理、完整备份校验和恢复失败回滚。
- 保留原有检索、录音、手写、OCR、Canvas 互导、导出入口；保留入口不代表全部设备流程已完成验收。

原版复习流调用 FSRS 已有 L3 静态调用链支持；其算法版本和参数仍未知。本插件使用的 FSRS-6 与参数是独立选择。

## 构建和验收

```sh
npm ci
npm run build
npm run verify
```

验收使用合成数据、临时文档与隔离浏览器。公开验收需要 Node.js 26、Chrome 或 Chromium，以及 Python 3。`npm ci` 安装验收使用的 `agent-browser`。运行时打印结果目录。各套件及整体状态分别写入日志与 `results.json`。详细边界见 [阅读器验收](src/documents/ACCEPTANCE.md) 和 [L3 契约报告](docs/archive/acceptance/l3-contract-impl-acceptance.md)。

安装本地构建时，按[安装](#安装)中的三个文件清单复制产物，再启用 MarginStudy。使用额外的 macOS 原生功能时，随本地构建复制 `ocr.swift` 和 `native/` 运行时文件。

## 测试与验证

纯 `git clone` 即可完成构建并运行全部 162 项公开自动检查。执行以下命令：

    npm ci
    npm run build
    npm run verify:public

GitHub Actions 默认运行类型检查、含 Swift 原生模块的生产构建与 7 项核心确定性检查，162 项全量浏览器验收在本地发布前运行。轻量静态夹具位于 `tests/fixtures/`。`npm run verify:full` 以严格模式运行同一批套件。

### 历史压测与实机回放

历史压测和实机回放依赖私有样本库及历史取证。`evidence/` 永久私有，公开仓库有意排除这些资料。独立的 `npm run verify:replay` 运行已归档的回放。缺失私有夹具时，逐项输出套件及缺失路径，跳过项单独计数。回放结果与 162 项公开检查分开统计。

维护者可通过 `MARGINSTUDY_EVIDENCE_DIR` 指定私有夹具目录，默认使用 `./evidence`。导航回放还需要该目录下的 `MarginStudy验收库/` 归档副本。

严格回放在缺失私有夹具时退出 1：

    MARGINSTUDY_EVIDENCE_DIR=/path/to/private-evidence VERIFY_STRICT=1 npm run verify:replay

## 数据与后续

卡片、学习集、脑图、复习状态保存在插件主数据；批注使用 `<文档路径>.mstudy.json`；录音在 `_marginstudy-audio/`；完整备份在 `MarginStudyBackups/`；保存冲突恢复点在 `_marginstudy-recovery/`。新增字段兼容读取旧数据；合成验收库已验证多文档恢复、连续改名和草稿保存/重载，未代表正式资料或复杂文档已全面验收。

### 学习集导出

桌面版在脑图胶囊选择「导出学习集」。有文档、卡片、节点或手写内容时可用；空学习集不可导出。保存面板要求选择新文件，不覆盖已有文件。缺失关联文档或媒体时导出失败并提示路径。

导出文件是 `.marginstudy-set.zip`，不是 MarginNote 专有格式，也不是全库备份。`studyset.json` 保留当前学习集、相关卡片、节点、边、脑图、设置、文档批注与相关模板；隐藏卡片和合并组成员也保留。`documents/` 下按原库相对路径存放原始文档和附件，引用的 `_marginstudy-media/`、`_marginstudy-audio/` 和 `_marginstudy-imports/` 资源保留原相对路径。`MANIFEST.json` 记录除自身外各文件的字节数和 SHA-256。重组文档引用的源 PDF 和页编辑引用文件也会一并打包。包内没有其他学习集的完整数据，也不能直接作为插件导入格式或复习进度备份。

成功后「导出学习集」进入当前会话的撤销历史；撤销或重做只移动该历史记录，不删除导出文件，也不改变学习数据。取消或失败不生成历史记录。导出文件包含原始文档和卡片内容，分享前请检查隐私。

历史浏览器回归与原版实机对照分别记录在 [归档索引](docs/archive/README.md)。当前待验事项见 [MN5 差距表](docs/MN5-PARITY-GAP.md)。

## 许可

项目使用 [MIT 许可](LICENSE)。内置词典数据来自 ECDICT，适用 [ECDICT 第三方许可](assets/licenses/LICENSE-ECDICT.txt)。
