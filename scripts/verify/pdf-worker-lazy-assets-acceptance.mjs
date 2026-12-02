/**
 * [INPUT]: 生产 PDF Worker、pdfjs-dist 资产与 Chromium 公共验收后端。
 * [OUTPUT]: 核对体量、完整资产字节、按需解压与单飞缓存。
 * [POS]: 通过内嵌字体 PDF 和探针覆盖原生 Worker、CSP 隔离与旧宿主 gzip 回退。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { build } from "esbuild";
import {
  PDFDocument, PDFHexString, PDFName, beginText, endText, moveText, setFontAndSize, showText,
} from "pdf-lib";
import { runBrowser } from "./ego-harness.mjs";

const root = new URL("../../", import.meta.url);
const require = createRequire(import.meta.url);
const pdfjs = dirname(require.resolve("pdfjs-dist/package.json"));
const worker = await readFile(new URL("pdf.worker.js", root), "utf8");
const packed = JSON.parse(await readFile(new URL("src/pdf/cmaps.json", root), "utf8"));
const sampleText = "Offline embedded font";
const samples = [
  { slot: "cmapZh", directory: "cmaps", name: "UniGB-UTF16-H.bcmap" },
  { slot: "cmapOther", directory: "cmaps", name: "90ms-RKSJ-H.bcmap" },
  { slot: "fonts", directory: "standard_fonts", name: "LiberationSans-Regular.ttf" },
];
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const slotLengths = Object.fromEntries(samples.map(({ slot }) => [slot, packed[slot].length]));

function unpackSlot(base64) {
  const buffer = gunzipSync(Buffer.from(base64, "base64"));
  const assets = new Map();
  for (let offset = 0; offset < buffer.length;) {
    const nameLength = buffer.readUInt8(offset);
    const dataLength = buffer.readUInt32LE(offset + 1);
    const dataStart = offset + 5 + nameLength;
    const name = buffer.toString("utf8", offset + 5, dataStart);
    assert.ok(nameLength && dataLength && dataStart + dataLength <= buffer.length);
    assert.ok(!assets.has(name), `重复资源 ${name}`);
    assets.set(name, buffer.subarray(dataStart, dataStart + dataLength));
    offset = dataStart + dataLength;
  }
  assert.deepEqual([...assets.keys()], [...assets.keys()].sort());
  return assets;
}

async function assertInventory() {
  const workerBytes = Buffer.byteLength(worker);
  assert.ok(workerBytes <= 2_970_000, `生产 Worker 字节数 ${workerBytes}`);
  assert.match(worker, /WorkerMessageHandler/);
  assert.equal(new Set(Object.values(slotLengths)).size, samples.length);
  const cmapZh = new RegExp(packed.cmapZhPattern);
  const inventories = samples.map(({ slot, directory }) => [slot, directory, unpackSlot(packed[slot])]);
  for (const [slot, directory, files] of inventories) {
    assert.ok(worker.includes(packed[slot]), `Worker 未内联 ${slot} 载荷`);
    const upstream = (await readdir(join(pdfjs, directory))).sort();
    const names = slot === "fonts" ? upstream.filter(name => /\.(?:ttf|otf|pfb|woff2?)$/.test(name))
      : upstream.filter(name => name.endsWith(".bcmap") && cmapZh.test(name) === (slot === "cmapZh"));
    assert.deepEqual([...files.keys()], names, `${slot} 资产目录不匹配`);
    for (const [name, bytes] of files) {
      assert.ok(!name.startsWith("LICENSE"));
      assert.ok(bytes.equals(await readFile(join(pdfjs, directory, name))), `${slot}/${name} 字节不一致`);
    }
  }
  // PDF.js 3.11.174 随包附带 168 个 .bcmap。目录的第 169 个文件是 LICENSE。
  assert.deepEqual(inventories.map(([, , files]) => files.size), [77, 91, 14]);
  console.log(`PASS 资源往返 168/168 CMap、14/14 字体、0 个许可文件。Worker ${workerBytes} B，SHA-256 ${sha256(worker)}`);
}

async function makeEmbeddedFontPdf(font) {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const fontFile = context.register(context.flateStream(font, { Length1: font.length }));
  const fontDescriptor = context.register(context.obj({
    Type: "FontDescriptor", FontName: "LiberationSans", FontFile2: fontFile,
    Flags: 32, FontBBox: [-544, -303, 1302, 980], ItalicAngle: 0,
    Ascent: 905, Descent: -212, CapHeight: 688, StemV: 80,
  }));
  const fontRef = context.register(context.obj({
    Type: "Font", Subtype: "TrueType", BaseFont: "LiberationSans", Encoding: "WinAnsiEncoding",
    FontDescriptor: fontDescriptor, FirstChar: 32, LastChar: 126, Widths: Array(95).fill(550),
  }));
  const page = pdf.addPage([360, 150]);
  const key = PDFName.of("F1");
  page.node.setFontDictionary(key, fontRef);
  page.pushOperators(beginText(), setFontAndSize(key, 18), moveText(24, 90),
    showText(PDFHexString.of(Buffer.from(sampleText).toString("hex"))), endText());
  return pdf.save();
}

// 仅在验收服务器返回的 Worker 源码中插入观测探针。
function instrumentWorker({ code, legacy }) {
  return `(function (decode, NativeDecompressionStream) {
    const lengths = ${JSON.stringify(slotLengths)};
    const decodes = { cmapZh: 0, cmapOther: 0, fonts: 0 };
    let nativeGunzips = 0;
    const atob = base64 => {
      const slot = Object.keys(lengths).find(slot => lengths[slot] === base64.length);
      if (slot) decodes[slot]++;
      return decode(base64);
    };
    const DecompressionStream = ${legacy} ? undefined : class extends NativeDecompressionStream {
      constructor(format) {
        super(format);
        if (format === "gzip") nativeGunzips++;
      }
    };
    ${code}
    async function inspectAssets(url) {
      async function inspectAsset() {
        const response = await self.fetch(url);
        if (!response.ok) throw new Error("Worker 资源读取失败 " + url);
        const bytes = await response.arrayBuffer();
        const hash = await crypto.subtle.digest("SHA-256", bytes);
        return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
      }
      const hashes = url ? await Promise.all([inspectAsset(), inspectAsset()]) : [];
      if (url) hashes.push(await inspectAsset());
      return { decodes: { ...decodes }, nativeGunzips, hashes };
    }
    if (typeof document === "undefined") {
      self.addEventListener("message", async event => {
        if (event.data?.type !== "inspect-offline-assets") return;
        const [port] = event.ports;
        try { port.postMessage(await inspectAssets(event.data.url)); }
        catch (error) { port.postMessage({ error: error.stack }); }
        finally { port.close(); }
      });
    } else {
      globalThis.attachOfflineAssetProbe(inspectAssets);
    }
  })(atob, DecompressionStream);`;
}

async function runPdfProbe(registerPdfWorkerApp, loadPdf, urls) {
  const hostFetch = window.fetch;
  const hostHandler = window.pdfjsWorker;
  const violations = [];
  window.addEventListener("securitypolicyviolation", event => violations.push(event.effectiveDirective));
  let nativeWorker;
  let isolatedProbe;
  let readyWorkers = 0;
  window.attachOfflineAssetProbe = probe => { isolatedProbe = probe; };
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(...args) {
      super(...args);
      nativeWorker = this;
      this.addEventListener("message", event => {
        if (event.data?.action === "ready") readyWorkers++;
      });
    }
  };
  const [workerResponse, pdfResponse] = await Promise.all([fetch("/pdf.worker.js" + location.search), fetch("/embedded.pdf")]);
  const code = await workerResponse.text();
  registerPdfWorkerApp({ vault: { configDir: ".obsidian", adapter: { read: async () => code } } });
  const pdf = await loadPdf(await pdfResponse.arrayBuffer());
  try {
    const page = await pdf.getPage(1);
    const text = (await page.getTextContent()).items.map(item => item.str).join("");
    const viewport = page.getViewport({ scale: 1 });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const canvasContext = canvas.getContext("2d");
    await page.render({ canvasContext, viewport }).promise;
    const pixels = canvasContext.getImageData(0, 0, canvas.width, canvas.height).data;
    const hasInk = pixels.some((red, i) => i % 4 === 0 && red < 128 && pixels[i + 3] === 255);
    const inspect = isolatedProbe ?? (url => new Promise((resolve, reject) => {
      const { port1, port2 } = new MessageChannel();
      const timer = setTimeout(() => {
        port1.close();
        reject(new Error("Worker 资产探针超时"));
      }, 5000);
      port1.onmessage = ({ data }) => {
        clearTimeout(timer);
        port1.close();
        if (data.error) reject(new Error(data.error));
        else resolve(data);
      };
      nativeWorker.postMessage({ type: "inspect-offline-assets", url }, [port2]);
    }));
    const initial = await inspect();
    const assets = [];
    for (const url of urls) assets.push(await inspect(url));
    return {
      text, hasInk, initial, assets, readyWorkers, violations, isolated: Boolean(isolatedProbe),
      hostGlobalsIntact: window.fetch === hostFetch && window.pdfjsWorker === hostHandler,
    };
  } finally {
    await pdf.destroy();
  }
}

await assertInventory();
const upstreamSamples = await Promise.all(samples.map(({ directory, name }) => readFile(join(pdfjs, directory, name))));
const urls = samples.map(({ directory, name }) => `ms-local://${directory === "cmaps" ? "cmaps" : "fonts"}/${name}`);
const testPdf = await makeEmbeddedFontPdf(upstreamSamples[2]);
const { outputFiles: [fixture] } = await build({
  stdin: {
    contents: `
      import { registerPdfWorkerApp, loadPdf } from "./src/pdf/pdfjs";
      (${runPdfProbe})(registerPdfWorkerApp, loadPdf, ${JSON.stringify(urls)})
        .then(result => { window.report = result; }, error => { window.report = { error: error.stack }; });
    `,
    resolveDir: fileURLToPath(root),
  },
  bundle: true,
  write: false,
});
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  switch (url.pathname) {
    case "/pdf.worker.js":
      res.writeHead(200, { "Content-Type": "text/javascript" });
      res.end(instrumentWorker({ code: worker, legacy: url.searchParams.has("legacy") }));
      break;
    case "/fixture.js":
      res.writeHead(200, { "Content-Type": "text/javascript" });
      res.end(fixture.contents);
      break;
    case "/embedded.pdf":
      res.writeHead(200, { "Content-Type": "application/pdf" });
      res.end(testPdf);
      break;
    default:
      if (url.pathname === "/blocked") {
        res.setHeader("Content-Security-Policy", "script-src 'self' 'unsafe-eval'; worker-src 'none'");
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end('<!doctype html><meta charset="utf-8"><script src="/fixture.js" defer></script>');
  }
});

const browser = (...args) => runBrowser(`pdf-worker-lazy-assets-${process.pid}`, ...args);
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const blocked of [false, true]) {
    for (const legacy of [false, true]) {
      await browser("open", `${origin}/${blocked ? "blocked" : "native"}${legacy ? "?legacy" : ""}`);
      await browser("wait", "--fn", "Boolean(window.report)");
      const result = JSON.parse((await browser("eval", "window.report")).stdout);
      assert.ok(!result.error, result.error);
      assert.equal(result.text, sampleText);
      assert.ok(result.hasInk, "内嵌字体 PDF 未绘制正文");
      assert.ok(result.hostGlobalsIntact);
      assert.equal(result.readyWorkers, blocked ? 0 : 1);
      assert.equal(result.isolated, blocked);
      assert.equal(result.violations.includes("worker-src"), blocked);

      const decodes = { cmapZh: 0, cmapOther: 0, fonts: 0 };
      assert.deepEqual(result.initial, { decodes, nativeGunzips: 0, hashes: [] });
      for (const [i, { slot }] of samples.entries()) {
        decodes[slot] = 1;
        const hash = sha256(upstreamSamples[i]);
        assert.deepEqual(result.assets[i], { decodes, nativeGunzips: legacy ? 0 : i + 1, hashes: [hash, hash, hash] });
      }
      console.log(`PASS ${blocked ? "CSP 隔离" : "原生 Worker"} / ${legacy ? "fflate" : "DecompressionStream"}: ${JSON.stringify(result)}`);
    }
  }
} finally {
  await browser("close").catch(() => {});
  server.close();
}
