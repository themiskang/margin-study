/**
 * [INPUT]: Obsidian 中央页签的激活事件与学习工作区的挂载周期。
 * [OUTPUT]: 返回 Claudian 浮动输入框守卫的清理函数。
 * [POS]: 在学习工作区激活时隐藏 Claudian 浮动输入框。侧栏开合由 Obsidian 管理。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Workspace, WorkspaceLeaf } from "obsidian";

interface SidebarSession {
  leaves: Set<WorkspaceLeaf>;
  sync: (leaf: WorkspaceLeaf | null) => void;
  dispose: () => void;
}
const sessions = new WeakMap<Workspace, SidebarSession>();

export function hideFloatingClaudianWhileStudying(workspace: Workspace, leaf: WorkspaceLeaf): () => void {
  if (!workspace.rootSplit || !workspace.getMostRecentLeaf) return () => {};
  let session = sessions.get(workspace);
  if (!session) {
    let floatingHost: HTMLElement | null = null;
    const setFloatingHost = (current: WorkspaceLeaf | null) => {
      const next = current?.view.containerEl.ownerDocument.body ?? null;
      if (next === floatingHost) return;
      floatingHost?.classList.remove("ms-study-host-space");
      floatingHost = next;
      floatingHost?.classList.add("ms-study-host-space");
    };
    const leaves = new Set<WorkspaceLeaf>();
    const sync = (active: WorkspaceLeaf | null) => {
      // Focusing an explicitly reopened Claudian/file sidebar is still part of studying.
      if (active && active.getRoot() !== workspace.rootSplit) return;
      const current = active ?? workspace.getMostRecentLeaf(workspace.rootSplit);
      setFloatingHost(current && leaves.has(current) ? current : null);
    };
    const reference = workspace.on("active-leaf-change", sync);
    session = { leaves, sync, dispose: () => { workspace.offref(reference); setFloatingHost(null); } };
    sessions.set(workspace, session);
  }
  const owned = session;
  owned.leaves.add(leaf);
  owned.sync(workspace.getMostRecentLeaf(workspace.rootSplit));
  let released = false;
  workspace.onLayoutReady(() => { if (!released) owned.sync(workspace.getMostRecentLeaf(workspace.rootSplit)); });
  return () => {
    if (released) return; released = true;
    owned.leaves.delete(leaf);
    if (!owned.leaves.size) { owned.dispose(); sessions.delete(workspace); }
    else owned.sync(workspace.getMostRecentLeaf(workspace.rootSplit));
  };
}
