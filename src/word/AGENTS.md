# src/word/

> L2 · 上级 [AGENTS.md](../../AGENTS.md)

- `wordReader.ts` 挂载 Word 阅读器并转发框选状态。打开 DOCX 时加载原生转换器，将 HTML 交给批注控制器。字体缩放保存到视图状态并重排叠层。
- `docxToHtml.ts` 校验 DOCX ZIP。用浏览器 XML 和 DOM API 生成离线阅读 HTML。
- `htmlAnnot.ts` 为 Word 和通用文档定位批注。空套索和矩形共用区域摘录。净化正文后恢复已验证图片。框选、辅助块及文字选区保留 GIF 原始字节或库路径。字符锚点定位重选和挖空手柄。标注右键转发公共菜单。行内高亮和挖空保留原文及批注色。字体缩放复用叠层重排入口。
- `hw-eraser-acceptance.mjs` 运行 Word 橡皮擦专项验收。
- `hw-eraser-fixture.txt` 为阅读器验收提供 Word 橡皮擦场景。

[PROTOCOL]: Update this header on change, then check AGENTS.md
