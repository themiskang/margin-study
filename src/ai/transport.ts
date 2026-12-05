/**
 * [INPUT]: 依赖 AI 请求契约。桌面流式请求按协议加载 Node HTTP 模块。
 * [OUTPUT]: 提供端点校验、HTTP 429 退避和 SSE 解析。
 * [POS]: 桌面传输与 SSE 共享上游错误分类和密钥脱敏。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type * as http from "http";
import { AiError } from "./contracts";
import type { ChatTransport, CompletionBody, CompletionResult, StreamOptions, ToolCall } from "./contracts";

const DEFAULT_RETRY_DELAYS_MS = [1000, 2500];
const ERROR_BODY_LIMIT = 8 * 1024;
const ERROR_BODY_TIMEOUT_MS = 1000;
const CODING_PLAN_HINT = "（如使用 Coding Plan 等套餐，请核对专属 Base URL 与对应密钥）";
const BALANCE_REASON = "账户余额不足或无可用资源包" + CODING_PLAN_HINT;
const FREQUENCY_REASON = "触发请求频率限制，请稍后重试";
const LOAD_REASON = "服务或模型当前负载过高，请稍后再试";
const MODEL_REASON = "模型不存在或当前密钥无权访问";
const UPSTREAM_REASONS = new Map([
  ["1113", BALANCE_REASON], ["insufficient_quota", BALANCE_REASON],
  ["billing_not_active", "账户计费未启用" + CODING_PLAN_HINT],
  ["account_deactivated", "账户已停用" + CODING_PLAN_HINT],
  ["1302", FREQUENCY_REASON], ["rate_limit_exceeded", FREQUENCY_REASON],
  ["1303", "触发并发数限制，请稍后重试"],
  ["1305", LOAD_REASON], ["overloaded", LOAD_REASON], ["server_overloaded", LOAD_REASON],
  ["1211", MODEL_REASON], ["model_not_found", MODEL_REASON],
]);
const TERMINAL_RATE_LIMIT_CODES = new Set(["1113", "insufficient_quota", "billing_not_active", "account_deactivated"]);
const SHORT_CODE = /^[A-Za-z0-9_.-]{1,40}$/;
const HTTP_DATE = /^(?:[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT|[A-Z][a-z]+, \d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}:\d{2} GMT|[A-Z][a-z]{2} [A-Z][a-z]{2} (?: \d|\d{2}) \d{2}:\d{2}:\d{2} \d{4})$/;

function parseRetryAfter(value?: string): number | undefined {
  const raw = value?.trim();
  if (!raw) return;
  let delay: number;
  if (/^\d+$/.test(raw)) {
    delay = Number(raw) * 1000;
  } else {
    if (!HTTP_DATE.test(raw)) return;
    const date = new Date(raw.endsWith(" GMT") ? raw : raw + " GMT");
    const comma = raw.indexOf(",");
    const dayOffset = comma === -1 ? 8 : comma + 2;
    // Date.parse 会忽略错误的星期并把不存在的日期滚到下个月。
    if (date.getUTCDate() !== Number(raw.slice(dayOffset, dayOffset + 2)) || !date.toUTCString().startsWith(raw.slice(0, 3))) return;
    delay = date.getTime() - Date.now();
  }
  return Math.min(5000, Math.max(200, delay));
}

export function containsApiKey(text: string, apiKey: string): boolean {
  if (!apiKey) return false;
  if (text.includes(apiKey)) return true;
  try {
    const encoded = encodeURIComponent(apiKey);
    return encoded !== apiKey && text.replace(/%[\da-f]{2}/gi, match => match.toUpperCase()).includes(encoded);
  } catch {
    // 孤立的 UTF-16 代理项没有合法的 URL 编码。原值已检查。
    return false;
  }
}

function safeSummary(message: string, apiKey: string): string {
  const unsafe = (text: string) => /\bbearer\s/i.test(text) || apiKey.length >= 4 && containsApiKey(text, apiKey);
  if (unsafe(message)) return "";
  const cleaned = message.replace(/<[^<>]*>/g, "").replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/ +/g, " ").trim();
  // 清理标签或控制字符可能把被拆开的密钥重新拼接起来。
  if (unsafe(cleaned)) return "";
  return cleaned.slice(0, 120);
}

function isShortCode(value: unknown): value is string | number {
  return (typeof value === "string" || typeof value === "number" && Number.isSafeInteger(value)) && SHORT_CODE.test(String(value));
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function upstreamError(kind: "http" | "provider", payload: unknown, apiKey: string, status?: number, retryAfterMs?: number): AiError {
  const top = record(payload);
  const nested = record(top?.error);
  const codes = [nested?.code, nested?.type, top?.code].filter(isShortCode).map(String);
  const terminalCode = codes.find(code => TERMINAL_RATE_LIMIT_CODES.has(code.toLowerCase()));
  const mappedCode = terminalCode ?? codes.find(code => UPSTREAM_REASONS.has(code.toLowerCase()));
  const upstreamCode = [mappedCode, ...codes].find(code => code && !containsApiKey(code, apiKey) && !apiKey.includes(code));
  const upstreamStatus = status ?? nested?.status ?? top?.status;
  const authFailure = upstreamStatus === 401 || upstreamStatus === 403 || upstreamStatus === "401" || upstreamStatus === "403";
  const reason = mappedCode && UPSTREAM_REASONS.get(mappedCode.toLowerCase());
  const rawMessage = [nested?.message, top?.error, top?.msg, top?.message].find(value => typeof value === "string");
  const summary = !authFailure && !reason && typeof rawMessage === "string" ? safeSummary(rawMessage, apiKey) : "";
  const fallback = status === 429 ? "触发服务限流，请稍后重试"
    : kind === "http" ? "请检查地址、模型和密钥" : "请检查模型和额度";
  const description = authFailure ? "鉴权失败，请核对 API Key 和访问权限" : reason || summary || fallback;
  const prefix = kind === "http" ? `AI 服务返回 HTTP ${status}` : "AI 服务报告请求失败";
  return new AiError(kind, `${prefix}${upstreamCode ? `（${upstreamCode}）` : ""}，${description}。`, {
    status, upstreamCode, retryable: status === 429 && !terminalCode, retryAfterMs,
  });
}

async function readErrorBody(response: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  const complete = await new Promise<boolean>(resolve => {
    const finish = (complete: boolean) => {
      clearTimeout(timer);
      response.off("data", onData).off("end", onEnd).off("close", onClose).off("error", onClose);
      response.resume();
      resolve(complete);
    };
    const onData = (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > ERROR_BODY_LIMIT) finish(false);
      else chunks.push(chunk);
    };
    const onEnd = () => finish(true);
    const onClose = () => finish(false);
    const timer = setTimeout(onClose, ERROR_BODY_TIMEOUT_MS);
    response.once("end", onEnd).once("close", onClose).once("error", onClose).on("data", onData);
  });
  if (!complete) return;
  try { return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8")); } catch { return undefined; }
}

interface RateLimitOptions {
  maxRateLimitRetries?: number;
  retryDelaysMs?: readonly number[];
  sleep?: (delayMs: number, signal?: AbortSignal) => Promise<void>;
}

function abortedError(): AiError {
  return new AiError("aborted", "已停止生成。");
}

async function waitForRetry(delayMs: number, signal?: AbortSignal, sleep?: RateLimitOptions["sleep"]): Promise<void> {
  if (signal?.aborted) throw abortedError();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      abort = () => reject(abortedError());
      signal?.addEventListener("abort", abort, { once: true });
      if (sleep) sleep(delayMs, signal).then(resolve, reject);
      else timer = setTimeout(resolve, delayMs);
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
  }
}

export function validateEndpoint(value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new AiError("endpoint", "请填写完整的 Chat Completions 地址。" ); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash
    || !url.pathname.replace(/\/$/, "").endsWith("/chat/completions")) {
    throw new AiError("endpoint", "地址须为 http(s) 的完整 /chat/completions 端点，密钥请填写在独立输入框。" );
  }
  if ([...url.searchParams.keys()].some(key => /key|token|secret|authorization/i.test(key))) {
    throw new AiError("endpoint", "请将密钥从地址移至 API Key 输入框。" );
  }
  return url.href;
}

/** Desktop Node transport avoids renderer CORS and never follows credential-bearing redirects. */
export class DesktopChatTransport implements ChatTransport {
  constructor(private readonly rateLimit: RateLimitOptions = {}) {}

  async *stream(endpoint: string, apiKey: string, body: CompletionBody, signal?: AbortSignal, options?: StreamOptions): AsyncIterable<Uint8Array> {
    if (signal?.aborted) throw abortedError();
    const url = new URL(validateEndpoint(endpoint));
    let transport: typeof http | typeof import("https");
    try {
      transport = url.protocol === "https:" ? require("https") : require("http");
    } catch {
      throw new AiError("network", "当前宿主缺少 Node.js 网络模块，无法使用桌面 AI 连接。请在 Obsidian 桌面版中重试。");
    }
    const payload = JSON.stringify(body);
    const maxRetries = this.rateLimit.maxRateLimitRetries ?? DEFAULT_RETRY_DELAYS_MS.length;
    let yielded = false;
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw abortedError();
      try {
        for await (const chunk of this.streamAttempt(transport, url, apiKey, payload, signal)) {
          yielded = true;
          yield chunk;
        }
        return;
      } catch (error) {
        if (yielded || !(error instanceof AiError) || error.status !== 429 || !error.retryable || attempt >= maxRetries) throw error;
        const delayMs = error.retryAfterMs ?? this.rateLimit.retryDelaysMs?.[attempt]
          ?? DEFAULT_RETRY_DELAYS_MS[attempt] ?? DEFAULT_RETRY_DELAYS_MS[DEFAULT_RETRY_DELAYS_MS.length - 1];
        options?.onRetry?.({ attempt: attempt + 1, maxRetries, delayMs });
        await waitForRetry(delayMs, signal, this.rateLimit.sleep);
      }
    }
  }

  private async *streamAttempt(transport: typeof http | typeof import("https"), url: URL, apiKey: string, payload: string,
    signal?: AbortSignal): AsyncIterable<Uint8Array> {
    let request: http.ClientRequest | undefined;
    let response: http.IncomingMessage | undefined;
    const abort = () => { response?.destroy(); request?.destroy(abortedError()); };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      response = await new Promise<http.IncomingMessage>((resolve, reject) => {
        request = transport.request(url, {
          method: "POST", headers: { "Content-Type": "application/json", Accept: "text/event-stream", "Content-Length": Buffer.byteLength(payload),
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
        }, resolve);
        request.setTimeout(120000, () => request?.destroy(new AiError("timeout", "AI 服务响应超时，请重试。" )));
        request.on("error", reject); request.end(payload);
      });
      if (signal?.aborted) throw abortedError();
      const status = response.statusCode ?? 0;
      if (status < 200 || status >= 300) {
        const retryAfterMs = status === 429 ? parseRetryAfter(response.headers["retry-after"]) : undefined;
        const errorBody = await readErrorBody(response);
        throw upstreamError("http", errorBody, apiKey, status, retryAfterMs);
      }
      if (!String(response.headers["content-type"] ?? "").toLowerCase().includes("text/event-stream")) {
        response.resume(); throw new AiError("stream", "服务未返回流式 SSE 响应，请确认兼容 Chat Completions。" );
      }
      let bytes = 0;
      for await (const chunk of response) {
        bytes += chunk.length;
        if (bytes > 12 * 1024 * 1024) throw new AiError("size", "AI 响应过长，请缩小输入范围。" );
        yield chunk;
      }
    } catch (error) {
      if (signal?.aborted) throw abortedError();
      if (error instanceof AiError) throw error;
      throw new AiError("network", "无法连接 AI 服务，请检查服务是否运行和网络设置。" );
    } finally {
      signal?.removeEventListener("abort", abort);
      response?.destroy(); request?.destroy();
    }
  }
}

/** SSE framing tolerates CRLF, multi-line data and arbitrary UTF-8/network boundaries. */
export async function* sseData(chunks: AsyncIterable<Uint8Array | string>): AsyncIterable<string> {
  const decoder = new TextDecoder();
  let buffer = "", lines: string[] = [];
  const consume = (line: string): string | undefined => {
    if (line === "") { const data = lines.length ? lines.join("\n") : undefined; lines = []; return data; }
    if (line.startsWith("data:")) lines.push(line.slice(5).replace(/^ /, ""));
    return undefined;
  };
  for await (const chunk of chunks) {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    if (buffer.length > 2 * 1024 * 1024) throw new AiError("size", "AI 流式响应片段过长。" );
    while (true) {
      const boundary = /[\r\n]/.exec(buffer); if (!boundary) break;
      const index = boundary.index;
      if (buffer[index] === "\r" && index === buffer.length - 1) break;
      const length = buffer[index] === "\r" && buffer[index + 1] === "\n" ? 2 : 1;
      const line = buffer.slice(0, index); buffer = buffer.slice(index + length);
      const data = consume(line); if (data !== undefined) yield data;
    }
  }
  buffer += decoder.decode();
  if (buffer) { const data = consume(buffer.replace(/\r$/, "")); if (data !== undefined) yield data; }
  if (lines.length) yield lines.join("\n");
}

export async function streamCompletion(transport: ChatTransport, endpoint: string, key: string, body: CompletionBody,
  signal?: AbortSignal, onText?: (fragment: string) => void, options?: StreamOptions): Promise<CompletionResult> {
  let text = "", finished = false, done = false, emitted = false;
  const calls = new Map<number, ToolCall>();
  for await (const data of sseData(transport.stream(endpoint, key, body, signal, options))) {
    if (signal?.aborted) throw new AiError("aborted", "已停止生成。" );
    if (data.trim() === "[DONE]") { done = true; break; }
    let chunk: any;
    try { chunk = JSON.parse(data); } catch { throw new AiError("sse", "AI 服务返回了无效的流式 JSON。" ); }
    if (chunk.error) throw upstreamError("provider", chunk, key);
    const choice = chunk.choices?.find((candidate: any) => candidate.index === 0) ?? chunk.choices?.[0];
    if (!choice) continue; // Usage-only chunks have no choices.
    if (choice.finish_reason != null) {
      if (!["stop", "tool_calls", "function_call"].includes(choice.finish_reason)) throw new AiError("incomplete", "AI 输出未完成，请缩小输入或重试。" );
      finished = true;
    }
    const delta = choice.delta;
    if (!delta || typeof delta !== "object") continue;
    if (typeof delta.content === "string" && delta.content) {
      text += delta.content; emitted = true;
      if (text.length > 2 * 1024 * 1024) throw new AiError("size", "AI 文本过长，请缩小输入范围。" );
      onText?.(delta.content);
    }
    if (delta.tool_calls !== undefined && !Array.isArray(delta.tool_calls)) throw new AiError("tools", "服务的流式工具格式不兼容。" );
    for (const piece of delta.tool_calls ?? []) {
      const index = piece.index;
      if (!Number.isInteger(index) || index < 0 || index > 15) throw new AiError("tools", "工具调用缺少有效序号。" );
      const call = calls.get(index) ?? { id: "", type: "function" as const, function: { name: "", arguments: "" } };
      if (typeof piece.id === "string") call.id += piece.id;
      if (piece.type !== undefined && piece.type !== "function") throw new AiError("tools", "仅支持 function 工具调用。" );
      if (typeof piece.function?.name === "string") call.function.name += piece.function.name;
      if (typeof piece.function?.arguments === "string") call.function.arguments += piece.function.arguments;
      if (call.id.length > 256 || call.function.name.length > 128 || call.function.arguments.length > 128 * 1024) throw new AiError("size", "工具调用内容过长。" );
      calls.set(index, call); emitted = true;
    }
  }
  if (!emitted || !done && !finished) throw new AiError("incomplete", "AI 流式响应中断或为空，请重试。" );
  const toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
  if (new Set(toolCalls.map(call => call.id)).size !== toolCalls.length || toolCalls.some(call => !call.id || !call.function.name)) throw new AiError("tools", "流式工具调用缺少标识或函数名。" );
  return { text, toolCalls };
}
