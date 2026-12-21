# src/export/

> L2 | Parent: ../../AGENTS.md

- `studySetExport.ts` 限定学习集、复习状态和历史范围，生成带清单的 ZIP。
- `studySetImport.ts` 校验学习集包和重映射引用。通过 Store 提交主数据。重映射连线端点并保留样式。桌面冲突时保留候选引用的文件。
- `studySetImportFiles.ts` 规划原件与侧车路径，在主数据提交前记录可回滚文件。
- `studySetNotes.ts` 将学习集卡片导出为库内 Markdown。
- `studySet-acceptance.mjs` 校验 ZIP 内容范围、完整性和脱敏。
- `studySetImport-acceptance.mjs` 校验导入后的重开、引用、PDF 页编辑、回滚和主数据迁移后的重复导入。
- `studySet-ui-acceptance.mjs` 执行学习集导出界面夹具。
- `studySet-ui-fixture.txt` 定义学习集导出菜单的交互断言。
- `exporter.ts` 提供文档、卡片和复习题的导出入口。
- `mindmapExport.ts` 用画布连线几何重建独立 SVG。将曲线和标签纳入视口。保留连线样式与笔迹，并复用 SVG 生成 PNG。选区和分支按关联卡片去重导出 PDF 或 Word。
- `cardFlow.ts` 生成卡片流导出的 HTML 和布局。
- `cardDocumentExport.ts` 离线生成多卡 OOXML Word、A4 PDF，并提供统一选项弹窗和安全写盘。
- `cardFlow-acceptance.mjs` 执行卡片流导出夹具。
- `cardFlow-fixture.txt` 定义卡片流的排版与内容断言。
- `apkg.ts` 生成包含卡片与媒体的 Anki 包。
- `apkg-acceptance.mjs` 校验 Anki 包的记录、媒体和可读性。
- `sqlite.ts` 为 Anki 包编码 SQLite 数据。

[PROTOCOL]: Update this header on change, then check AGENTS.md
