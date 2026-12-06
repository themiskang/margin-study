/**
 * [INPUT]: 分支样式场景、合成 Obsidian 宿主和隔离 Chromium。
 * [OUTPUT]: 公开 BILI2-01 断言结果和场景截图。
 * [POS]: 从共用 UI 验收入口运行脑图分支样式面板。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runUIAcceptance } from "../../src/study/ui-acceptance-runner.mjs";

const scratch = fileURLToPath(new URL("../../.tmp/", import.meta.url));
await mkdir(scratch, { recursive: true });
const temporaryRoot = await mkdtemp(join(scratch, "bili2-01-"));
process.env.TMPDIR = temporaryRoot;
process.env.TEMP = temporaryRoot;
process.env.TMP = temporaryRoot;

try {
  const result = await runUIAcceptance({
    fixtureName: "../../scripts/verify/mindmap-branch-style-panel-fixture.txt",
    prefix: "marginstudy-mindmap-branch-style-panel",
    label: "BILI2-01",
  });
  assert.deepEqual(result.results?.map(check => check.name), ["几何", "色板", "祖先继承", "面板入口", "应用与导出"]);
  for (const { name, passed, detail } of result.results) console.log(`${passed ? "PASS" : "FAIL"} ${name} ${detail ?? ""}`);
} finally {
  if (!process.argv.includes("--keep-evidence")) await rm(temporaryRoot, { recursive: true, force: true });
}
