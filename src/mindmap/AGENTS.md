# src/mindmap/

> L2 · 上级 [AGENTS.md](../../AGENTS.md)

- `mindmapRenderer.ts` 将 Store 节点和连线渲染为画布。按选区显示操作栏。将拖拽和新增提交到 Store。
- `mindmapView.ts` 将脑图渲染器挂载到 Obsidian 独立视图。
- `handwriting.ts` 将画布指针输入转换为笔迹。通过宿主回调读取并提交笔迹。
- `handwritingContracts.ts` 定义脑图笔迹、图层、笔型与画布绑定。
- `handwritingSvg.ts` 将脑图笔迹转换为 SVG 路径。
- `layout-acceptance.mjs` 检查自动布局与节点图模型。
- `a18-acceptance.mjs` 执行 A18 脑图布局与显示设置浏览器验收。
- `a18-fixture.txt` 提供 A18 合成场景。
- `a19-acceptance.mjs` 执行 A19 卡片链接浏览器验收。
- `a19-fixture.txt` 提供 A19 合成场景。
- `handwriting-acceptance.mjs` 执行脑图手写和导出浏览器验收。
- `handwriting-fixture.txt` 提供手写和导出合成场景。

[PROTOCOL]: Update this header on change, then check AGENTS.md
