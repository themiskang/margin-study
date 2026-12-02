/**
 * [INPUT]: 生产 styles.css、PDF 页面与工作区浮层 DOM 结构、公开浏览器后端。
 * [OUTPUT]: 校验样式体量、计算样式、浮层命中与暗色回退变量。
 * [POS]: 公开构建门禁。使用生产样式验证隔离边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { runBrowser } from "./ego-harness.mjs";

const css = await readFile(new URL("../../styles.css", import.meta.url), "utf8");
const byteBudget = 335_000;
const bytes = Buffer.byteLength(css);
const checks = [];

function check(name, passed, details) {
  checks.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name} ${JSON.stringify(details)}`);
}

check("production CSS budget", bytes <= byteBudget, { bytes, byteBudget });
check("no root body-theme :has()", !/:root\s*:has\(/i.test(css), {});

// 使用生产选择器和浮层挂载位置。节点边缘刻意跨过页面或分栏边界。
const html = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css">
<style>
html, body { margin:0; width:100%; height:100%; }
.fixture-menu, .fixture-tooltip { position:fixed; z-index:1000; padding:6px; }
.fixture-menu { left:606px; top:320px; }
.fixture-tooltip { left:600px; top:380px; pointer-events:none; }
</style>
<body class="theme-dark">
  <main class="ms-study-workspace">
    <header class="ms-workspace-toolbar"><div class="ms-workspace-context">文档</div></header>
    <div class="ms-workspace-body">
      <div class="ms-workspace-reader">
        <div class="ms-workspace-reader-host">
          <div class="ms-workspace-child-view">
            <div class="view-content">
              <div class="ms-page" style="width:240px;height:160px;margin:40px">
                <div class="ms-overlay-handles-layer">
                  <div class="ms-free-overlay-chrome is-active" style="right:0;bottom:0;width:36px;height:24px">
                    <button class="ms-free-overlay-resize" aria-label="调整标注"></button>
                  </div>
                </div>
              </div>
              <div class="ms-page ms-mobile-page" style="width:240px;height:160px"></div>
            </div>
          </div>
        </div>
      </div>
      <div class="ms-workspace-splitter ms-workspace-splitter-main">
        <button class="ms-native-divider-link" aria-label="联动"></button>
      </div>
      <div class="ms-workspace-map">
        <div class="ms-mindmap-root is-native-chrome">
          <button class="ms-native-canvas-menu">主脑图</button>
          <div class="ms-mindmap"></div>
        </div>
      </div>
    </div>
    <div class="ms-bottom-capsule-shell" data-mode="reading">
      <div class="ms-bottom-primary"><button>研究</button></div>
    </div>
  </main>
  <div class="ms-reader-extend-popover" style="top:210px;left:550px">
    <button class="ms-reader-extend-add">添加留白</button>
  </div>
  <div class="fixture-menu" role="menu"><button role="menuitem">编辑节点</button></div>
  <div class="fixture-tooltip" role="tooltip">悬停提示</div>
</body>`;

function probe() {
  const select = (selector) => document.querySelector(selector);
  const panes = [".ms-page", ".ms-workspace-reader", ".ms-workspace-map", ".ms-mindmap"];
  const containment = Object.fromEntries(panes.map(selector => [selector, getComputedStyle(select(selector)).contain]));
  const glass = [".ms-workspace-context", ".ms-bottom-primary", ".ms-native-divider-link", ".ms-native-canvas-menu"];
  const isolation = Object.fromEntries(glass.map(selector => [selector, getComputedStyle(select(selector)).isolation]));
  const reader = select(".ms-workspace-reader");
  const readerRight = reader.getBoundingClientRect().right;
  const page = select(".ms-page").getBoundingClientRect();
  const handle = select(".ms-free-overlay-resize").getBoundingClientRect();

  function hit(selector, point) {
    const target = select(selector);
    const rect = target.getBoundingClientRect();
    const insetX = rect.width * 0.2;
    const insetY = rect.height * 0.2;
    const points = point ? [point] : [
      [rect.left + insetX, rect.top + insetY],
      [rect.right - insetX, rect.top + insetY],
      [rect.left + insetX, rect.bottom - insetY],
      [rect.right - insetX, rect.bottom - insetY],
      [rect.left + rect.width / 2, rect.top + rect.height / 2],
    ];
    return target.checkVisibility() && rect.width > 2 && rect.height > 2 &&
      points.every(([x, y]) => target.contains(document.elementFromPoint(x, y)));
  }

  const tooltip = select('[role="tooltip"]');
  const pointerEvents = getComputedStyle(tooltip).pointerEvents;
  tooltip.style.pointerEvents = "auto";
  const tooltipVisible = hit('[role="tooltip"]');
  tooltip.style.removeProperty("pointer-events");

  // 留白操作菜单和朗读条由阅读器挂载，使用视口坐标跨窗格显示。
  function checkReaderOverlay(className, position) {
    const overlay = document.createElement("div");
    overlay.className = className;
    overlay.style.cssText = position;
    const button = document.createElement("button");
    button.textContent = "留白操作";
    overlay.append(button);
    select(".ms-workspace-child-view").append(overlay);
    const rect = overlay.getBoundingClientRect();
    const visible = rect.left < readerRight && rect.right > readerRight && hit(`.${className} button`);
    overlay.remove();
    return visible;
  }

  const overlays = {
    // 在 PDF 页面外侧命中把手。加入 paint containment 会挡住此点。
    handle: handle.right > page.right + 1 && hit(".ms-free-overlay-resize", [page.right + 1, page.bottom + 1]),
    extend: select(".ms-reader-extend-popover").getBoundingClientRect().right > readerRight && hit(".ms-reader-extend-add"),
    extendMenu: checkReaderOverlay("ms-extend-menu", `left:${readerRight - 25}px;top:450px`),
    extendSpeech: checkReaderOverlay("ms-extend-speech", ""),
    contextMenu: hit('[role="menuitem"]'),
    tooltip: pointerEvents === "none" && tooltipVisible,
    readerContainmentRestored: getComputedStyle(reader).contain === containment[".ms-workspace-reader"],
  };
  const dark = Object.fromEntries(["theme-dark", "ms-theme-dark"].map(theme => {
    document.body.className = theme;
    return [theme, [select(".ms-study-workspace"), select(".ms-reader-extend-popover")]
      .map(el => getComputedStyle(el).getPropertyValue("--background-primary").trim())];
  }));
  return {
    containment,
    mobile: getComputedStyle(select(".ms-mobile-page")).contain,
    isolation,
    overlays,
    dark,
  };
}

function probeAttachment() {
  const workspace = document.querySelector(".ms-study-workspace");
  Object.assign(workspace.dataset, { placement: "left", library: "false", auxiliary: "none", reader: "true", mindmap: "true" });
  const reader = document.querySelector(".ms-workspace-reader");
  const button = document.createElement("button");
  button.className = "ms-workspace-attachment-capsule";
  button.setAttribute("aria-label", "附件");
  reader.append(button);
  const rect = button.getBoundingClientRect();
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return { hit: button.contains(hit), crossesDivider: rect.right > reader.getBoundingClientRect().right };
}

const server = createServer((request, response) => {
  if (request.url === "/styles.css") {
    response.writeHead(200, { "Content-Type": "text/css" }).end(css);
  } else if (request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
  } else {
    response.writeHead(404).end();
  }
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const session = `marginstudy-css-containment-${process.pid}`;
const browser = (...args) => runBrowser(session, ...args);
try {
  await browser("open", "about:blank");
  await browser("set", "viewport", "1280", "800");
  await browser("open", `http://127.0.0.1:${server.address().port}`);
  const { stdout } = await browser("eval", `(${probe.toString()})()`);
  const result = JSON.parse(stdout);
  check("desktop layout and style containment", Object.values(result.containment).every(value =>
    value.split(" ").includes("layout") && value.split(" ").includes("style")), result.containment);
  check("mobile PDF containment", result.mobile === "paint", result.mobile);
  check("workspace glass isolation", Object.values(result.isolation).every(value => value === "isolate"), result.isolation);
  check("viewport and page-edge overlays", Object.values(result.overlays).every(Boolean), result.overlays);
  check("dark fallbacks reach workspace and body portals", Object.values(result.dark).flat().every(value => value === "#1e2128"), result.dark);
  await browser("set", "viewport", "756", "427");
  const attachment = JSON.parse((await browser("eval", `(${probeAttachment.toString()})()`)).stdout);
  check("short-window attachment above splitter hit area", attachment.hit && attachment.crossesDivider, attachment);
} finally {
  await browser("close").catch(() => {});
  await new Promise(resolve => server.close(resolve));
}
assert.ok(checks.every(Boolean), `CSS containment acceptance: ${checks.filter(Boolean).length}/${checks.length}`);
console.log(`CSS containment acceptance: ${checks.length}/${checks.length}`);
