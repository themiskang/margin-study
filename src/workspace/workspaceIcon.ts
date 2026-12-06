/**
 * [INPUT]: 依赖 Obsidian 的 addIcon 注册接口。
 * [OUTPUT]: 导出工作区图标 ID、SVG 和注册函数。
 * [POS]: 为工作区页签与宿主入口提供同一个脑图图标。Obsidian 提供 100 × 100 viewBox 和主题颜色。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import * as obsidian from "obsidian";

export const WORKSPACE_ICON_ID = "marginstudy-workspace";
export const WORKSPACE_ICON_SVG = `
<g fill="none" stroke="currentColor" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M36 41 C50 41 50 22.5 65 22.5"/>
  <path d="M36 59 C50 59 50 77.5 65 77.5"/>
  <rect x="10" y="35" width="26" height="30" rx="6"/>
  <rect x="65" y="10" width="25" height="25" rx="6"/>
  <rect x="65" y="65" width="25" height="25" rx="6"/>
</g>`;

export function registerWorkspaceIcon(): void {
  const { addIcon } = obsidian;
  if (typeof addIcon === "function") addIcon(WORKSPACE_ICON_ID, WORKSPACE_ICON_SVG);
}
