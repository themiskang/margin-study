/**
 * [INPUT]: 读取图片 data URL 和库内二进制存储适配器。
 * [OUTPUT]: 检测并外置超过 8 KiB 的图片，按 SHA-256 校验后替换引用。
 * [POS]: 主数据和批注侧车共用媒体目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sha256Hex } from "../utils/sha256";

const directory = "_marginstudy-media";
const limit = 8 * 1024;
const extensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif", "image/svg+xml": "svg", "image/bmp": "bmp", "image/x-icon": "ico", "image/tiff": "tiff" };

type Adapter = { exists(path: string): Promise<boolean>; mkdir(path: string): Promise<void>; writeBinary(path: string, data: ArrayBuffer): Promise<void>; readBinary(path: string): Promise<ArrayBuffer> };
type Slot = { object: any; key: string | number };

function slots(data: any): Slot[] {
  const result: Slot[] = [];
  const add = (object: any, key: string | number) => { if (object && typeof object[key] === "string" && /^data:/i.test(object[key])) result.push({ object, key }); };
  const visitCard = (card: any) => {
    if (!card || typeof card !== "object") return;
    add(card, "image");
    for (let index = 0; index < (card.images?.length ?? 0); index++) add(card.images, index);
    for (const key of ["commentMedia", "extendMedia", "excerptBlocks", "sources"]) for (const item of card[key] ?? []) add(item, "image");
    for (const item of card.commentMedia ?? []) {
      if (item.snapshot) add(item.snapshot, "image");
      for (const part of item.parts ?? []) add(part, "image");
    }
    for (const child of card.mergedCards ?? []) visitCard(child);
  };
  for (const card of data.cards ?? []) visitCard(card);
  for (const node of data.nodes ?? []) add(node, "image");
  for (const ann of data.annotations ?? []) {
    visitCard(ann);
    add(ann.overlay, "image");
  }
  return result;
}

function oversizedImage(source: string): { extension: string; payload: string; base64: boolean } | undefined {
  if (source.length <= limit) return;
  const match = /^data:(image\/[^;,]+)((?:;[^,]*)?),(.*)$/is.exec(source);
  if (!match) return;
  const mime = match[1].toLowerCase();
  const extension = extensions[mime] ?? (/^image\/[a-z0-9]+$/.test(mime) ? mime.slice(6) : undefined);
  if (!extension) return;
  const base64 = /;base64(?:;|$)/i.test(match[2]);
  let payload = match[3];
  if (base64) {
    payload = payload.replace(/[\t\n\f\r ]/g, "");
    const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
    const remainder = payload.length % 4;
    if (remainder === 1 || (padding && remainder) || !/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) return;
    if (Math.floor((payload.length - padding) * 3 / 4) <= limit) return;
  } else {
    payload = payload.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    if (payload.length <= limit || /[^\x00-\xff]/.test(payload)) return;
  }
  return { extension, payload, base64 };
}

export function hasInlineMedia(data: any): boolean {
  return slots(data).some(({ object, key }) => oversizedImage(object[key]) !== undefined);
}

export async function externalizeMedia(data: any, adapter: Adapter): Promise<{ count: number; bytes: number; elapsedMs: number; replacements: Map<string, string> }> {
  const started = Date.now(), replacements = new Map<string, string>(), failed = new Set<string>();
  let count = 0, bytes = 0;
  for (const { object, key } of slots(data)) {
    const source = object[key] as string;
    if (replacements.has(source)) { object[key] = replacements.get(source)!; count++; continue; }
    if (failed.has(source)) continue;
    try {
      const image = oversizedImage(source);
      if (!image) continue;
      const { extension, payload, base64 } = image;
      const binary = Uint8Array.from(base64 ? atob(payload) : payload, char => char.charCodeAt(0));
      if (binary.byteLength <= limit) continue;
      const hash = sha256Hex(binary), path = `${directory}/${hash}.${extension}`;
      if (!await adapter.exists(directory)) await adapter.mkdir(directory);
      let written = await adapter.exists(path) ? await adapter.readBinary(path) : null;
      if (!written || written.byteLength !== binary.byteLength || sha256Hex(written) !== hash) {
        await adapter.writeBinary(path, binary.buffer as ArrayBuffer);
        written = await adapter.readBinary(path);
      }
      if (written.byteLength !== binary.byteLength || sha256Hex(written) !== hash) throw new Error("媒体文件校验失败");
      replacements.set(source, path);
      object[key] = path;
      count++; bytes += binary.byteLength;
    } catch (error) {
      failed.add(source);
      console.error("MarginStudy: 图片外置失败，保留原数据", error);
    }
  }
  return { count, bytes, elapsedMs: Date.now() - started, replacements };
}

export function applyMediaReplacements(data: any, replacements: Map<string, string>): void {
  for (const { object, key } of slots(data)) {
    const path = replacements.get(object[key]);
    if (path) object[key] = path;
  }
}
