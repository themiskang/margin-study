# src/cards/

> L2 | Parent: ../../AGENTS.md

- `cardDeletion.ts` 将节点移除和卡片删除接入同一确认流程。Store 执行事务并保留原文标注。
- `cardImages.ts` 提取卡片主图、来源图与批注图片。供复习渲染与脑图尺寸估算共用。
- `cardView.ts` 分帧挂载卡片列表，合并搜索输入。批量标签、颜色和删除分别使用单次 Store 事务。看板共用行内批注编辑器。列表按筛选结果同步多选计数并导出 PDF 或 Word。
- `a16-ui-acceptance.mjs` 转发卡片手写批注验收入口。
- `commentOrder.ts` 提供卡片评论排序。
- `dedup.ts` 识别重复摘录卡片。
- `excerptBlocks.ts` 定义摘录块的内容和显示顺序。
- `inkComment.ts` 编辑卡片手写批注与快照。
- `inkPointsMigration.ts` 迁移旧卡片批注的笔迹坐标。
- `nativeEditor.ts` 渲染卡片编辑界面。
- `typography.ts` 应用卡片字体与间距。
- `vocabulary.ts` 提供外刊生词查询入口。

[PROTOCOL]: Update this header on change, then check AGENTS.md
