# src/word/

> L2 · 上级 [AGENTS.md](../../AGENTS.md)

- `wordReader.ts` 挂载 Word 阅读器并转发框选状态。打开 DOCX 时加载原生转换器，将 HTML 交给批注控制器。
- `docxToHtml.ts` 校验 DOCX ZIP。用浏览器 XML 和 DOM API 生成离线阅读 HTML。
- `htmlAnnot.ts` 为 Word 和通用文档阅读器定位、渲染批注。空套索和矩形共用区域摘录链路。净化正文后从调用期信任表恢复已验证图片。文字重选从已包裹的正文解析字符锚点，保留行内高亮的原始批注色。
- `hw-eraser-acceptance.mjs` 运行 Word 橡皮擦专项验收。
- `hw-eraser-fixture.txt` 为阅读器验收提供 Word 橡皮擦场景。

[PROTOCOL]: Update this header on change, then check AGENTS.md
