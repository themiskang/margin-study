# src/study/

> L2 | Parent: ../../AGENTS.md

- `nodeActions.ts` 提供脑图与大纲共用的卡片编辑和引用操作。删除交给卡片确认流程。
- `nodeContent.ts` 将节点和卡片转换为显示内容。
- `cardClipboard.ts` 在脑图之间复制卡片和分支。
- `cardLink.ts` 构造和解析卡片链接。
- `excerptNotice.ts` 显示摘录反馈和定位入口。跟着选中或跨画布时由通知按钮定位。落点写入新摘录所属学习集，并刷新旗帜。
- `reveal.ts` 处理回忆模式的遮挡与揭晓。
- `studyControls.ts` 渲染学习集与脑图选择器，确认删除学习集或脑图，编辑文档成员。
- `acceptance.mjs` 验证学习集操作。
- `ui-acceptance-runner.mjs` 在隔离浏览器运行合成场景并返回验收结果。
- `a16-ui-acceptance.mjs` 执行 A16 并校验源 PDF 指纹。
- `a16-ui-fixture.txt` 验证手写批注和卡片编辑。
- `card-delete-and-node-menu-fixture.txt` 验证卡片与节点删除、原文标注保留和单次撤销。
- `l3-ui-acceptance.mjs` 执行 L3 交互验收。
- `l3-ui-fixture.txt` 验证卡片内容和引用操作。
- `l4-ui-acceptance.mjs` 执行 L4 交互验收。
- `l4-ui-fixture.txt` 验证脑图选择、节点菜单和分支操作。
- `organize-ui-acceptance.mjs` 执行整理界面验收。
- `organize-ui-fixture.txt` 验证卡片看板与脑图大纲。

[PROTOCOL]: Update this header on change, then check AGENTS.md
