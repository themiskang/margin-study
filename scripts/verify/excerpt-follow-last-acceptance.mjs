/**
 * [INPUT]: 生产样式、跟随摘录夹具、工作区宿主替身与共用浏览器后端。
 * [OUTPUT]: BILI2-02 的公开断言、运行结果和截图。
 * [POS]: 在仓库临时目录中运行隔离浏览器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { runBrowser } from "./ego-harness.mjs";

const project = fileURLToPath(new URL("../..", import.meta.url));
const scratch = join(project, ".tmp");
await mkdir(scratch, { recursive: true });
const temporary = await mkdtemp(join(scratch, "bili2-02-follow-"));
process.env.TMPDIR = temporary;
if (process.platform === "win32") process.env.TEMP = temporary;
const browser = (...args) => runBrowser(`excerpt-follow-last-${process.pid}`, ...args);

try {
  for (const [source, target] of [
    ["src/workspace/obsidian-fixture.txt", "obsidian.ts"],
    ["scripts/verify/excerpt-follow-last-fixture.txt", "fixture.ts"],
  ]) {
    const body = await readFile(join(project, source), "utf8");
    await writeFile(join(temporary, target), body.replaceAll("__PROJECT__", project));
  }
  await build({
    entryPoints: [join(temporary, "fixture.ts")],
    outfile: join(temporary, "fixture.js"),
    bundle: true, platform: "browser", target: "chrome120", format: "esm", external: ["canvas"],
    plugins: [{ name: "synthetic-workspace-host", setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: join(temporary, "obsidian.ts") }));
      builder.onResolve({ filter: /^(?:crypto|https?|node:https?)$/ }, args => ({ path: args.path, namespace: "offline" }));
      builder.onLoad({ filter: /.*/, namespace: "offline" }, () => ({
        contents: "export function request(){throw new Error('fixture is offline');} export function createHash(){throw new Error('hash unavailable');}",
      }));
    } }],
  });
  const assets = new Map([
    ["/", ["text/html; charset=utf-8", '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><style>html,body,#fixtures{margin:0;height:100%}</style><main id="fixtures"></main><script type="module" src="/fixture.js"></script>']],
    ["/fixture.js", ["text/javascript", await readFile(join(temporary, "fixture.js"))]],
    ["/styles.css", ["text/css", await readFile(join(project, "styles.css"))]],
  ]);
  const server = createServer((request, response) => {
    const asset = assets.get(request.url);
    if (!asset) { response.writeHead(404).end(); return; }
    response.setHeader("Content-Type", asset[0]);
    response.end(asset[1]);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    await browser("open", "about:blank");
    await browser("set", "viewport", "1360", "960");
    await browser("open", `http://127.0.0.1:${server.address().port}`);
    try { await browser("wait", "--fn", "window.done === true"); }
    catch (error) {
      console.error((await browser("errors")).stdout);
      throw error;
    }
    const result = JSON.parse((await browser("eval", "({fatal:window.fatal,results:window.results})")).stdout);
    await writeFile(join(temporary, "results.json"), JSON.stringify(result, null, 2) + "\n");
    console.log(`Results: ${join(temporary, "results.json")}`);
    for (const { name, passed, detail } of result.results) console.log(`${passed ? "PASS" : "FAIL"} ${name} ${detail}`);
    assert.ok(!result.fatal, result.fatal);
    assert.deepEqual(result.results.map(check => check.name), ["D1", "D2", "D3", "D4", "D5", "D6"]);
    assert.ok(result.results.every(check => check.passed), "BILI2-02 跟随摘录断言须全部通过");
    if (process.argv.includes("--keep-evidence")) {
      await browser("set", "viewport", "1360", "1100");
      await browser("eval", "window.showAcceptanceScene()");
      await browser("screenshot", join(temporary, "follow-last.png"));
    }
  } finally {
    await browser("close").catch(() => {});
    await new Promise(resolve => server.close(resolve));
  }
} finally {
  if (!process.argv.includes("--keep-evidence")) await rm(temporary, { recursive: true, force: true });
}
