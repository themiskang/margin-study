/**
 * [INPUT]: 脑图交互夹具、合成 Obsidian 宿主与隔离浏览器。
 * [OUTPUT]: 多选合并、节点拖拽、直达新增与单步撤销断言。
 * [POS]: FB-05 公开浏览器验收入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runUIAcceptance } from "../../src/study/ui-acceptance-runner.mjs";

const scratch = fileURLToPath(new URL("../../.tmp/", import.meta.url));
await mkdir(scratch, { recursive: true });
const temporaryRoot = await mkdtemp(join(scratch, "fb-05-"));
process.env.TMPDIR = temporaryRoot;
if (process.platform === "win32") process.env.TEMP = temporaryRoot;
try {
  const result = await runUIAcceptance({
    fixtureName: "../../scripts/verify/mindmap-edit-interaction-fixture.txt",
    prefix: "marginstudy-mindmap-edit",
    label: "FB-05",
  });
  if (!result.results?.length) throw new Error("FB-05 未执行任何断言");
  for (const { name, passed } of result.results) console.log(`${passed ? "PASS" : "FAIL"} ${name}`);
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
