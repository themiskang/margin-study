# src/board/

> L2 | Parent: ../../AGENTS.md

- `boardModel.ts` 通过 Store 索引筛选卡片。逐层索引分组桶，并对每桶卡片去重。复制和引用通过 Store 事务进入脑图。
- `cardBoardRenderer.ts` 同步挂载看板首批卡片，按帧追加其余卡片。只在来源变更时重建选项。行内批注使用 Store 撤销事务。看板提供新建、复习、批量入组与选卡导出。

[PROTOCOL]: Update this header on change, then check AGENTS.md
