/**
 * [INPUT]: 固定版本 pdfjs-dist 的 Worker、CMap、标准字体与 fflate。
 * [OUTPUT]: 生成 src/pdf/cmaps.json，内含版本、压缩 Worker、三个资源槽与 gzip 回退代码。
 * [POS]: 生成插件随 main.js 发布的离线 PDF 载荷。Worker 按槽读取资源索引。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { buildSync } from "esbuild";

const require = createRequire(import.meta.url);
const pkgDir = dirname(require.resolve("pdfjs-dist/package.json"));
const cmapZhPattern = /^(?:Adobe-(?:GB1|CNS1)|(?:Uni)?(?:GB|CNS)|B5|ETen|ETHK|HK|Identity)/;
const cmapsDir = join(pkgDir, "cmaps");
const fontsDir = join(pkgDir, "standard_fonts");
const cmaps = assetNames(cmapsDir, /\.bcmap$/);
const fonts = assetNames(fontsDir, /\.(?:ttf|otf|pfb|woff2?)$/);
const cmapZh = cmaps.filter(name => cmapZhPattern.test(name));
const cmapOther = cmaps.filter(name => !cmapZhPattern.test(name));
const { outputFiles: [fallback] } = buildSync({
  stdin: { contents: 'export { gunzipSync } from "fflate";', resolveDir: fileURLToPath(new URL("../../", import.meta.url)) },
  bundle: true,
  format: "iife",
  globalName: "gzip",
  minify: true,
  write: false,
});

function assetNames(dir, extension) {
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && extension.test(entry.name))
    .map(entry => entry.name)
    .sort();
}

function pack(dir, names) {
  const records = [];
  for (const name of names) {
    const filename = Buffer.from(name, "utf8");
    const data = readFileSync(join(dir, name));
    // 每条记录依次存放文件名字节数、文件字节数（小端）、文件名和文件内容。
    const lengths = Buffer.alloc(5);
    lengths.writeUInt8(filename.length, 0);
    lengths.writeUInt32LE(data.length, 1);
    records.push(lengths, filename, data);
  }
  return gzipSync(Buffer.concat(records), { level: 9 }).toString("base64");
}

const output = new URL("../../src/pdf/cmaps.json", import.meta.url);
writeFileSync(output, JSON.stringify({
  cmapZhPattern: cmapZhPattern.source,
  cmapZh: pack(cmapsDir, cmapZh),
  cmapOther: pack(cmapsDir, cmapOther),
  fonts: pack(fontsDir, fonts),
  workerCodeGz: gzipSync(readFileSync(join(pkgDir, "build", "pdf.worker.min.js")), { level: 9 }).toString("base64"),
  gzipFallback: fallback.text,
  workerVersion: require("pdfjs-dist/package.json").version,
}));
console.log(`Generated cmaps.json: ${cmapZh.length} Chinese CMaps, ${cmapOther.length} other CMaps, ${fonts.length} standard fonts.`);
