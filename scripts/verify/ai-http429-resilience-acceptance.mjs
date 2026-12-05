/**
 * [INPUT]: 通过合成宿主和本地 HTTP 服务器驱动生产 AI 入口。
 * [OUTPUT]: 报告绑定、对话和限流退避断言。
 * [POS]: 公开验收的纯 Node 套件，不依赖账户或外部服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: 'export * from "./service"; export * from "./transport"; export * from "./contracts";',
    resolveDir: fileURLToPath(new URL("../../src/ai/", import.meta.url)),
  },
  platform: "node", format: "cjs", bundle: true, write: false,
});
const target = { exports: {} };
new Function("require", "module", "exports", bundle.text)(createRequire(import.meta.url), target, target.exports);
const { AiError, AiService, DesktopChatTransport, aiErrorText, streamCompletion } = target.exports;

const key = ["fake", "loopback/key"].join(":");
const miniModel = "glm-4.6v-flash";
const normalModel = "synthetic-normal";
const body = { model: miniModel, stream: true, messages: [{ role: "user", content: "你好" }] };
const frame = data => `data: ${JSON.stringify(data)}\n\n`;
const choice = delta => frame({ choices: [{ index: 0, delta }] });
const lastEvent = "data: [DONE]\n\n";

function replyNormally(response, body) {
  const last = body.messages.at(-1);
  let delta;
  if (Array.isArray(last.content)) {
    const nonce = last.content[0].text.match(/RED_([a-z0-9-]+)/)[1];
    const color = last.content[1].image_url.url.includes("KEl" + "EQV") ? "RED" : "BLUE";
    delta = { content: `${color}_${nonce}` };
  } else if (last.role === "tool") {
    delta = { content: JSON.parse(last.content).reply };
  } else if (body.tool_choice?.type === "function") {
    const challenge = last.content.match(/challenge exactly ([a-z0-9-]+)/)[1];
    delta = { tool_calls: [{ index: 0, id: "local-call", type: "function", function: {
      name: "marginstudy_binding_probe", arguments: JSON.stringify({ challenge }),
    } }] };
  } else {
    delta = { content: "本地回答" };
  }
  sendSse(response, choice(delta) + lastEvent);
}

function sendSse(response, events) {
  response.writeHead(200, { "Content-Type": "text/event-stream" }).end(events);
}

function replyError(response, status, body, headers = {}) {
  response.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));
}

async function withProvider(route, run) {
  const requests = [];
  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      requests.push(body);
      route(response, body, requests.length);
    } catch {
      response.destroy();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await run(`http://127.0.0.1:${server.address().port}/chat/completions`, requests);
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
}

function setup(endpoint) {
  const secrets = new Map();
  const storage = {
    loadLocalStorage: () => null,
    saveLocalStorage: () => {},
    secretStorage: { getSecret: id => secrets.get(id), setSecret: (id, value) => secrets.set(id, value) },
  };
  const delays = [];
  const transport = new DesktopChatTransport({ sleep: async ms => { delays.push(ms); } });
  const service = new AiService(storage, transport);
  service.configure({ endpoint, miniModel, normalModel, apiKey: key });
  return { service, delays };
}

await withProvider((response, body, attempt) => {
  if ([1, 7].includes(attempt)) return replyError(response, 429, { error: { code: "1302" } });
  if ([2, 8].includes(attempt)) return replyError(response, 429, { error: { code: "1305" } }, { "Retry-After": "1" });
  replyNormally(response, body);
}, async (endpoint, requests) => {
  const { service, delays } = setup(endpoint);
  const progress = [];
  await service.testAndBind({ onProgress: message => progress.push(message) });
  assert.equal(service.isBound(), true);
  assert.equal(requests.length, 6);
  assert.deepEqual(requests.slice(0, 3), Array(3).fill(requests[0]));
  assert.deepEqual(delays, [1000, 1000]);
  assert.ok(progress.includes("Mini（glm-4.6v-flash）：遇到 HTTP 429 限流，等待 1.0 秒后重试（1/2）…"));
  assert.ok(progress.some(message => message.includes("1.0 秒后重试（2/2）")));
  assert.equal((await service.request({ text: "你好" })).text, "本地回答");
  assert.equal(requests.length, 9);
  assert.deepEqual(delays, [1000, 1000, 1000, 1000]);
});
console.log("PASS D1 限流退避后绑定和对话均恢复");

for (const [retryAfter, expected] of [
  ["0", 200], ["60", 5000],
  [new Date(Date.now() + 60000).toUTCString(), 5000],
  [new Date(Date.now() - 60000).toUTCString(), 200],
  ["1.5", 15], ["not-a-date", 15],
  ["Foo, 05 Dec 2088 09:00:00 GMT", 15], ["Mon, 31 Feb 2088 09:00:00 GMT", 15],
]) {
  await withProvider((response, body, attempt) => {
    if (attempt === 1) return replyError(response, 429, {}, { "Retry-After": retryAfter });
    replyNormally(response, body);
  }, async (endpoint, requests) => {
    const delays = [];
    const transport = new DesktopChatTransport({
      maxRateLimitRetries: 1, retryDelaysMs: [15], sleep: async delay => { delays.push(delay); },
    });
    assert.equal((await streamCompletion(transport, endpoint, key, body)).text, "本地回答");
    assert.equal(requests.length, 2);
    assert.deepEqual(delays, [expected]);
  });
}

await withProvider(replyNormally, async (endpoint, requests) => {
  const { service, delays } = setup(endpoint);
  await service.testAndBind();
  assert.equal(requests.length, 4);
  assert.deepEqual(requests.map(body => body.model), [miniModel, normalModel, normalModel, normalModel]);
  assert.equal(requests[2].tool_choice.function.name, "marginstudy_binding_probe");
  assert.equal(requests[3].tool_choice, "none");
  assert.deepEqual(delays, []);
});

for (const [step, label] of [
  [0, "Mini（glm-4.6v-flash） 流式文本与图片测试"],
  [1, "Normal（synthetic-normal） 流式文本与图片测试"],
  [2, "Normal（synthetic-normal） 流式工具调用测试"],
  [3, "Normal（synthetic-normal） 工具结果回传测试"],
]) {
  await withProvider((response, body, attempt) => {
    if (attempt <= step) return replyNormally(response, body);
    replyError(response, 429, { code: 1303, msg: "不应覆盖已知错误码原因" });
  }, async (endpoint, requests) => {
    const { service, delays } = setup(endpoint);
    await assert.rejects(service.testAndBind(), error => {
      assert.ok(error instanceof AiError);
      assert.equal(error.code, "http");
      assert.equal(error.status, 429);
      assert.equal(error.upstreamCode, "1303");
      assert.equal(error.retryable, true);
      assert.ok(error.message.startsWith(label + "失败"));
      assert.match(error.message, /HTTP 429.*1303.*并发数限制/);
      assert.ok(!error.message.includes("不应覆盖"));
      return true;
    });
    assert.equal(service.isBound(), false);
    assert.equal(requests.length, step + 3);
    assert.deepEqual(delays, [1000, 2500]);
  });
}
console.log("PASS D2 四个步骤各自在三次尝试后保留失败阶段、模型和错误码");

for (const [terminal, upstream] of [
  ["1113", { error: { code: "1113", message: "余额不足或无可用资源包,请充值。" } }],
  ["insufficient_quota", { error: { code: "rate_limit_exceeded", type: "insufficient_quota" } }],
  ["billing_not_active", { code: "billing_not_active", message: "inactive" }],
  ["account_deactivated", { error: { type: "account_deactivated" } }],
]) {
  await withProvider(response => replyError(response, 429, upstream, { "Retry-After": "1" }), async (endpoint, requests) => {
    const { service, delays } = setup(endpoint);
    await assert.rejects(service.testAndBind(), error => {
      assert.equal(error.code, "http");
      assert.equal(error.status, 429);
      assert.equal(error.upstreamCode, terminal);
      assert.equal(error.retryable, false);
      assert.match(error.message, /Mini（glm-4.6v-flash）.*Coding Plan.*专属 Base URL/);
      assert.ok(error.message.includes(terminal));
      if (["1113", "insufficient_quota"].includes(terminal)) assert.match(error.message, /账户余额不足或无可用资源包/);
      assert.ok(!error.message.includes("请检查地址、模型和密钥"));
      return true;
    });
    assert.equal(requests.length, 1);
    assert.deepEqual(delays, []);
  });
}
console.log("PASS D3 缺余额、资源包、计费或账户不可用时立即停止重试");

await withProvider(response => replyError(response, 429, {}, { "Retry-After": "5" }), async (endpoint, requests) => {
  const signal = new AbortController();
  const transport = new DesktopChatTransport();
  const pendingTimers = () => process.getActiveResourcesInfo().filter(resource => resource === "Timeout").length;
  const timersBefore = pendingTimers();
  let started;
  const request = streamCompletion(transport, endpoint, key, body, signal.signal, undefined, {
    onRetry: info => {
      assert.equal(info.delayMs, 5000);
      started = performance.now();
      setTimeout(() => signal.abort(), 20);
    },
  });
  await assert.rejects(request, { name: "AiError", code: "aborted", message: "已停止生成。" });
  assert.ok(performance.now() - started < 200);
  assert.equal(requests.length, 1);
  assert.equal(pendingTimers(), timersBefore);
});
console.log("PASS D4 退避中止小于 200 ms，没有第二次请求或遗留计时器");

async function checkError(route, code, verify, apiKey = key) {
  await withProvider(route, async (endpoint, requests) => {
    const transport = new DesktopChatTransport({ maxRateLimitRetries: 0 });
    await assert.rejects(streamCompletion(transport, endpoint, apiKey, body), error => {
      assert.ok(error instanceof AiError);
      assert.equal(error.code, code);
      const outputs = [aiErrorText(error), error.stack, JSON.stringify(error)];
      assert.ok(outputs.every(output => !output.includes(apiKey) && !output.includes(encodeURIComponent(apiKey))),
        "错误文案、错误栈或元数据回显了合成密钥");
      verify(error);
      return true;
    });
    assert.equal(requests.length, 1);
  });
}

for (const status of [401, 403]) {
  for (const upstream of [
    { error: { code: "1002", message: `invalid Bearer ${key}` } },
    { error: `echo ${key}` },
    { error: { code: "1113", message: "AUTH_FREE_TEXT" } },
  ]) {
    await checkError(response => replyError(response, status, upstream), "http", error => {
      assert.match(error.message, /鉴权/);
      assert.doesNotMatch(error.message, /AUTH_FREE_TEXT|余额/);
      assert.equal(error.upstreamCode, upstream.error.code);
    });
  }
}

const maskedSummaries = [
  `raw ${key}`,
  `encoded ${encodeURIComponent(key)}`,
  "unknown bEaReR different-secret",
  `split ${key.slice(0, 6)}<i></i>${key.slice(6)}`,
  `split ${key.slice(0, 6)}\u0000${key.slice(6)}`,
];
for (const status of [429, 400, 500]) {
  for (const message of maskedSummaries) {
    await checkError(response => replyError(response, status, { error: { code: "LOCAL_ERROR", message } }), "http", error => {
      assert.equal(error.upstreamCode, "LOCAL_ERROR");
      assert.doesNotMatch(error.message, /raw|encoded|unknown|split|different-secret/);
    });
  }
}
for (const message of maskedSummaries) {
  await checkError(response => sendSse(response, frame({ error: { message } })), "provider", error => {
    assert.doesNotMatch(error.message, /raw|encoded|unknown|split|different-secret/);
  });
}

const codeKey = "LOCAL.mock-key";
await checkError(response => replyError(response, 401, { error: { code: `echo-${codeKey}`, type: "mock-key" } }),
  "http", error => assert.equal(error.upstreamCode, undefined), codeKey);
await checkError(response => replyError(response, 500, { error: "<b>可读</b>\u0000  \n 错误" }),
  "http", error => assert.match(error.message, /可读 错误/));
await checkError(response => replyError(response, 400, { code: "custom", msg: "测".repeat(121) }),
  "http", error => assert.equal(error.message.match(/测/g)?.length, 120));
await checkError(response => sendSse(response, frame({ error: { type: "model_not_found", message: "忽略详情" } })),
  "provider", error => assert.match(error.message, /model_not_found.*模型不存在/));

await withProvider(response => sendSse(response, choice({ content: "部分回答" }) + frame({ error: { code: "1305" } })),
  async (endpoint, requests) => {
    const fragments = [];
    await assert.rejects(streamCompletion(new DesktopChatTransport(), endpoint, key, body, undefined, part => fragments.push(part)),
      { code: "provider", upstreamCode: "1305" });
    assert.deepEqual(fragments, ["部分回答"]);
    assert.equal(requests.length, 1);
  });

const paddedError = JSON.stringify({ code: "boundary", message: "边界" });
const boundaryBody = paddedError.padEnd(8192 - Buffer.byteLength(paddedError) + paddedError.length);
for (const [payload, expectedCode] of [[boundaryBody, "boundary"], [boundaryBody + " ", undefined]]) {
  await checkError(response => response.writeHead(500).end(payload), "http", error => {
    assert.equal(error.upstreamCode, expectedCode);
  });
}
let closed;
await withProvider(response => {
  closed = once(response, "close", { signal: AbortSignal.timeout(1500) });
  response.writeHead(500).write("x".repeat(200 * 1024));
}, async endpoint => {
  await assert.rejects(streamCompletion(new DesktopChatTransport(), endpoint, key, body), { code: "http", status: 500 });
  await closed;
});

const stalledAt = performance.now();
await checkError(response => response.writeHead(500).flushHeaders(), "http", error => {
  assert.equal(error.upstreamCode, undefined);
  assert.ok(performance.now() - stalledAt < 2000, "错误体读取没有在短超时后停止");
});
await withProvider(response => response.writeHead(500).flushHeaders(), async endpoint => {
  const controller = new AbortController();
  const request = streamCompletion(new DesktopChatTransport(), endpoint, key, body, controller.signal);
  const stop = setTimeout(() => controller.abort(), 20);
  try {
    await assert.rejects(request, { name: "AiError", code: "aborted" });
  } finally {
    clearTimeout(stop);
  }
});
console.log("PASS D5 HTTP 与 SSE 脱敏，错误体受 8 KiB、超时和中止限制");
