# src/review/

> L2 · 上级 [AGENTS.md](../../AGENTS.md)

- `nativeStage.ts` 组装复习舞台。问答和浏览共享持久几何。附属弹窗共享会话内几何与关闭清理。
- `decks.ts` 提供卡组管理、入组和浏览入口。管理弹窗用会话内几何，浏览舞台用持久几何。卡组可导出勾选成员或全部有效成员。为各卡片入口提供共用按钮和导出格式。
- `reviewView.ts` 提供问答评分、到期题与历史入口。评分舞台和历史弹窗各自释放窗口监听。
- `practice.ts` 提供独立于评分的作答和订正。关闭时释放窗口监听并使未完成的渲染失效。
- `contracts.ts` 定义卡组、复习、练习与出题的持久数据和调用契约。
- `questions.ts` 生成卡片题目、判定错题并推进问答会话。
- `selection.ts` 按筛选项选择卡片和题目，应用复习顺序。
- `filters.ts` 将筛选表单的变更提交给卡组与问答调用方。
- `content.ts` 渲染复习题、卡片来源和图文批注。解析桌面和移动端图片地址。复用朗读会话。
- `drawing.ts` 渲染已存笔迹并采集复习与卡片批注笔迹。
- `occlusionEditor.ts` 编辑卡片图片的遮挡区域并保存出题范围。
- `presentation.ts` 从卡片展示设置派生题面、答案和图片可见性。
- `templates.ts` 将卡片字段写入模板并提供模板选择控件。
- `acceptance.mjs` 核对复习核心规则与持久化。
- `pending-acceptance.mjs` 核对待复习队列和历史。
- `deck-acceptance.mjs` 核对卡组操作与题目状态。
- `a20-acceptance.mjs` 运行 A20 问答浏览器验收。
- `a20-ui-fixture.txt` 装配 A20 问答交互的合成宿主。
- `a21-acceptance.mjs` 运行 A21 卡组与练习浏览器验收。
- `a21-ui-fixture.txt` 装配 A21 卡组与练习的合成宿主。
- `ink-points-acceptance.mjs` 核对复习和卡片批注的笔迹语义点。
- `long-card-acceptance.mjs` 运行长卡片复习滚动验收。
- `long-card-fixture.txt` 装配长摘录的问答与浏览状态。
- `ui-acceptance.mjs` 运行复习流程浏览器验收。
- `ui-fixture.txt` 装配复习流程的合成宿主。
- `ACCEPTANCE.md` 记录复习验收范围与历史结果。
- `acceptance-evidence/` 保存复习验收的版本化证据。
- `native-acceptance-evidence/` 保存原版复习界面的版本化证据。

[PROTOCOL]: Update this header on change, then check AGENTS.md
