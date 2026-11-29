/**
 * [INPUT]: Word/HTML 橡皮擦夹具与隔离阅读器验收入口。
 * [OUTPUT]: Word/HTML 橡皮擦专项验收结果。
 * [POS]: 选择 Word 橡皮擦专项夹具并隔离浏览器会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
process.env.MARGINSTUDY_READER_SESSION_PREFIX = `marginstudy-word-eraser-${process.pid}`;
process.env.MARGINSTUDY_READER_WORD_ERASER = "1";
process.env.MARGINSTUDY_READER_ONLY_PEN_ERASER = "1";
await import("../documents/acceptance.mjs");
