# src/annot/

> L2 | Parent [AGENTS.md](../../AGENTS.md)

- `baseController.ts` 将选区、笔迹和覆层写入文档标注。发布框选状态和摘录落点。右键调用标注菜单。快速批注可独立打开。划词菜单与高亮、下划线快捷键支持在已有摘录中增删挖空，额外按住 Shift 可独立标注。重选时同时挂载挖空手柄。挖空微调同步更新标注和卡片。选中标注的删除进入阅读器历史。
- `contextActions.ts` 提供标注动作目录和排序面板。划词菜单读取场景配置。
- `documentNotebooks.ts` 提供文档笔记本选择与管理入口。
- `handwritingPresets.ts` 为阅读器和画布解析手写笔预设。
- `inkLayers.ts` 显示手写图层及预设，并调用所属阅读器更新状态。
- `inlineTextEditor.ts` 将覆层文字编辑与原文命中分离。
- `overlay.ts` 渲染文字、图像和媒体覆层。
- `pen.ts` 维护笔迹采样与渲染。套索先选中笔迹，再将达到 20 px 双边门槛的空套索外接框交给宿主摘录。
- `penGeometry.ts` 提供笔迹路径与命中几何。
- `penInput.ts` 将指针事件转为笔迹输入。
- `readerInput.ts` 统一快捷键解析、冲突检查、编辑焦点判断与滚轮模式分派。
- `readerMenuGroups.ts` 按 Store 偏好收拢阅读器工具。菜单转发到底层按钮和选择框，嵌入工作区的阅读器保留工具节点供代理调用。
- `recognizeInk.ts` 串联笔迹识别与转写入口。
- `selectionGuard.ts` 约束阅读器原生选区的边界与恢复。
- `textFonts.ts` 维护覆层文字可用字体。
- `textRuns.ts` 转换覆层文字与富文本片段。
- `perf1-acceptance.mjs` 验收标注渲染性能。
- `perf8-acceptance.mjs` 验收标注交互性能。
- `perf12-acceptance.mjs` 验收笔迹与标注性能。
- `README.md` 记录标注模块边界与验证入口。

[PROTOCOL]: Update this header on change, then check AGENTS.md
