# src/mindmap/

> L2 · 上级 [AGENTS.md](../../AGENTS.md)

- `mindmapRenderer.ts` 按帧挂载和测量节点，每帧合并滚轮缩放。互斥显示节点操作栏与连线高亮。节点移动或图片加载时，更新连线、热区、标签与端口。图片加载可扩展画布。每个画布独立定义箭头。分支面板预览十种样式。Store 原子提交连线端口、分支排列与画布外观调整。拖放摘录与阅读器共享落点规则。按视口计算自由摘录锚点。
- `branchLayout.ts` 用十种样式排列实测节点矩形。子树边界与密度倍率决定分支间距。节点覆盖控制后代方向。
- `edgeGeometry.ts` 从节点矩形解析自动端口和固定端口。对向曲线按端口净距设控制点。为渲染与导出统一曲线、圆角折线、直线、标签与边界。时间轴主干避让同排卡片。校验 Canvas 端口值。
- `edgeStyle.ts` 沿祖先链查找分支样式与卡片色。统一显式样式、三种配色模式和回退值的优先级。为渲染与导出生成实例箭头，校验 Canvas 颜色并转换箭头端。
- `nodePlacement.ts` 用实时尺寸或卡片内容估算矩形。计算自动建卡和批量导入的避让坐标。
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
