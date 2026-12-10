# src/search/

> L2 · 上级 [AGENTS.md](../../AGENTS.md)

- `featureSearch.ts` 索引命令和设置项，包含阅读器工具、选中删除、缩放与标注点击偏好。将搜索结果定位到插件设置面板。判定快捷键礼让，复用已打开的搜索面板。
- `globalSearch.ts` 搜索卡片、标注和当前正文。按 PDF 实例缓存页文本。调用功能索引查找命令和设置。
- `feature-acceptance.mjs` 在隔离浏览器中加载真实设置面板并核验功能搜索。
- `feature-fixture.txt` 核对桌面设置与索引一致。验证搜索打开目标设置。
- `feature-obsidian.txt` 提供功能搜索验收用的宿主设置组件。
- `global-acceptance.mjs` 调度全局搜索的公开浏览器验收。
- `global-fixture.txt` 核对全局搜索结果分类和入口。

[PROTOCOL]: Update this header on change, then check AGENTS.md
