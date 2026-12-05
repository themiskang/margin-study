/**
 * [INPUT]: 接收 Vault 相对文件路径和筛选词。
 * [OUTPUT]: 导出目录树类型、路径筛选、目录树构建与目录路径枚举。
 * [POS]: 为主页资料库提供目录顺序、递归计数和筛选结果。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export interface LibraryTree {
  folders: LibraryFolderNode[];
  files: string[];
  totalFiles: number;
}

export interface LibraryFolderNode extends LibraryTree {
  name: string;
  path: string;
  depth: number;
}

const collator = new Intl.Collator("zh-CN");

export function buildLibraryTree(paths: readonly string[]): LibraryTree {
  const root: LibraryTree = { folders: [], files: [], totalFiles: 0 };
  const foldersByPath = new Map<string, LibraryFolderNode>();
  const seen = new Set<string>();
  for (const rawPath of paths) {
    const parts = rawPath.split("/").filter(Boolean);
    const path = parts.join("/");
    if (!path || seen.has(path)) continue;
    seen.add(path);
    root.totalFiles++;

    let parent = root;
    let folderPath = "";
    for (let depth = 0; depth < parts.length - 1; depth++) {
      const name = parts[depth];
      folderPath = folderPath ? `${folderPath}/${name}` : name;
      let folder = foldersByPath.get(folderPath);
      if (!folder) {
        folder = { name, path: folderPath, depth, folders: [], files: [], totalFiles: 0 };
        foldersByPath.set(folderPath, folder);
        parent.folders.push(folder);
      }
      folder.totalFiles++;
      parent = folder;
    }
    parent.files.push(path);
  }
  for (const node of [root, ...foldersByPath.values()]) {
    node.folders.sort((a, b) => collator.compare(a.name, b.name));
    node.files.sort((a, b) => collator.compare(a.slice(a.lastIndexOf("/") + 1), b.slice(b.lastIndexOf("/") + 1)));
  }
  return root;
}

export function filterLibraryPaths(paths: readonly string[], query: string): string[] {
  const terms = query.trim().toLocaleLowerCase("zh-CN").split(/\s+/);
  return paths.filter(path => {
    const lower = path.toLocaleLowerCase("zh-CN");
    return terms.every(term => lower.includes(term));
  });
}

export function collectFolderPaths(tree: LibraryTree): string[] {
  const paths: string[] = [];
  function visit(node: LibraryTree): void {
    for (const folder of node.folders) {
      paths.push(folder.path);
      visit(folder);
    }
  }
  visit(tree);
  return paths;
}
