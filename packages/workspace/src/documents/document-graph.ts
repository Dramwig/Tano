import {
  basename,
  isMarkdown,
  isWorkspaceInternalPath,
  parseReferenceUrl,
  resolveWorkspaceReference,
} from '@tano.page/protocol';
import type { FileEntry, WorkspaceRelation } from '@tano.page/protocol';
import type { DocumentLink } from '@tano.page/editor/document-links';

export const GRAPH_TAB_ID = 'view:graph';
export interface GraphNode {
  id: string;
  path: string;
  label: string;
  degree: number;
}
export interface GraphEdge {
  id: string;
  source: string;
  target: string;
}
export interface DocumentGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export function graphDocuments(files: FileEntry[]) {
  return files.filter(
    (file) => file.kind === 'file' && isMarkdown(file.path) && !isWorkspaceInternalPath(file.path),
  );
}

/** A rebuildable view. File IDs, rather than names or paths, identify nodes. */
export function buildDocumentGraph(
  files: FileEntry[],
  links: ReadonlyMap<string, readonly DocumentLink[]>,
  relations: readonly WorkspaceRelation[],
): DocumentGraph {
  const notes = graphDocuments(files);
  const nodes = notes.map((file) => ({
    id: file.id,
    path: file.path,
    label: basename(file.path).replace(/\.(md|markdown)$/i, ''),
    degree: 0,
  }));
  const byId = new Map<string, GraphNode>();
  const byPath = new Map<string, GraphNode>();
  // Precomputed lowercase basename index makes short wiki-link resolution O(1)
  // instead of scanning all notes per link. Value is null when ambiguous.
  const byLowerName = new Map<string, string | null>();
  let lowerEntries: { id: string; lowerPath: string }[] | undefined;

  for (const node of nodes) {
    byId.set(node.id, node);
    byPath.set(node.path, node);
    const lowerPath = node.path.toLocaleLowerCase();
    const slash = lowerPath.lastIndexOf('/');
    const lowerBase = slash < 0 ? lowerPath : lowerPath.slice(slash + 1);
    const prev = byLowerName.get(lowerBase);
    if (prev === undefined) byLowerName.set(lowerBase, node.id);
    else if (prev !== node.id) byLowerName.set(lowerBase, null);
  }

  function resolveIndexedWikiLink(currentPath: string, target: string): string | undefined {
    const separator = target.indexOf('#');
    const name = (separator < 0 ? target : target.slice(0, separator)).trim();
    if (!name) return undefined;
    if (/^[\\/]|[\\:\u0000-\u001f]/.test(name) || name.includes('\\')) return undefined;

    const spellings = isMarkdown(name) ? [name] : [`${name}.md`, `${name}.markdown`];
    const hasSlash = name.includes('/');
    const parents = !hasSlash ? currentPath.split('/').slice(0, -1) : undefined;

    for (const spelling of spellings) {
      const relative = resolveWorkspaceReference(currentPath, spelling);
      if (relative) {
        const hit = byPath.get(relative);
        if (hit) return hit.id;
      }
      if (!hasSlash && parents) {
        for (let depth = parents.length - 1; depth >= 0; depth--) {
          const candidate = depth === 0 ? spelling : `${parents.slice(0, depth).join('/')}/${spelling}`;
          const hit = byPath.get(candidate);
          if (hit) return hit.id;
        }
      } else if (!spelling.startsWith('../') && !spelling.startsWith('./')) {
        const hit = byPath.get(spelling);
        if (hit) return hit.id;
      }
    }

    if (!hasSlash) {
      let matched: string | undefined;
      for (const spelling of spellings) {
        const hit = byLowerName.get(spelling.toLocaleLowerCase());
        if (hit === undefined) continue;
        if (hit === null) return undefined;
        if (matched !== undefined && matched !== hit) return undefined;
        matched = hit;
      }
      return matched;
    }

    if (!lowerEntries) {
      lowerEntries = nodes.map((node) => ({
        id: node.id,
        lowerPath: node.path.toLocaleLowerCase(),
      }));
    }
    const suffixes = spellings.map((spelling) => `/${spelling.toLocaleLowerCase()}`);
    let matched: string | undefined;
    for (const entry of lowerEntries) {
      if (suffixes.some((suffix) => entry.lowerPath.endsWith(suffix))) {
        if (matched !== undefined) return undefined;
        matched = entry.id;
      }
    }
    return matched;
  }

  const edges = new Map<string, GraphEdge>();
  function connect(source: string, target: string | undefined) {
    if (!target || source === target || !byId.has(source) || !byId.has(target)) return;
    const a = source < target ? source : target;
    const b = source < target ? target : source;
    const id = `${a}\0${b}`;
    if (edges.has(id)) return;
    edges.set(id, { id, source: a, target: b });
    byId.get(source)!.degree++;
    byId.get(target)!.degree++;
  }
  for (const file of notes) {
    const fileLinks = links.get(file.id);
    if (!fileLinks?.length) continue;
    for (const link of fileLinks) {
      if (link.kind === 'wiki') {
        connect(file.id, resolveIndexedWikiLink(file.path, link.target));
      } else {
        const reference = parseReferenceUrl(link.target);
        if (reference?.type === 'document') connect(file.id, reference.id);
        else {
          const path = resolveWorkspaceReference(file.path, link.target);
          if (path) connect(file.id, byPath.get(path)?.id);
        }
      }
    }
  }
  for (const relation of relations)
    if (relation.source.type === 'document' && relation.target.type === 'document')
      connect(relation.source.id, relation.target.id);
  return { nodes, edges: [...edges.values()] };
}
