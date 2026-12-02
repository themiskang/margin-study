# scripts/verify/

> L2 · 上级 [AGENTS.md](../../AGENTS.md)

- `fixtures.mjs` 解析公开夹具和私有证据路径。缺失私有夹具时返回跳过标记，严格模式下报错。
- `public-baseline.json` 冻结公开通过数下限，记录计数依据。
- `workspace-mindmap-perf-acceptance.mjs` 用 150 个节点和 Chromium 布局计数器验证视图保存、重绘、失焦和滚轮缩放预算。
- `runtime-storage-bloat-acceptance.mjs` 验证旧库图片无损外置、冷启零写盘、心跳数量上限与图片跨库往返。
- `css-containment-acceptance.mjs` 加载生产样式。核对体量、隔离、浮层命中和暗色变量。
- `lasso-ui-workflow-acceptance.mjs` 验证套索编辑、撤重、重载和导出。核对浮条零遮挡、笔迹逐点命中和命中路由拖拽位移。
- `card-delete-and-node-menu-acceptance.mjs` 运行 FB-04 合成宿主验收。核对列表与脑图删除、合并保护和单次撤销。
- `pdf-wheel-zoom-and-initial-fit-acceptance.mjs` 用合成 A4 PDF 验证滚轮锚点、双缓冲、首次适配、分栏重适配和偏好隔离。
- `pdf-zoom-scroll-perf-acceptance.mjs` 在 DPR=2 下测密集文本列、滚轮预览和 50 页滚动。读取帧时、写入计数和 Chromium 样式重算时长。
- `mindmap-edit-interaction-acceptance.mjs` 运行 FB-05 脑图编辑验收。
- `mindmap-edit-interaction-fixture.txt` 以合成宿主检验多选合并、拖拽落点、直达新增与单次撤销。
- `standalone-pdf-annot-toc-acceptance.mjs` 用生产 Worker 和合成 PDF 验证高亮批注重开、层级目录跳页和三种视口按钮几何。验证目录开关的双主题全配色逐帧对比度及关闭后的持续悬停对比度。验证独立 Word 与文档阅读器（HTML/EPUB/MD）的双主题工具栏几何和工作区工具栏隐藏。
- `replay_support.py` 将 Python 回放的缺失输入路径交给验收入口，并将回放报告写到独立目录。
- `browser-backend.mjs` 唯一浏览器后端与可执行文件解析单源（`resolveBrowserExecutable` / `resolveBrowserBackend` / `isEgoBrowserBackend` / `resolveBrowserBinaryName`）。公开门禁需要 `ego-browser` 或 `agent-browser`：默认优先使用 `ego-browser`，未安装时自动回退 `agent-browser` 并在 stderr 输出 WARN；显式 `MARGINSTUDY_BROWSER=ego` 缺失或两者均缺失时明确报错退出；CI（`.github/workflows/ci.yml`）显式设置 `MARGINSTUDY_BROWSER=agent-browser` 保证行为确定。
- `ego-harness.mjs` 统一隔离浏览器会话与命令接口（默认 `ego-browser`，`MARGINSTUDY_BROWSER=agent-browser` 回退；含 `resolveBrowserExecutable`、会话级持久 `ego-browser nodejs` 单进程桥接、DPR=1/light/focus 仿真与全命令兼容层）。
- `check-browser-backend.mjs` 复用 `browser-backend.mjs` 与 `ego-harness.mjs` 的 `resolveBrowserExecutable` 打印并校验当前浏览器后端路径与稳定性。
- `ego-harness-parity-acceptance.mjs` 零私有夹具公开契约套件（GAP-EGO-01a），在默认 `ego-browser` 与回退 `MARGINSTUDY_BROWSER=agent-browser` 双后端校验仿真初始化、非严格选择器、`find role/label`、`check/uncheck`、`console/errors`、`snapshot -i`、跨调用鼠标拖拽、单进程复用与 `runBrowserSync` 零泄漏。
- `regress.mjs` 运行验收并比对断言数和构建指纹。
- `pdf-save-acceptance.mjs` 验证 PDF 保存行为。
- `pdf-worker-lazy-assets-acceptance.mjs` 核对离线资产完整性。用内嵌字体 PDF 和定向请求验证原生 Worker、CSP 隔离和 gzip 回退。
- `apkg-verify.py` 独立检查 APKG 文件与 SQLite 内容。
- `tab-width-guard.mjs` 检查文档标签宽度。
- `compare-document-more-evidence.py` 复核文档菜单实机证据。
- `compare-navigation-evidence.py` 复核导航实机证据。
- `compare-pdf-crop-evidence.py` 复核 PDF 裁剪实机证据。
- `compare-pen-undo-evidence.py` 复核手写撤销实机证据。
- `compare-read-settings-evidence.py` 复核阅读设置实机证据。
- `desktop-import-acceptance.mjs` 在合成宿主验证桌面导入的落盘、摘录、同名处理和错误分类。
- `desktop-import-fixture.txt` 驱动桌面导入界面和 PDF 选区，调用隔离文件系统。
- `build-determinism-acceptance.mjs` 无头校验构建产物零路径泄露与跨路径 symlink 构建哈希一致性。
- `annotation-merge-d4/` 存放 GAP-07b-1 D4 批注冲突合并的 7 项复现回归夹具与共享支持。
- `annotation-refs/` 存放 GAP-07b-2 B4 孤儿 `inkLayerId`、B5 文档改名/移动（含 `invariant-r/` 不变量 R 磁盘级证明）与 GAP-07b-3 B6/B7 导出与跨库往返（`export-roundtrip/`）的 39 项复现回归夹具与共享支持。
- `recovery-delete-guard.mjs` 基于 TypeScript AST 扫描 `src/**`（精确调用点三元组白名单，禁止方法级豁免）与运行时哨兵，强制所有批注恢复文件删除均经 `canDeleteRecovery` / `deleteRecoveryIfProved` 单一闸门。
- `reference-opacity-guard.mjs` 基于 TypeScript AST 与 CSS 规则扫描，强制参考层 `0.35` 双轨校验（递归 `calc()` 规范化数值 + 精确形态白名单 + 生产者侧 token 常量引用），基线精确等于 `4`（1 TS 常量 + 2 CSS 回退 + 1 定义点），其余形态、不可判定 `calc()` 或基线计数偏离即 FAIL 并报 `文件:行号`。
- `yan-r2-r10-surfaces-acceptance.mjs` 零私有夹具公开浏览器套件（GAP-10a / YAN-01），覆盖 R2–R10 九面三视口（R8 追加 380×700）基线几何、专属控件命中与零重叠、R4/R5 菜单契约、简洁态往返零残留与 R9/R10 防溢出。
- `anchor-lifecycle-navigation-acceptance.mjs` 零私有夹具公开浏览器套件（GAP-10b），在 1200×800 与真实 PDF.js Worker 下验证跨页折叠回跳、改名移目录多源/分块/非默认本回跳、工作区冷重开回跳与缺源离线保护及双路恢复重锚。
- `pdf-pinch-zoom-acceptance.mjs` 零私有夹具公开浏览器套件，验证 PDF 双指缩放两阶段提交、无白闪双缓冲（PZ-07）、4×2 内存硬预算矩阵（PZ-08）、逐像素对账与三种分配失败负向注入（PZ-09）、跨页驱逐先释放后销账/可读性下限/≤500ms 空闲自动升级（PZ-10）、锚点保持、手写/套索零副作用、三指安全与 CDP 触控和可信失焦。
- `startup-behavior-acceptance.mjs` 提供公开启动行为套件（A1–A5）。验证冷启、恢复、主动入口、宿主栏与每日备份。
- `startup-host-chrome.mjs` 驱动 A4 的浏览器点击、宿主栏与窗口控件命中检查。
- `startup-host-chrome.txt` 提供 Windows 与 macOS 宿主壳，读取激活工作区、标题区与专注退出状态。
- `startup-host-chrome.css` 模拟 macOS 原生交通灯。无本机 Obsidian 时补足宿主外壳几何。
- `reader-goto-race-acceptance.mjs` 验证连续模式跳页与分栏适配（B1）、滚动定位和非导航输入锚定（B2/B3，含输入框内 Ctrl+滚轮）、跨页滚动与键盘连击逐帧页码一致（B4）、卸载时监听器归零（B5）。
- `study-home-visual-acceptance.mjs` 使用公开夹具验证学习集主页外观与交互（OPT-UI-HOME-01）。加载宿主样式验证窄窗导航首屏可见与点击（A4d），并输出三种桌面视口的计算几何供基线比对。A4d 验证含 43 px 左侧功能区的 320 px 窗口在双主题下导航两行、零重叠且可切换。
- `html-highlight-contrast-acceptance.mjs` 加载宿主与阅读主题，对正文高亮采样截图像素。验证旧内联背景、自定义颜色、忆模式和参考笔记本覆盖层。覆盖 PDF 五纸面与独立阅读器的高亮对比度、参考层透明度和缩放锁像素不变性。
- `docx-native-parser-acceptance.mjs` 用真实 OOXML ZIP 验证 Word 目录、结构、安全输出、批注重开与错误提示。
- `docx-fixture.mjs` 将标题和段落夹具打包成 DOCX ZIP，供既有浏览器套件走真实转换路径。
- `workspace-chrome-visual-acceptance.mjs` 验证工作区界面。用同一宿主夹具运行分栏 B9-8 和顶栏 T10、传统复习侧栏 C11。支持 `--divider-only`、`--top-only` 和 `--aux-only`。
- `mobile-vertical-split-acceptance.mjs` 验证手机竖屏分屏、首屏顶栏文档入口可读与直击命中（含 43px 左侧功能区嵌入场景）、触控拖动持久化、抽屉与底栏净空。比对平板和桌面冻结几何。
- `pad-toolbar-layout-acceptance.mjs` 验证工具栏、溢出菜单和底栏净空。手机竖屏校验分屏主体的净空，平板校验阅读区的净空。
- `workspace-aux-cards.mjs` 为 C11 提供真实宿主下的配色、鼠标与键盘状态及染色隔离检查。
- `workspace-top-glass.mjs` 为 T10 提供浏览器采样与断言。验证玻璃材质、真实滚动与焦点、点击命中和跨主题对比度。
- `pdf-render-cache-acceptance.mjs` 零私有夹具公开浏览器套件（OPT-PDF-01），验证同页多倍率缩放与空闲高清升级的 `imageRects`/`textContent` 去重与 `textLayer` 复用、切文档/页编辑（旋转·删页·插页）/`onClose()` 彻底失效、40 页连续渲染下 `textContent` LRU 缓存 ≤16 页且不突破硬像素预算，以及双留白页连续 3 次升级零漂移、`orderTextColumns` 幂等与未复用基线坐标一致（A1–A7）。
- `startup-lazy-worker-acceptance.mjs` 零私有夹具公开浏览器套件（OPT-PERF-01），验证冷启动 0 读取 `pdf.worker.js`（注入 300ms 延迟下 `onloadMs < 150ms`）、首次并发 `loadPdf` 单飞加载、首次读取失败可重试恢复、卸载中止指纹补齐扫描、主动扫描不被后台补指纹阻塞、布局就绪前调用恢复命令不误报无待办、以及关闭最后一份 PDF 释放 Worker 源码与 Promise（A1–A7）。
- `plugin-install-resilience-acceptance.mjs` 用公开 PDF 和生产 Worker 验证安装诊断与恢复。真实 Chromium 验证损毁后重试原生 Worker、CSP 降级与动态求值错误。Node 隔离宿主验证生产入口可加载。

[PROTOCOL]: Update this header on change, then check AGENTS.md
