/**
 * [INPUT]: 生产 styles.css、合成浮窗与后加载的 Obsidian 按钮样式。
 * [OUTPUT]: 两种宿主主题与插件深色模式下各浮窗的表面、按钮、最低对比度及留白基础页按钮尺寸。
 * [POS]: 公开浏览器验收，覆盖选区、标注、脑图和留白菜单。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { runBrowser } from "./ego-harness.mjs";

const css = await readFile(new URL("../../styles.css", import.meta.url), "utf8");
const icon = '<svg viewBox="0 0 20 20" stroke="currentColor" fill="none"><path d="M4 10h12"/></svg>';
const html = `<!doctype html><meta charset="utf-8"><style>${css}</style>
<style>
  body { --background-primary:#fff; --text-muted:#626262; --divider-color:#ccc; --background-modifier-border:#ccc; background:var(--background-primary) }
  body:is(.theme-dark,.ms-theme-dark) { --background-primary:#1e2128; --text-muted:#888 }
  button:not(.clickable-icon), body button:not(.clickable-icon) {
    background-color:#eceef2; color:#222; box-shadow:inset 0 1px 0 #fff, 0 1px 2px #0003; height:32px;
  }
</style>
<body>
  <div class="ms-ann-pop ms-context-selection" style="top:50px">
    <div class="ms-context-primary" role="toolbar">
      <button class="has-icon"><span class="ms-context-glyph">${icon}</span><span class="ms-context-label">摘录</span></button>
      <button class="ms-context-color" style="background-color:#ffe080;color:transparent">黄</button>
      <button aria-expanded="true">更多</button>
    </div>
    <div class="ms-context-secondary"><button>复制</button><button>自定义</button></div>
  </div>
  <div class="ms-ann-pop" style="top:200px;flex-wrap:wrap">
    <button class="ms-context-color" style="background-color:#ffe080;border:1px solid var(--background-modifier-border)"></button>
    <button>编辑</button><button aria-expanded="true">更多 ▾</button>
    <div role="group" style="border-top:1px solid var(--divider-color)">
      <div style="color:var(--text-muted);font-size:11px">批注</div><div><button>评论</button></div>
    </div>
  </div>
  <div class="ms-mindmap-root" style="top:300px">
    <div class="ms-node-toolbar ms-selection-actions" style="display:flex">
      <button class="ms-node-tb-item"><span class="ms-selection-icon">${icon}</span><span class="ms-selection-label">链接</span></button>
    </div>
  </div>
  <div class="ms-extend-menu" data-tab="Basic" style="top:400px">
    <div class="ms-extend-menu-tabs"><button aria-selected="true">基础</button><button aria-selected="false">高级</button></div>
    <div class="ms-extend-menu-actions"><button>${icon}编辑</button></div>
  </div>
  <div class="ms-extend-image is-selected" style="top:600px;left:150px">
    <div class="ms-extend-image-menu"><button>裁剪</button><button>复制</button></div>
  </div>
</body>`;

function probe() {
  const rgba = value => {
    const [r, g, b, a = 1] = value.match(/[\d.]+/g).map(Number);
    return [r, g, b, a];
  };
  const luminance = color => {
    const [r, g, b] = color.slice(0, 3).map(channel => {
      const s = channel / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const over = (fg, bg) => bg.map((channel, i) => fg[i] * fg[3] + channel * (1 - fg[3]));
  const results = [];
  for (const theme of ["theme-light", "theme-dark", "ms-theme-dark"]) {
    document.body.className = theme;
    for (const selector of [".ms-context-selection", ".ms-ann-pop:not(.ms-context-selection)",
      ".ms-selection-actions", ".ms-extend-menu", ".ms-extend-image-menu"]) {
      const panel = document.querySelector(selector);
      const style = getComputedStyle(panel);
      const background = rgba(style.backgroundColor);
      const errors = [];
      let basicAction;
      if (selector === ".ms-extend-menu") {
        const action = panel.querySelector(':scope[data-tab="Basic"] .ms-extend-menu-actions > button');
        const { minWidth, minHeight, paddingInline } = getComputedStyle(action);
        basicAction = { minWidth, minHeight, paddingInline };
        if (!(parseFloat(minWidth) >= 42 && parseFloat(minHeight) >= 36 && paddingInline === "10px")) {
          errors.push("Basic action size");
        }
      }
      if (!panel.checkVisibility() || background[3] !== 1 || luminance(background) > 0.08 ||
          style.backgroundImage !== "none" || style.backdropFilter !== "none") errors.push("surface");
      if (panel.matches(".ms-ann-pop")) {
        const expected = theme === "theme-light" ? "rgb(31, 34, 41)" : "rgb(40, 44, 54)";
        if (style.backgroundColor !== expected) errors.push("annotation theme");
      }
      if (theme !== "theme-light") {
        const host = rgba(getComputedStyle(document.body).backgroundColor);
        const border = rgba(style.borderTopColor);
        if (luminance(background) - luminance(host) < 0.001 || !parseFloat(style.borderTopWidth) ||
            border[3] !== 1 || luminance(border) <= luminance(background)) errors.push("dark separation");
      }
      const ratios = [];
      for (const item of panel.querySelectorAll("button, svg, [role=group] > div:first-child, .ms-selection-label")) {
        const current = getComputedStyle(item);
        if (item.matches(".ms-context-color")) {
          if (current.backgroundColor !== "rgb(255, 224, 128)" || !current.boxShadow.includes("inset") || !current.boxShadow.includes("1.5px") ||
              current.boxShadow.match(/rgba?\(/g)?.length !== 1 || current.borderWidth !== "0px") errors.push("swatch ring");
          continue;
        }
        if (item.matches("button")) {
          const active = item.matches('[aria-selected="true"]');
          if (current.boxShadow !== "none" || current.backgroundImage !== "none" ||
              (!active && current.backgroundColor !== "rgba(0, 0, 0, 0)")) errors.push("host shell " + item.textContent);
        }
        const button = item.closest("button");
        const base = button ? over(rgba(getComputedStyle(button).backgroundColor), background) : background;
        const ink = rgba(item.matches("svg") ? current.stroke : current.color);
        const foreground = luminance(over(ink, base)), surface = luminance(base);
        const ratio = (Math.max(foreground, surface) + 0.05) / (Math.min(foreground, surface) + 0.05);
        ratios.push(ratio);
        if (!(ratio >= 7) || !item.checkVisibility()) errors.push("contrast " + (item.textContent || item.tagName));
      }
      results.push({ theme, selector, background, count: ratios.length, minimum: Math.min(...ratios), basicAction, errors });
    }
  }
  return results;
}

const server = createServer((_, response) => response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html));
await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
const session = `marginstudy-popup-contrast-${process.pid}`;
try {
  await runBrowser(session, "open", `http://127.0.0.1:${server.address().port}/`);
  const { stdout } = await runBrowser(session, "eval", `(${probe.toString()})()`);
  const results = JSON.parse(stdout);
  for (const row of results) console.log(row.errors.length ? "FAIL" : "PASS", JSON.stringify(row));
  assert.equal(results.length, 15);
  assert.ok(results.every(row => row.count && !row.errors.length));
  console.log(`Excerpt popup contrast: ${results.length}/${results.length}`);
} finally {
  await runBrowser(session, "close").catch(() => {});
  server.close();
}
