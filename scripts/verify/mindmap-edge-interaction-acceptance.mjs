/**
 * [INPUT]: 连线交互夹具、合成 Obsidian 宿主与隔离浏览器。
 * [OUTPUT]: FX-01 至 FX-08 的断言结果与验收截图。
 * [POS]: 通过共用 UI 验收入口执行 FX-2 浏览器套件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runUIAcceptance } from "../../src/study/ui-acceptance-runner.mjs";

const scratch = fileURLToPath(new URL("../../.tmp/", import.meta.url));
await mkdir(scratch, { recursive: true });
const temporaryRoot = await mkdtemp(join(scratch, "fx-2-"));
process.env.TMPDIR = temporaryRoot;
if (process.platform === "win32") process.env.TEMP = temporaryRoot;

try {
  const result = await runUIAcceptance({
    fixtureName: "../../scripts/verify/mindmap-edge-interaction-fixture.txt",
    prefix: "marginstudy-mindmap-edge",
    label: "FX-2",
  });
  const expected = Array.from({ length: 8 }, (_, index) => `FX-0${index + 1}`);
  if (JSON.stringify(result.results?.map(check => check.name)) !== JSON.stringify(expected)) {
    throw new Error("FX-2 未执行 FX-01 至 FX-08 全部断言");
  }
  for (const { name, passed, detail } of result.results) {
    console.log(`${passed ? "PASS" : "FAIL"} ${name} ${detail ?? ""}`);
  }
} finally {
  if (!process.argv.includes("--keep-evidence")) await rm(temporaryRoot, { recursive: true, force: true });
}
