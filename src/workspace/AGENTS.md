# src/workspace/

> L2 | Parent: ../../AGENTS.md

- `studyWorkspace.ts` 组装学习集视图与菜单。工具栏订阅阅读器实际框选状态，切标签时传递框选请求。阅读区快捷键与命令共用工具栏切换入口。主页资料库按来源分组，独立维护筛选、目录折展与视图偏好。资料库按 Store 版本与活动文档刷新。应用分栏后挂载阅读器。合并阅读位置保存，离开编辑框时补刷工作区。手机竖屏使用抽屉并保存比例与顺序。维护专注态与底栏净空。启用跟随时捕获选中节点或最近摘录。顶栏同步显示落点，也向脑图提供当前文档。复习侧栏按当前筛选结果多选、复习和导出。
- `libraryTree.ts` 将 Vault 路径构建为排序目录树，递归统计文档，按完整路径匹配多个筛选词。
- `bottomToolbarOverflow.ts` 测量底栏溢出与阅读区净空，并连接工具溢出菜单。
- `documentNavigation.ts` 提供阅读器导航、原文定位和文档卡片菜单。卡片删除通过学习库历史撤销。当前笔记本的卡片支持新建、复习和导出。
- `hostSidebars.ts` 追踪活动学习集页签。激活时隐藏 Claudian 浮动输入框，侧栏开合由宿主保留。
- `scenes.ts` 提供内置场景模板和可用性校验。
- `mn5SceneTemplates.ts` 在外部模板格式和插件场景模板之间转换。
- `nativeIcons.ts` 将工作区图标名解析为原生语义图标。
- `workspaceIcon.ts` 向 Obsidian 注册脑图 SVG。工作区页签、Ribbon、Markdown 页头和右键菜单共用图标 ID。
- `acceptance.mjs` 运行学习集工作区的公开验收。
- `acceptance-fixture.txt` 驱动工作区验收的浏览器端组件和操作。
- `obsidian-fixture.txt` 为工作区验收模拟 Obsidian 组件、菜单和插件接口。
- `a26-acceptance.mjs` 验证 A26 的分栏与工具栏基准。
- `occlusion-default-acceptance.mjs` 验证默认布局中的控件遮挡。
- `scene-acceptance.mjs` 验证工作区场景模板和界面切换。
- `scene-tools-acceptance.mjs` 验证按场景提供的工具和状态。
- `anchors-502.json` 记录 MN5 5.0.2 几何冻结锚点与采样来源。

[PROTOCOL]: Update this header on change, then check AGENTS.md
