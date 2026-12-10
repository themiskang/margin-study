# src/pdf/

> L2 · 上级 [AGENTS.md](../../AGENTS.md)

BRAT 安装和自动更新使用 `main.js`、`manifest.json`、`styles.css`。PDF Worker 随 `main.js` 更新。旧版遗留的 `pdf.worker.js` 可删除或保留，插件始终使用内置 Worker。

- `readerView.ts` 挂载 PDF 阅读器和独立目录。页渲染按文档限制为两路，显式请求优先，自动请求离屏即取消。转发框选状态，同文档重载时恢复框选。按全局偏好分派滚轮。缩放与捏合按可达边界预览。以已提交尺寸对齐叠加层，随双缓冲提交清锁。按页缓存文本列顺序。为 PDF 和 OCR 文本层挂载末尾选区屏障。每帧合并滚动定位。
- `pdfjs.ts` 首次打开 PDF 时共享一次内置 Worker 解压。失败后允许重试。CSP 拦截原生 Worker 时隔离执行。
- `cmaps.json` 随 `main.js` 提供离线 Worker、版本、gzip 回退及三个资源槽。Worker 按需解压中文 CMap、其余 CMap 和标准字体。
- `annotationLayer.ts` 将批注、手写和回忆遮罩投影到 PDF 页面。同帧合并批注通知，按页分组并复用页边批注。区域重选重截图片并重映射卡片遮盖。空套索追加归一化遮盖。区域双击同时挂载内外框手柄。选中遮盖后按键删除。文字层转发双击与右键。字符中线决定挖空边界，原文字形决定挖空投影。
- `cropEditor.ts` 提供页面裁剪交互。
- `pageCrop.ts` 转换裁剪前后的页面坐标。
- `pageEditor.ts` 提供页面排列、旋转和增删交互。
- `pageImport.ts` 读取外部 PDF 和图片页。
- `imagePages.ts` 为图片文件生成 PDF 页面。
- `imageRegions.ts` 识别页面图片区域。
- `nativePhotoPicker.ts` 将原生相机与照片选取接入阅读器。
- `editedDocument.ts` 维护页面编辑记录与来源映射。
- `editedPdfExport.ts` 以页面编辑记录重建 PDF。
- `exportAnnotations.ts` 按文档的手写置顶偏好排列扁平化批注。
- `pdfExportSave.ts` 写入导出文件。
- `pdfExportUi.ts` 提供 PDF 导出交互。
- `pdfInteractiveExport.ts` 生成可交互 PDF 批注。
- `pdfLongImage.ts` 将选定页面合成为长图。
- `outline.ts` 将 PDF 大纲映射到阅读器目录。
- `regionFolds.ts` 维护区域折叠与页面坐标映射。
- `textColumns.ts` 从行内相邻间距识别未标记的双栏文本。保持标记内容顺序与末尾选区屏障。返回可在同一文本布局复用的选取顺序。
- `extendNotes.ts` 提交留白内容与几何，更新卡片字段，异步生成卡片预览。按摘录去向将留白放入脑图。
- `extendTextBoxes.ts` 以留白纸面坐标编辑和绘制文字框。
- `extendText.ts` 定义留白文字带的文本缩放。
- `extendCardText.ts` 转换留白富文本与卡片文本。
- `extendMedia.ts` 将留白内容合成为卡片预览。
- `extendExport.ts` 导出留白与来源摘录的卡片。
- `extendNavigation.ts` 提供留白导航和缩略图。
- `extendImageCrop.ts` 提供留白图片裁剪和旋转。
- `extendImageEditor.ts` 编辑留白图片的纸面坐标。
- `extendMenu.ts` 提供留白操作菜单。
- `extendSpeech.ts` 将语音输入接入留白编辑器。
- `extendGeometry.test.mjs` 验证缩略图延迟期间 Store 已提交两轴尺寸。
- `hw-eraser-acceptance.mjs` 选择 PDF 橡皮擦夹具并调用隔离阅读器套件。
- `hw-eraser-fixture.txt` 验证擦除、换工具、重开和笔迹识别。

[PROTOCOL]: Update this header on change, then check AGENTS.md
