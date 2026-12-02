/**
 * [INPUT]: 使用合成库、Store 与学习集导入导出入口。
 * [OUTPUT]: 验证图片外置阈值、写盘次数、心跳保留和跨库图片完整性。
 * [POS]: 在公开门禁复现库体积膨胀和媒体迁移。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const window = {};
const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL("../../", import.meta.url)),
    contents: `
      export { Store } from "./src/model/store";
      export { nodeContent } from "./src/study/nodeContent";
      export { exportStudySet } from "./src/export/studySetExport";
      export { importStudySetPackage, readStudySetPackage } from "./src/export/studySetImport";
      export { TFile } from "obsidian";
    `,
  },
  bundle: true, platform: "node", format: "cjs", write: false,
  plugins: [{
    name: "synthetic-obsidian",
    setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: `
        export class TFile {
          constructor(path) { this.path = path; this.extension = path.split(".").at(-1); }
        }
        export class App {}
        export class Component {}
        export class Notice {}
        export const MarkdownRenderer = {};
      ` }));
    },
  }],
});
const module = { exports: {} };
compileFunction(bundle.outputFiles[0].text, ["module", "require", "window"])(module, require, window);
const { Store, nodeContent, exportStudySet, importStudySetPackage, readStudySetPackage, TFile } = module.exports;

const pluginDir = ".obsidian/plugins/margin-study";
const mainPath = pluginDir + "/data.json";
const docPath = "区域摘录.pdf";
const sidecarPath = docPath + ".mstudy.json";
const createdAt = "2026-12-02T00:00:00.000Z";
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAAQABABAREA/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAA/ALgA/9k=", "base64");
function imageOfSize(size) {
  // 用 JPEG 注释段填充，保留可解码的原始图像。
  const comment = Buffer.alloc(size - jpeg.length, 42);
  comment.writeUInt16BE(0xfffe);
  comment.writeUInt16BE(comment.length - 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), comment, jpeg.subarray(2)]);
}
const imageBytes = imageOfSize(41_800);
const asDataUrl = bytes => "data:image/jpeg;base64," + bytes.toString("base64");
const inline = asDataUrl(imageBytes);
const mediaPath = "_marginstudy-media/" + sha256(imageBytes) + ".jpg";
const documentBytes = Buffer.from("%PDF-1.4 synthetic source\n%%EOF\n");
const event = (kind, sequence) => ({
  id: `${kind}-${sequence}`, kind, at: new Date(Date.parse(createdAt) + sequence * 1000).toISOString(),
  objectIds: [`object-${sequence}`], detail: `合成验收记录 ${sequence}`,
});
const oldHeartbeats = Array.from({ length: 207 }, (_, index) => event(index % 2 ? "saved" : "pending", index));

function vaultFixture(main = {}, entries = []) {
  const files = new Map(entries);
  const folders = new Set([pluginDir]);
  const writes = [];
  const read = path => {
    assert.ok(files.has(path), `Missing fixture file: ${path}`);
    return files.get(path);
  };
  const write = (path, content) => {
    writes.push(path);
    files.set(path, Buffer.from(content));
  };
  const file = path => files.has(path) ? new TFile(path) : null;
  files.set(mainPath, Buffer.from(JSON.stringify({ schemaVersion: 3, ...main })));
  const adapter = {
    exists: async path => files.has(path) || folders.has(path),
    mkdir: async path => { writes.push(path); folders.add(path); },
    list: async path => ({
      files: [...files.keys()].filter(name => dirname(name) === path),
      folders: [...folders].filter(name => dirname(name) === path),
    }),
    read: async path => read(path).toString("utf8"),
    readBinary: async path => Uint8Array.from(read(path)).buffer,
    write: async (path, content) => write(path, content),
    writeBinary: async (path, bytes) => write(path, bytes),
    process: async (path, change) => write(path, change(read(path).toString("utf8"))),
    remove: async path => { writes.push(path); files.delete(path); },
    rename: async (from, to) => { write(to, read(from)); files.delete(from); },
    stat: async path => files.has(path) ? { type: "file", size: read(path).length, mtime: 1 } : null,
  };
  const vault = {
    adapter, getAbstractFileByPath: file,
    getFiles: () => [...files.keys()].filter(path => path.endsWith(".pdf")).map(file),
    createBinary: async (path, bytes) => { write(path, bytes); return file(path); },
    delete: async ({ path }) => adapter.remove(path),
  };
  const host = {
    app: { vault }, manifest: { dir: pluginDir },
    loadData: async () => JSON.parse(read(mainPath)),
  };
  return { host, files, read, writes };
}

async function openLibrary(fixture, path) {
  const store = new Store(fixture.host);
  await store.load();
  await store.backfillDocumentFingerprints();
  await store.recoverMissingDocuments();
  if (path) await store.loadAnnotations(path);
  await store.flush();
  return store;
}

const cards = Array.from({ length: 14 }, (_, index) => ({
  id: `card-${index}`, docPath, page: 1, type: index === 0 ? "region" : "highlight",
  title: `摘录 ${index + 1}`, front: "区域摘录和复习笔记。".repeat(22),
  back: "复习备注。".repeat(12), tags: ["示例"], links: [], createdAt,
  ...(index === 0 ? { image: inline, anchorAnnId: "region-0" } : {}),
}));
const nodes = Array.from({ length: 16 }, (_, index) => ({
  id: `node-${index}`, cardId: cards[index]?.id, canvasId: "canvas",
  parentId: index ? `node-${Math.floor((index - 1) / 2)}` : null,
  title: `节点 ${index + 1}`, x: 80 * index, y: 40 * index, order: index % 2,
  ...(index === 0 ? { image: inline } : {}),
}));
const annotations = Array.from({ length: 14 }, (_, index) => ({
  id: `region-${index}`, cardId: cards[index].id, docPath, page: 1, type: cards[index].type,
  rects: [{ x: 10, y: 60 + index * 12, w: 200, h: 10 }], text: cards[index].front,
  createdAt, color: "#ffd84d", ...(index === 0 ? { image: inline } : {}),
}));
const legacy = vaultFixture({
  activeStudySetId: "set", activeCanvasId: "canvas", cards, nodes, localEvents: oldHeartbeats,
  studySets: [{ id: "set", name: "区域摘录示例", docPaths: [docPath], createdAt }],
  canvases: [{ id: "canvas", studySetId: "set", name: "主脑图" }],
  documents: [{ id: "pdf", path: docPath, kind: "pdf", createdAt, sha256: sha256(documentBytes), byteSize: documentBytes.length }],
}, [[docPath, documentBytes], [sidecarPath, Buffer.from(JSON.stringify({ schemaVersion: 2, annotations }))]]);

const before = { dataBytes: legacy.read(mainPath).length, sidecarBytes: legacy.read(sidecarPath).length };
let source = await openLibrary(legacy, docPath);
assert.deepEqual([...legacy.files.keys()].filter(path => path.startsWith("_marginstudy-media/")), [mediaPath]);
assert.equal(legacy.writes.filter(path => path === mediaPath).length, 1);
assert.deepEqual(legacy.read(mediaPath), imageBytes);
assert.equal((await source.loadAnnotations(docPath))[0].image, mediaPath);
assert.equal(source.getCard("card-0").image, mediaPath);
assert.equal(source.getNode("node-0").image, undefined);
assert.deepEqual(nodeContent(source, source.getNode("node-0")).images, [mediaPath]);
const main = legacy.read(mainPath), sidecar = legacy.read(sidecarPath);
assert.ok(main.length <= 25_000, `data.json: ${main.length} bytes`);
assert.ok(sidecar.length <= 26_000, `.mstudy.json: ${sidecar.length} bytes`);
assert.doesNotMatch(main.toString() + sidecar.toString(), /data:image\//i);
legacy.writes.length = 0;
source = await openLibrary(legacy, docPath);
assert.deepEqual(legacy.writes, []);
assert.deepEqual(legacy.read(mainPath), main);
assert.deepEqual(legacy.read(sidecarPath), sidecar);
console.log("PASS A", JSON.stringify({
  before, dataBytes: main.length, sidecarBytes: sidecar.length,
  cards: source.cards.length, nodes: source.nodes.length, mediaPath,
  imageBytes: imageBytes.length, base64Bytes: imageBytes.toString("base64").length, restartWrites: legacy.writes.length,
}));

const boundary = vaultFixture({
  cards: [8_191, 8_192].map((size, index) => ({ ...cards[index], image: asDataUrl(imageOfSize(size)) })),
}, [[sidecarPath, Buffer.from(JSON.stringify({ annotations: [{ ...annotations[0], image: asDataUrl(imageOfSize(8_192)) }] }))]]);
const atLimit = await openLibrary(boundary, docPath);
assert.deepEqual(boundary.writes, []);
assert.equal(atLimit.cards[1].image, asDataUrl(imageOfSize(8_192)));
const aboveLimit = imageOfSize(8_193), aboveLimitPath = "_marginstudy-media/" + sha256(aboveLimit) + ".jpg";
const oldSidecarOnly = vaultFixture({}, [[sidecarPath, Buffer.from(JSON.stringify({ annotations: [{ ...annotations[0], image: asDataUrl(aboveLimit) }] }))]]);
await openLibrary(oldSidecarOnly);
assert.deepEqual(oldSidecarOnly.writes, []);
const migratedSidecar = await openLibrary(oldSidecarOnly, docPath);
assert.deepEqual(oldSidecarOnly.read(aboveLimitPath), aboveLimit);
assert.equal((await migratedSidecar.loadAnnotations(docPath))[0].image, aboveLimitPath);
oldSidecarOnly.writes.length = 0;
await openLibrary(oldSidecarOnly, docPath);
assert.deepEqual(oldSidecarOnly.writes, []);
console.log("PASS A boundary", JSON.stringify({ inlineThrough: 8_192, externalizedFrom: 8_193, restartWrites: 0 }));

const auditKinds = ["conflict-detected", "file-missing", "conflict-merged", "external-applied", "loaded", "restored", "object-deleted", "backup"];
const audit = Array.from({ length: 520 }, (_, index) => event(auditKinds[index % auditKinds.length], index));
const activityFixture = vaultFixture({ localEvents: [...audit, ...oldHeartbeats] });
const active = await openLibrary(activityFixture);
assert.deepEqual(activityFixture.writes, []);
for (let index = 0; index < 60; index++) {
  active.save();
  await active.flush();
}
const { localEvents } = JSON.parse(activityFixture.read(mainPath));
const counts = Object.fromEntries(["pending", "saved"].map(kind => [kind, localEvents.filter(item => item.kind === kind).length]));
assert.deepEqual(counts, { pending: 10, saved: 10 });
assert.equal(localEvents.some(item => oldHeartbeats.some(old => old.id === item.id)), false);
const retainedAudit = localEvents.filter(item => audit.some(original => original.id === item.id));
assert.deepEqual(retainedAudit, audit);
assert.deepEqual(active.getLocalEvents(), localEvents);
console.log("PASS B", JSON.stringify({ saves: 60, ...counts, auditBefore: audit.length, auditAfter: retainedAudit.length }));

// 正常建节点和编辑节点都保留卡片图片引用及自由节点的本地图片。
const smallImage = asDataUrl(imageOfSize(512));
const independent = vaultFixture({ cards: [{ ...cards[0], docPath: "", image: smallImage }] });
const editing = await openLibrary(independent);
editing.addNode({ ...nodes[0], image: smallImage });
assert.equal(editing.getNode("node-0").image, undefined);
editing.updateNode("node-0", { image: smallImage });
assert.equal(editing.getNode("node-0").image, undefined);
assert.deepEqual(nodeContent(editing, editing.getNode("node-0")).images, [smallImage]);
editing.addNode({ ...nodes[14], image: smallImage, parentId: null });
editing.removeCard("card-0");
await editing.flush();
const edited = await openLibrary(independent);
assert.equal(edited.getNode("node-0").cardId, undefined);
for (const node of edited.nodes) assert.equal(node.image, smallImage);

source.updateNode("node-14", { image: mediaPath });
await source.flush();
const output = "区域摘录验收.marginstudy-set.zip";
const archiveFiles = new Map();
window.require = name => {
  if (name === "@electron/remote") return { dialog: { showSaveDialog: async () => ({ filePath: output }) } };
  if (name === "path") return { dirname, join };
  if (name === "fs") return { promises: {
    writeFile: async (path, bytes) => { archiveFiles.set(path, Buffer.from(bytes)); },
    link: async (from, to) => { archiveFiles.set(to, archiveFiles.get(from)); },
    unlink: async path => { archiveFiles.delete(path); },
  } };
  throw new Error(`Unexpected export module: ${name}`);
};
assert.equal(await exportStudySet({ app: legacy.host.app, store: source }, { history: "none" }), output);
const zip = Uint8Array.from(archiveFiles.get(output)).buffer;
const archive = await readStudySetPackage(zip);
assert.deepEqual([...archive.files.keys()].filter(path => path.startsWith("_marginstudy-media/")), [mediaPath]);
assert.deepEqual(Buffer.from(archive.files.get(mediaPath)), imageBytes);

const target = vaultFixture();
assert.equal(await target.host.app.vault.adapter.exists("_marginstudy-media"), false);
const targetStore = await openLibrary(target);
const imported = await importStudySetPackage({ app: target.host.app, store: targetStore }, zip);
assert.deepEqual([imported.cards, imported.nodes, imported.annotations], [14, 16, 14]);
target.writes.length = 0;
const restored = await openLibrary(target, docPath);
assert.deepEqual(target.writes, []);
const importedCard = restored.cards.find(card => card.title === cards[0].title);
const linkedNode = restored.nodes.find(node => node.cardId === importedCard.id);
const freeNode = restored.nodes.find(node => node.title === nodes[14].title);
const bytesAt = path => target.read(path);
assert.equal(linkedNode.image, undefined);
assert.deepEqual(bytesAt(importedCard.image), imageBytes);
assert.deepEqual(bytesAt(nodeContent(restored, linkedNode).images[0]), imageBytes);
assert.deepEqual(bytesAt(nodeContent(restored, freeNode).images[0]), imageBytes);
assert.deepEqual(bytesAt((await restored.loadAnnotations(docPath))[0].image), imageBytes);
const copiedCardId = restored.cloneCard(importedCard.id).id;
restored.removeCard(importedCard.id);
await restored.flush();
const reopened = await openLibrary(target, docPath);
assert.deepEqual(bytesAt(reopened.getCard(copiedCardId).image), imageBytes);
const detached = reopened.getNode(linkedNode.id);
assert.equal(reopened.getCard(importedCard.id), undefined);
assert.equal(detached.cardId, undefined);
assert.deepEqual(bytesAt(detached.image), imageBytes);
assert.deepEqual(bytesAt(nodeContent(reopened, detached).images[0]), imageBytes);
console.log("PASS C", JSON.stringify({
  packageBytes: zip.byteLength, importedImageBytes: bytesAt(detached.image).length,
  archivedMedia: 1, cardImage: true, linkedNodeImage: true, freeNodeImage: true, annotationImage: true,
  independentCardImage: true, detachedNodeImage: true, importedRestartWrites: 0,
}));
