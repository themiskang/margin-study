/**
 * [INPUT]: 浏览器夹具、合成 Obsidian 宿主与隔离 Chromium。
 * [OUTPUT]: BILI-01 的界面操作断言与场景证据。
 * [POS]: 通过共用 UI 验收入口运行公开分支布局套件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runUIAcceptance } from "../../src/study/ui-acceptance-runner.mjs";

const scratch = fileURLToPath(new URL("../../.tmp/", import.meta.url));
await mkdir(scratch, { recursive: true });
const temporaryRoot = await mkdtemp(join(scratch, "bili-01-"));
process.env.TMPDIR = temporaryRoot;
if (process.platform === "win32") process.env.TEMP = temporaryRoot;

try {
  const result = await runUIAcceptance({
    fixtureName: "../../scripts/verify/mindmap-branch-layout-fixture.txt",
    prefix: "marginstudy-mindmap-branch-layout",
    label: "BILI-01",
  });
  const names = Array.from({ length: 6 }, (_, index) => `BILI-01.${index + 1}`);
  assert.deepEqual(result.results?.map(check => check.name), names);
  for (const { name, passed, detail } of result.results) console.log(`${passed ? "PASS" : "FAIL"} ${name} ${detail ?? ""}`);
} finally {
  if (!process.argv.includes("--keep-evidence")) await rm(temporaryRoot, { recursive: true, force: true });
}
