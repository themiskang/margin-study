# src/documents/

> L2 · 上级 [AGENTS.md](../../AGENTS.md)

- `formats.ts` 定义学习文档扩展名。导入筛选和阅读器准入共用此表。
- `content.ts` 净化 HTML，解包 EPUB，解析静态文档结构。两次净化通过调用期信任表传递已验证图片。
- `documentReader.ts` 挂载 HTML、EPUB 与 Markdown 阅读器并转发框选状态。按路径和库索引解析图片，将信任表和资源地址到库路径的映射交给批注控制器。缩放前锚定滚动比例。
- `markdown.ts` 将 Markdown 转为静态正文。提取 Markdown、Wiki 和本地 HTML 图片语法与尺寸，交由静态净化器验证。
- `markdownQuickExcerpt.ts` 将选区写入文档所属画布。复用阅读器的父节点解析，保存跟随锚点并整理分支。选区与坐标共用一次撤销。提供工作区入口和摘录开关。
- `notebook.ts` 创建基于 PDF 的笔记本。
- `notebookFormat.ts` 读写 PDF 笔记本元数据。
- `pageCollection.ts` 解析重组文档，维护引用页和来源路径。
- `readerTextZoom.ts` 每帧合并字体缩放，将滚动比例锚定到正文高度。Word 与通用文档共用。
- `readingPosition.ts` 保存并恢复阅读位置。
- `recoveryPrompts.ts` 显示失联来源候选与恢复入口。
- `NOTEBOOKS.md` 记录笔记本的文件与阅读约定。
- `ACCEPTANCE.md` 记录阅读器验收场景与判据。
- `acceptance.mjs` 驱动阅读器与批注验收。Word 使用真实 DOCX ZIP。PDF 橡皮擦入口在笔迹套件加入专项夹具。
- `acceptance-results.json` 保存阅读器验收样本结果。
- `acceptance-fixtures/` 提供阅读器验收的宿主、PDF 和交互场景。
- `a28-ui-acceptance.mjs` 验证来源与本地状态界面。
- `a28-ui-fixture.txt` 提供本地状态界面的合成宿主。

[PROTOCOL]: Update this header on change, then check AGENTS.md
