# src/mindmap/

> L2 · 上级 [AGENTS.md](../../AGENTS.md)

- `mindmapRenderer.ts` 按帧测量节点并合并滚轮缩放。节点移动时重算连线。图片加载后用实测矩形避让兄弟卡片，坐标仅用于显示。父节点旗帜使用阅读器的落点解析。Store 以一次事务提交结构编辑与受影响的根树坐标。分支面板预览十种样式。自由摘录以视口为锚。
  节点右键菜单与可选浮条共用单选和多选动作。
- `branchLayout.ts` 用十种样式排列实测节点矩形。子树边界与密度倍率决定分支间距。增量排列锚定可见根树。下方邻树挡住时保持左边缘，验证净空后上移。
- `edgeGeometry.ts` 为渲染与导出统一端口、折线、曲线与标签。自动右向同列分支使用共享折线。双向关联保留对称曲线。兄弟折线以最近卡片的净距确定主干。鱼骨在水平主轴上接入上下卡片。
- `edgeStyle.ts` 沿祖先链查找分支样式与卡片色。统一显式样式、三种配色模式和回退值的优先级。为渲染与导出生成实例箭头，校验 Canvas 颜色并转换箭头端。
- `nodePlacement.ts` 用实测尺寸或内容估算节点矩形。图片使用统一限高。计算自动建卡和批量导入的避让坐标。
- `mindmapView.ts` 将脑图渲染器挂载到 Obsidian 独立视图。
- `handwriting.ts` 将画布指针输入转换为笔迹。通过宿主回调读取并提交笔迹。
- `handwritingContracts.ts` 定义脑图笔迹、图层、笔型与画布绑定。
- `handwritingSvg.ts` 将脑图笔迹转换为 SVG 路径。
- `layout-acceptance.mjs` 验证十种样式坐标、方向、净空与自动排列撤销。
- `a18-acceptance.mjs` 执行 A18 脑图布局与显示设置浏览器验收。
- `a18-fixture.txt` 提供 A18 合成场景。
- `a19-acceptance.mjs` 执行 A19 卡片链接浏览器验收。
- `a19-fixture.txt` 提供 A19 合成场景。
- `handwriting-acceptance.mjs` 执行脑图手写和导出浏览器验收。
- `handwriting-fixture.txt` 提供手写和导出合成场景。

[PROTOCOL]: Update this header on change, then check AGENTS.md
