# src/ai/

> L2 · 上级 [AGENTS.md](../../AGENTS.md)

- `contracts.ts` 定义配置、请求、流、预览和错误契约。服务与传输共享错误元数据和退避通知。
- `transport.ts` 校验端点并按需加载桌面网络模块。限制错误体，脱敏 HTTP/SSE 错误，重试限流并组装流式结果。
- `service.ts` 从密钥存储读取凭据。依次测试两次图片、工具调用和结果回传。向界面报告绑定阶段和退避进度。
- `panel.ts` 挂载 AI 面板和自定义服务设置。展示流式回复、绑定结果和可编辑预览。
- `index.ts` 向工作区暴露 AI 界面、Claudian 桥接和公共类型。
- `drafts.ts` 定义预览工具并校验模型返回的卡片、目录和 Markdown。
- `resultImport.ts` 将用户粘贴的回复转成可编辑预览。
- `claudianBridge.ts` 识别 Claudian 版本并提供打开、预填和提示词入口。
- `claudianRequest.ts` 通过独立 Claudian 辅助会话接收流式回复。
- `condense.ts` 调用选定服务生成摘要并复用已缓存的结果。
- `translate.ts` 调用选定服务翻译选区，并将结果插入学习页。
- `a23.ts` 在学习库事务内把 AI 回答保存为脑图分支或节点选段。
- `localCliServer.ts` 提供带令牌校验的本机学习库接口。
- `ACCEPTANCE.md` 记录 AI 功能边界、兼容依据和验收证据。
- `LOCAL-CLI.md` 说明本机 CLI 的认证和写入规则。
- `acceptance.mjs` 用本地 HTTP 服务和 Store 验证绑定、对话和预览。
- `ui-acceptance.mjs` 用合成宿主验证 AI 面板行为。
- `ui-fixture.txt` 提供 AI 面板验收的浏览器夹具。
- `condense-acceptance.mjs` 验证摘要请求、缓存和错误路径。
- `a23-acceptance.mjs` 验证回答入图、节点选段写入与撤销。
- `a24-acceptance.mjs` 验证摘要缓存的失效和离线复用。
- `a27-acceptance.mjs` 验证本机 CLI 接口、权限和启动。
- `a27-mobile-fixture.mjs` 提供本机 CLI 的移动端启动夹具。
- `claudian-acceptance.mjs` 验证独立 Claudian 请求、取消和回退。
- `acceptance-evidence/` 保存 AI 服务验收结果。
- `ui-acceptance-evidence/` 保存 AI 面板验收结果。
- `claudian-acceptance-evidence/` 保存 Claudian 桥接验收结果。

[PROTOCOL]: Update this header on change, then check AGENTS.md
