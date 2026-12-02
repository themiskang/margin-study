# src/styles/

> L2 | Parent: ../../AGENTS.md

`esbuild.config.mjs` 按固定顺序拼接样式分片，输出根目录的 `styles.css`。生产构建压缩样式。验收夹具也直接读取各自需要的分片。

- `styles-base.css` 提供基础布局和控件。独立 PDF 目录占用独立行，所有独立阅读器工具栏文字按钮按内容定宽并允许批注组折行。独立 `.ms-tb-btn` 同步切换文字与背景色，关闭态悬停保留正文色对比度。正文高亮按纸面混合底色，兼容旧内联背景。PDF 高亮通过 `--ms-hl-color` 与纸面浓度变量混色。
- `styles-reader.css` 提供阅读器和批注样式。桌面页面隔离布局和样式，保留页面边缘交互。
- `styles-mindmap.css` 提供画布、节点、浮动栏和拖拽落点样式。隔离画布布局和样式。编辑按钮采用紧凑间距。
- `styles-review.css` 提供复习界面样式。
- `styles-import.css` 提供导入界面样式。
- `styles-organize.css` 提供组织视图样式。
- `styles-workspace.css` 提供学习集工作区样式。按设置隐藏宿主栏。专注态预留标题区。手机竖屏使用上下分屏与抽屉。分屏主体读取底栏净空。顶栏渐隐读取滚动状态。窄容器收敛场景顶栏上下文入口宽度。窗口宽度不超过 700 px 时，在不超过 325 px 的工作区启用主页导航两行紧凑规则。传统复习侧栏使用局部配色。窗格隔离布局与样式。视口浮层打开时暂时解除阅读窗格的布局隔离。底栏胶囊与溢出菜单共用配色规则。深色纸面降低 PDF 高亮浓度。
- `styles-ai.css` 提供 AI 面板样式。
- `styles-research.css` 提供研究视图样式。

[PROTOCOL]: Update this header on change, then check AGENTS.md
