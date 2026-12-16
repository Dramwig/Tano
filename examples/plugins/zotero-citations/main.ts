// SPDX-License-Identifier: Apache-2.0

import type { PluginJson, TanoPluginApi } from '@tano.page/workbench/plugin-sdk';
import {
  buildMissingCitationDecorations,
  extractCitations,
  formatPandocCitation,
  upsertBibliographySection,
} from './citations';
import {
  formatBibliography,
  normalizeStyleId,
  type CitationStyleId,
} from './formatter';
import {
  compactLibraryForStorage,
  extractYear,
  formatAuthorsSummary,
  lookupCitations,
  normalizeCslItem,
  normalizeDoi,
  parseLibraryContent,
  type CompactedLibraryPayload,
  type CslItem,
} from './model';
import {
  fetchZoteroLibrary,
  ZoteroApiError,
  type ZoteroLibraryType,
} from './zotero-api';

const STORAGE_KEY = 'library.index.v1';
const ATTACHMENT_READ_CHUNK = 18000;
const ATTACHMENT_WRITE_MAX_BYTES = 400 * 1024;
const PICK_MAX_ITEMS = 200;

interface PluginSettings {
  libraryPath: string;
  zoteroLibraryType: ZoteroLibraryType;
  zoteroLibraryId: string;
  zoteroCollectionKey: string;
  defaultStyle: CitationStyleId;
  enableDecorations: boolean;
}

interface SidebarCitationEntry {
  citekey: string;
  resolved: boolean;
  occurrences: number;
  title: string;
  authors: string;
  year: string;
  venue: string;
  type: string;
  doi: string;
  url: string;
  formatted: string;
}

interface HeaderUploadTransfer {
  transferId: string;
  name: string;
  total: number;
  chunks: Uint8Array[];
  received: number;
}

type ResearchPaperAvailability = 'available' | 'unknown' | 'unavailable';

function readErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  return '';
}

function readErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 8192;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function concatUint8Arrays(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function normalizeSettings(raw: Record<string, unknown> | undefined): PluginSettings {
  const pathVal = raw?.['library.path'] ?? raw?.libraryPath;
  const typeVal = raw?.['zotero.library-type'] ?? raw?.zoteroLibraryType;
  const idVal = raw?.['zotero.library-id'] ?? raw?.zoteroLibraryId;
  const collVal = raw?.['zotero.collection-key'] ?? raw?.zoteroCollectionKey;
  const styleVal = raw?.['format.default-style'] ?? raw?.defaultStyle;
  const decoVal = raw?.['format.enable-decorations'] ?? raw?.enableDecorations;
  return {
    libraryPath: typeof pathVal === 'string' ? pathVal.trim() : '',
    zoteroLibraryType: typeVal === 'groups' ? 'groups' : 'users',
    zoteroLibraryId: typeof idVal === 'string' ? idVal.trim() : '',
    zoteroCollectionKey: typeof collVal === 'string' ? collVal.trim() : '',
    defaultStyle: normalizeStyleId(typeof styleVal === 'string' ? styleVal : undefined),
    enableDecorations: decoVal !== false,
  };
}

function itemTypeLabel(type: string): string {
  switch (type) {
    case 'article-journal':
      return '期刊论文';
    case 'paper-conference':
      return '会议论文';
    case 'book':
    case 'chapter':
      return '专著';
    case 'thesis':
      return '学位论文';
    case 'webpage':
      return '网页';
    case 'report':
      return '报告';
    default:
      return '文献';
  }
}

export default async function activate(tano: TanoPluginApi) {
  let settings: PluginSettings = normalizeSettings((await tano.context()).settings);
  let items: CslItem[] = [];
  let byKey = new Map<string, CslItem>();
  let librarySource = 'none';
  let sourcePath = '';
  let sourceFileId = '';
  let updatedAt = '';
  let compaction: CompactedLibraryPayload['compaction'] = 'full';
  let statusNotice = '';
  let busy = false;

  let activeFileId = '';
  let activeDocPath = '';
  let activeCitations: SidebarCitationEntry[] = [];
  let researchPaperAvailability: ResearchPaperAvailability = 'unknown';

  let activeUpload: HeaderUploadTransfer | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  function rebuildIndex(nextItems: CslItem[]) {
    items = nextItems;
    byKey = new Map(items.map((item) => [item.id, item]));
  }

  async function restoreFromStorage() {
    try {
      const saved = (await tano.storage.get(STORAGE_KEY)) as Partial<CompactedLibraryPayload> | null;
      if (saved && saved.version === 1 && Array.isArray(saved.items)) {
        const restored = saved.items
          .map((entry, idx) => normalizeCslItem(entry, idx))
          .filter((entry): entry is CslItem => entry !== null);
        rebuildIndex(restored);
        librarySource = typeof saved.source === 'string' ? saved.source : 'cache';
        sourcePath = typeof saved.sourcePath === 'string' ? saved.sourcePath : '';
        sourceFileId = typeof saved.sourceFileId === 'string' ? saved.sourceFileId : '';
        updatedAt = typeof saved.updatedAt === 'string' ? saved.updatedAt : '';
        compaction = saved.compaction ?? 'full';
      }
    } catch {
      // Ignore corrupt or empty storage; library stays empty until next load.
    }
  }

  async function persistToStorage() {
    const payload = compactLibraryForStorage(items, {
      source: librarySource,
      ...(sourcePath ? { sourcePath } : {}),
      ...(sourceFileId ? { sourceFileId } : {}),
      updatedAt,
    });
    compaction = payload.compaction;
    try {
      await tano.storage.set(STORAGE_KEY, payload as unknown as PluginJson);
    } catch (error) {
      const code = readErrorCode(error);
      if (code === 'QUOTA_EXCEEDED') {
        statusNotice = '本机缓存达到 256 KiB 上限，当前仅保留内存索引，下次打开需重新加载。';
      }
    }
  }

  async function probeResearchPaperAvailability() {
    try {
      const page = await tano.objects.query({ type: 'research.paper', limit: 1 });
      if (page.items.length > 0) {
        researchPaperAvailability = 'available';
      }
    } catch (error) {
      const code = readErrorCode(error);
      if (code === 'PERMISSION_DENIED' || code === 'UNAVAILABLE') {
        researchPaperAvailability = 'unavailable';
      }
    }
  }

  async function readWorkspaceAttachmentText(fileId: string): Promise<{ path: string; text: string; bytes: number }> {
    const chunks: Uint8Array[] = [];
    let offset = 0;
    let total = 0;
    let revision: string | undefined;
    let path = '';

    while (true) {
      const res = await tano.attachments.read(fileId, offset, revision);
      path = res.path;
      revision = res.revision;
      total = res.total;
      const decoded = decodeBase64ToBytes(res.chunk);
      chunks.push(decoded);
      offset += ATTACHMENT_READ_CHUNK;
      if (offset >= total || decoded.length === 0) break;
    }

    const combined = concatUint8Arrays(chunks);
    const text = new TextDecoder('utf-8').decode(combined);
    return { path, text, bytes: combined.length };
  }

  async function loadLibraryFromAttachment(fileId: string, notifyUser = true) {
    busy = true;
    await renderAllViews();
    try {
      const { path, text } = await readWorkspaceAttachmentText(fileId);
      const parsed = parseLibraryContent(text, path);
      rebuildIndex(parsed.items);
      librarySource = 'workspace-file';
      sourcePath = path;
      sourceFileId = fileId;
      updatedAt = new Date().toISOString();
      await persistToStorage();
      try {
        if (path && settings.libraryPath !== path) {
          await tano.settings.set('library.path', path);
          settings = { ...settings, libraryPath: path };
        }
      } catch {
        // Ignore settings_forbidden for user-scoped or read-only workspaces.
      }
      statusNotice = parsed.warnings.length
        ? `已加载 ${parsed.items.length} 条文献（${parsed.warnings.length} 条解析提示）。`
        : `已从工作区文件 ${path} 加载 ${parsed.items.length} 条文献。`;
      if (notifyUser) {
        await tano.ui.toast(statusNotice, 'success');
      }
    } catch (error) {
      statusNotice = `读取工作区文献文件失败：${readErrorMessage(error)}`;
      if (notifyUser) {
        await tano.ui.toast(statusNotice, 'error');
      }
    } finally {
      busy = false;
      await refreshActiveDocument();
      await renderAllViews();
    }
  }

  async function handleImportedBytes(name: string, bytes: Uint8Array) {
    busy = true;
    statusNotice = `正在解析 ${name}…`;
    await renderAllViews();
    try {
      const text = new TextDecoder('utf-8').decode(bytes);
      const parsed = parseLibraryContent(text, name);
      rebuildIndex(parsed.items);
      librarySource = 'imported-file';
      sourcePath = name;
      sourceFileId = '';
      updatedAt = new Date().toISOString();

      let saveNote = '';
      if (bytes.length > ATTACHMENT_WRITE_MAX_BYTES) {
        saveNote = `文件体积 ${(bytes.length / 1024).toFixed(0)} KiB 超过 400 KiB 单次写入上限，已载入检索索引；如需持久化原文件，请自行放入工作区目录。`;
      } else {
        try {
          const mimeType = name.toLowerCase().endsWith('.json') ? 'application/json' : 'text/plain';
          const written = await tano.attachments.write({
            name,
            contentBase64: encodeBytesToBase64(bytes),
            mimeType,
          });
          sourcePath = written.path;
          librarySource = 'workspace-file';
          saveNote = `已保存到工作区：${written.path}。`;
          try {
            await tano.settings.set('library.path', written.path);
            settings = { ...settings, libraryPath: written.path };
          } catch {
            // User-scoped plugins or read-only workspaces cannot write workspace settings.
          }
        } catch (writeError) {
          const code = readErrorCode(writeError);
          saveNote =
            code === 'READ_ONLY'
              ? '当前工作区为只读，已仅载入本机检索索引。'
              : `已载入本机检索索引（未能写入工作区附件：${readErrorMessage(writeError)}）。`;
        }
      }

      await persistToStorage();
      const warnSuffix = parsed.warnings.length ? `（${parsed.warnings.length} 条解析提示）` : '';
      statusNotice = `已导入 ${parsed.items.length} 条文献${warnSuffix}。${saveNote}`;
      await tano.ui.toast(statusNotice, bytes.length > ATTACHMENT_WRITE_MAX_BYTES ? 'warning' : 'success');
    } catch (error) {
      statusNotice = `导入失败：${readErrorMessage(error)}`;
      await tano.ui.toast(statusNotice, 'error');
    } finally {
      busy = false;
      await refreshActiveDocument();
      await renderAllViews();
    }
  }

  async function syncFromZotero(notifyUser = true) {
    if (!settings.zoteroLibraryId) {
      const msg = '请先在插件设置中填写 Zotero 用户 ID 或群组 ID（非密钥），并在「服务连接与凭据」中配置 https://api.zotero.org 的 Bearer API Key。';
      statusNotice = msg;
      await renderAllViews();
      if (notifyUser) await tano.ui.toast(msg, 'warning');
      return;
    }
    busy = true;
    statusNotice = '正在从 Zotero 在线库分页拉取文献…';
    await renderAllViews();
    try {
      const result = await fetchZoteroLibrary(tano.connections, {
        libraryType: settings.zoteroLibraryType,
        libraryId: settings.zoteroLibraryId,
        collectionKey: settings.zoteroCollectionKey || undefined,
      });
      rebuildIndex(result.items);
      librarySource = 'zotero-api';
      sourcePath = `${settings.zoteroLibraryType}/${settings.zoteroLibraryId}${settings.zoteroCollectionKey ? `/collections/${settings.zoteroCollectionKey}` : ''}`;
      sourceFileId = '';
      updatedAt = new Date().toISOString();
      await persistToStorage();
      const truncNote = result.truncated ? '（已达单次同步页数上限，可按集合 Key 缩小范围）' : '';
      statusNotice = `已从 Zotero 同步 ${result.items.length} 条文献（共 ${result.pagesFetched} 页）${truncNote}。`;
      if (notifyUser) await tano.ui.toast(statusNotice, 'success');
    } catch (error) {
      if (error instanceof ZoteroApiError) {
        statusNotice = error.message;
      } else {
        const code = readErrorCode(error);
        statusNotice =
          code === 'PERMISSION_DENIED' || code === 'UNAVAILABLE'
            ? 'Zotero 服务连接未配置或当前宿主不支持凭据代理，请在「服务连接与凭据」中检查 https://api.zotero.org 配置。'
            : `同步 Zotero 失败：${readErrorMessage(error)}`;
      }
      if (notifyUser) await tano.ui.toast(statusNotice, 'error');
    } finally {
      busy = false;
      await refreshActiveDocument();
      await renderAllViews();
    }
  }

  async function refreshActiveDocument() {
    if (disposed) return;
    try {
      const editor = await tano.editor.active();
      if (!editor) {
        if (activeFileId) {
          await tano.editor.clearDecorations(activeFileId).catch(() => {});
        }
        activeFileId = '';
        activeDocPath = '';
        activeCitations = [];
        return;
      }

      const previousFileId = activeFileId;
      activeFileId = editor.fileId;
      activeDocPath = editor.path;
      if (previousFileId && previousFileId !== activeFileId) {
        await tano.editor.clearDecorations(previousFileId).catch(() => {});
      }

      const doc = await tano.documents.read(editor.fileId);
      const extracted = extractCitations(doc.content);
      const counts = new Map<string, number>();
      for (const occ of extracted.occurrences) {
        counts.set(occ.citekey, (counts.get(occ.citekey) ?? 0) + 1);
      }

      const resolvedItems = extracted.orderedCitekeys
        .map((key) => byKey.get(key))
        .filter((item): item is CslItem => item !== undefined);
      const formatted = formatBibliography(resolvedItems, settings.defaultStyle, {
        sort: 'appearance',
        numbered: true,
      });
      const formattedByKey = new Map(formatted.entries.map((entry) => [entry.id, entry.text]));

      activeCitations = extracted.orderedCitekeys.map((citekey) => {
        const meta = byKey.get(citekey);
        if (!meta) {
          return {
            citekey,
            resolved: false,
            occurrences: counts.get(citekey) ?? 1,
            title: '',
            authors: '',
            year: '',
            venue: '',
            type: '',
            doi: '',
            url: '',
            formatted: '',
          };
        }
        return {
          citekey,
          resolved: true,
          occurrences: counts.get(citekey) ?? 1,
          title: meta.title || meta.id,
          authors: formatAuthorsSummary(meta.author),
          year: extractYear(meta),
          venue: meta['container-title'] ?? meta.publisher ?? '',
          type: itemTypeLabel(meta.type),
          doi: meta.DOI ?? '',
          url: meta.URL ?? '',
          formatted: formattedByKey.get(citekey) ?? '',
        };
      });

      if (settings.enableDecorations) {
        const decorations = buildMissingCitationDecorations(extracted.occurrences, byKey, 'open-library');
        await tano.editor.setDecorations(editor.fileId, decorations).catch(() => {});
      } else {
        await tano.editor.clearDecorations(editor.fileId).catch(() => {});
      }
    } catch {
      // Active document may be unavailable during workspace switch; keep UI resilient.
    }
  }

  function scheduleRefresh() {
    if (disposed) return;
    if (refreshTimer !== undefined) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      void refreshActiveDocument().then(() => renderAllViews());
    }, 180);
  }

  async function updateLibraryHeader() {
    const status = busy
      ? '处理中…'
      : items.length
        ? `${items.length} 条文献`
        : '未加载';
    await tano.views
      .setHeader('library', {
        title: sourcePath ? `文献库 · ${sourcePath}` : '文献库',
        status,
        actions: [
          { id: 'import', label: '导入 .bib / .json', icon: 'open', accept: '.bib,.json' },
          { id: 'sync-zotero', label: '同步 Zotero', disabled: busy },
          { id: 'reload', label: '重新加载', disabled: busy, group: '文献库' },
          { id: 'insert', label: '插入引用', disabled: !items.length, group: '写作' },
          { id: 'bibliography', label: '生成参考文献', disabled: !items.length, group: '写作' },
        ],
      })
      .catch(() => {});
  }

  async function renderAllViews() {
    if (disposed) return;
    await updateLibraryHeader();

    const sidebarState = {
      activeFileId,
      activeDocPath,
      libraryCount: items.length,
      librarySource,
      sourcePath,
      style: settings.defaultStyle,
      busy,
      statusNotice,
      canCreatePaperObject: researchPaperAvailability !== 'unavailable',
      citations: activeCitations,
    };

    const libraryState = {
      libraryCount: items.length,
      librarySource,
      sourcePath,
      sourceFileId,
      updatedAt,
      compaction,
      style: settings.defaultStyle,
      busy,
      statusNotice,
      zoteroConfigured: Boolean(settings.zoteroLibraryId),
      zoteroTarget: settings.zoteroLibraryId
        ? `${settings.zoteroLibraryType}/${settings.zoteroLibraryId}${settings.zoteroCollectionKey ? `/${settings.zoteroCollectionKey}` : ''}`
        : '',
      libraryPathSetting: settings.libraryPath,
      canCreatePaperObject: researchPaperAvailability !== 'unavailable',
      items: items.slice(0, 500).map((item) => ({
        id: item.id,
        title: item.title || item.id,
        authors: formatAuthorsSummary(item.author),
        year: extractYear(item),
        venue: item['container-title'] ?? item.publisher ?? '',
        type: itemTypeLabel(item.type),
        doi: item.DOI ?? '',
        url: item.URL ?? '',
      })),
    };

    await Promise.all([
      tano.views.renderCustom('citations', sidebarState as unknown as PluginJson).catch(() => {}),
      tano.views.renderCustom('library', libraryState as unknown as PluginJson).catch(() => {}),
    ]);
  }

  function buildPickItems(sourceItems: readonly CslItem[], excludeIds?: ReadonlySet<string>) {
    const filtered = excludeIds ? sourceItems.filter((item) => !excludeIds.has(item.id)) : sourceItems;
    return filtered.map((item) => {
      const year = extractYear(item);
      const authors = formatAuthorsSummary(item.author, 3);
      const venue = item['container-title'] ?? item.publisher ?? '';
      const label = (item.title || item.id).slice(0, 118);
      const description = `@${item.id}${year ? ` · ${year}` : ''}`.slice(0, 158);
      const detail = [authors, venue, item.DOI ? `DOI:${item.DOI}` : ''].filter(Boolean).join(' · ').slice(0, 238);
      return {
        id: item.id,
        label,
        description,
        ...(detail ? { detail } : {}),
      };
    });
  }

  async function pickCitekeysInteractive(): Promise<string[] | null> {
    let pool = items;
    if (pool.length > PICK_MAX_ITEMS - 2) {
      const keyword = await tano.ui.prompt({
        title: '筛选文献库',
        message: `当前文献库共 ${pool.length} 条，超过选择框单次 200 条上限。输入关键词缩小范围，留空显示前 ${PICK_MAX_ITEMS - 2} 条。`,
        placeholder: '输入标题、作者、年份或 citekey…',
        confirmLabel: '筛选',
      });
      if (keyword === null) return null;
      pool = keyword.trim() ? lookupCitations(items, { query: keyword.trim(), limit: PICK_MAX_ITEMS - 2 }) : items.slice(0, PICK_MAX_ITEMS - 2);
      if (!pool.length) {
        await tano.ui.toast(`未找到匹配「${keyword.trim()}」的文献`, 'warning');
        return null;
      }
    }

    const pickOptions = buildPickItems(pool).slice(0, PICK_MAX_ITEMS - 1);
    const hasMulti = pool.length >= 2;
    const firstChoice = await tano.ui.pick({
      title: '插入文献引用',
      placeholder: '输入标题、作者、年份或 citekey 模糊搜索…',
      items: [
        ...(hasMulti
          ? [
              {
                id: '__multi__',
                label: '多选插入多条引用…',
                description: '生成 [@a; @b]',
                detail: '连续选择多条文献后合并插入为一组 Pandoc 引用',
              },
            ]
          : []),
        ...pickOptions,
      ],
    });

    if (!firstChoice) return null;
    if (firstChoice !== '__multi__') return [firstChoice];

    const selected: string[] = [];
    const selectedSet = new Set<string>();
    while (selected.length < 20) {
      const remaining = buildPickItems(pool, selectedSet).slice(0, PICK_MAX_ITEMS - 1);
      if (!remaining.length) break;
      const doneOption = selected.length
        ? [
            {
              id: '__done__',
              label: `完成并插入（已选 ${selected.length} 条）`,
              description: formatPandocCitation(selected).slice(0, 158),
            },
          ]
        : [];
      const next = await tano.ui.pick({
        title: selected.length ? `继续选择引用（已选 ${selected.length} 条）` : '多选引用：选择第 1 条文献',
        placeholder: '输入关键词筛选，选完后点击顶部「完成并插入」…',
        items: [...doneOption, ...remaining],
      });
      if (!next) {
        return selected.length ? selected : null;
      }
      if (next === '__done__') break;
      selected.push(next);
      selectedSet.add(next);
    }

    return selected.length ? selected : null;
  }

  async function insertCitekeysIntoEditor(citekeys: readonly string[], explicitFileId?: string) {
    const syntax = formatPandocCitation(citekeys);
    if (!syntax) throw new Error('citekey 不能为空');

    if (explicitFileId) {
      const doc = await tano.documents.read(explicitFileId);
      const separator = doc.content.length > 0 && !/\s$/.test(doc.content) ? ' ' : '';
      const insertText = `${separator}${syntax}`;
      const result = await tano.documents.edit(
        explicitFileId,
        [{ from: doc.content.length, to: doc.content.length, insert: insertText }],
        doc.hash,
      );
      await refreshActiveDocument();
      await renderAllViews();
      return { syntax, fileId: explicitFileId, hash: result.hash, status: result.status };
    }

    const active = await tano.editor.active();
    if (!active) {
      throw new Error('请先打开一篇可编辑的 Markdown 文档');
    }
    if (active.readOnly) {
      throw new Error('当前文档为只读，无法插入引用');
    }
    const result = await tano.editor.insert(syntax);
    await refreshActiveDocument();
    await renderAllViews();
    return { syntax, fileId: result.fileId, hash: result.hash, status: result.status };
  }

  async function runGenerateBibliography(targetFileId?: string, styleOverride?: CitationStyleId) {
    const fileId = targetFileId || (await tano.editor.active())?.fileId;
    if (!fileId) {
      await tano.ui.toast('请先打开一篇 Markdown 文档再生成参考文献', 'warning');
      return;
    }

    const doc = await tano.documents.read(fileId);
    const extracted = extractCitations(doc.content);
    if (!extracted.orderedCitekeys.length) {
      await tano.ui.toast('当前文档未检测到 [@citekey] 引用', 'info');
      return;
    }

    const resolved: CslItem[] = [];
    const missing: string[] = [];
    for (const key of extracted.orderedCitekeys) {
      const found = byKey.get(key);
      if (found) resolved.push(found);
      else missing.push(key);
    }

    if (!resolved.length) {
      await tano.ui.toast(`当前文档的 ${missing.length} 条引用均未在文献库中找到，请先加载文献库`, 'warning');
      return;
    }

    const style = styleOverride ?? settings.defaultStyle;
    const formatted = formatBibliography(resolved, style, {
      sort: style === 'apa-7' ? 'author' : 'appearance',
      numbered: true,
    });
    const upsert = upsertBibliographySection(doc.content, formatted.text);
    if (!upsert.changed || !upsert.edit) {
      await tano.ui.toast('参考文献区已是最新内容，无需更改', 'info');
      return;
    }

    try {
      await tano.documents.edit(fileId, [upsert.edit], doc.hash);
      const styleName = style === 'apa-7' ? 'APA 7' : 'GB/T 7714-2015';
      const missingNote = missing.length ? `（另有 ${missing.length} 条引用未找到）` : '';
      await tano.ui.toast(
        `${upsert.replacedExisting ? '已更新' : '已生成'} ${resolved.length} 条 ${styleName} 参考文献${missingNote}`,
        missing.length ? 'warning' : 'success',
      );
      await refreshActiveDocument();
      await renderAllViews();
    } catch (error) {
      const code = readErrorCode(error);
      if (code === 'CONFLICT' || code === 'STALE_BASELINE') {
        await tano.ui.toast('文档刚刚发生外部修改，为避免覆盖请重新执行「生成参考文献」。', 'warning');
      } else if (code === 'READ_ONLY') {
        await tano.ui.toast('当前文档为只读，无法写入参考文献。', 'error');
      } else {
        await tano.ui.toast(`生成参考文献失败：${readErrorMessage(error)}`, 'error');
      }
    }
  }

  async function runCreatePaperObject(citekey?: string) {
    if (researchPaperAvailability === 'unavailable') {
      await tano.ui.toast('当前工作区未启用「研究工作台」（research.paper），无法创建论文对象。', 'warning');
      return;
    }

    let target: CslItem | undefined = citekey ? byKey.get(citekey) : undefined;
    if (!target) {
      const candidateKeys = activeCitations.filter((c) => c.resolved).map((c) => c.citekey);
      const pool = candidateKeys.length
        ? candidateKeys.map((key) => byKey.get(key)!).filter(Boolean)
        : items.slice(0, PICK_MAX_ITEMS);
      if (!pool.length) {
        await tano.ui.toast('请先加载文献库再创建论文对象', 'warning');
        return;
      }
      const chosen = await tano.ui.pick({
        title: '选择要创建论文对象的文献',
        placeholder: '搜索标题、作者、年份或 citekey…',
        items: buildPickItems(pool).slice(0, PICK_MAX_ITEMS),
      });
      if (!chosen) return;
      target = byKey.get(chosen);
    }
    if (!target) {
      await tano.ui.toast(`文献库中未找到 @${citekey ?? ''}`, 'warning');
      return;
    }

    const doi = normalizeDoi(target.DOI);
    const title = (target.title || target.id).slice(0, 200);
    const yearStr = extractYear(target);
    const yearNum = yearStr ? Number(yearStr) : undefined;

    // Deduplicate by DOI first, then fallback to exact title match
    try {
      if (doi) {
        const byNormalized = await tano.objects.query({
          type: 'research.paper',
          properties: { doi },
          limit: 1,
        });
        if (byNormalized.items.length > 0) {
          researchPaperAvailability = 'available';
          await tano.ui.toast(`已存在相同 DOI 的论文对象：${byNormalized.items[0]!.object.name}`, 'info');
          await renderAllViews();
          return;
        }
        if (target.DOI && target.DOI !== doi) {
          const byRaw = await tano.objects.query({
            type: 'research.paper',
            properties: { doi: target.DOI },
            limit: 1,
          });
          if (byRaw.items.length > 0) {
            researchPaperAvailability = 'available';
            await tano.ui.toast(`已存在相同 DOI 的论文对象：${byRaw.items[0]!.object.name}`, 'info');
            await renderAllViews();
            return;
          }
        }
      } else {
        const byTitle = await tano.objects.query({
          type: 'research.paper',
          query: title,
          limit: 20,
        });
        const existing = byTitle.items.find(
          (row) => row.object.name.trim().toLowerCase() === title.trim().toLowerCase(),
        );
        if (existing) {
          researchPaperAvailability = 'available';
          await tano.ui.toast(`已存在同名论文对象：${existing.object.name}`, 'info');
          await renderAllViews();
          return;
        }
      }
    } catch (error) {
      const code = readErrorCode(error);
      if (code === 'PERMISSION_DENIED' || code === 'UNAVAILABLE') {
        researchPaperAvailability = 'unavailable';
        await renderAllViews();
        await tano.ui.toast('当前工作区不支持查询对象，无法创建论文对象。', 'warning');
        return;
      }
    }

    const descriptionLines = [
      `citekey: @${target.id}`,
      ...(target.author?.length ? [`作者：${formatAuthorsSummary(target.author, 6)}`] : []),
      ...(target['container-title'] ? [`出处：${target['container-title']}`] : []),
      ...(target.URL ? [`链接：${target.URL}`] : []),
    ];
    const properties: Record<string, unknown> = {};
    if (yearNum !== undefined && Number.isFinite(yearNum)) properties.year = yearNum;
    if (doi) properties.doi = doi;

    try {
      const created = await tano.objects.create({
        type: 'research.paper',
        name: title,
        description: descriptionLines.join('\n').slice(0, 2000),
        archived: false,
        properties,
      });
      researchPaperAvailability = 'available';
      await tano.ui.toast(`已创建论文对象：${created.name}`, 'success');
      await renderAllViews();
    } catch (error) {
      const code = readErrorCode(error);
      const message = readErrorMessage(error);
      if (
        code === 'NOT_FOUND' ||
        code === 'UNAVAILABLE' ||
        message.includes('research.paper') ||
        message.includes('未启用') ||
        message.includes('领域插件')
      ) {
        researchPaperAvailability = 'unavailable';
        await renderAllViews();
        await tano.ui.toast('请先在插件市场启用「研究工作台」（提供 research.paper），已隐藏创建论文对象入口。', 'warning');
        return;
      }
      await tano.ui.toast(`创建论文对象失败：${message}`, 'error');
    }
  }

  // ---- Register cross-module / Agent capabilities (`services`) ----
  await tano.services.register('citations.lookup', async (payload) => {
    const req = (payload && typeof payload === 'object' && !Array.isArray(payload)
      ? payload
      : {}) as Record<string, unknown>;
    const matched = lookupCitations(items, {
      citekey: typeof req.citekey === 'string' ? req.citekey : undefined,
      doi: typeof req.doi === 'string' ? req.doi : undefined,
      query: typeof req.query === 'string' ? req.query : undefined,
      limit: typeof req.limit === 'number' ? req.limit : 20,
    });
    return {
      items: matched as unknown as PluginJson[],
      total: matched.length,
    };
  });

  await tano.services.register('citations.format', async (payload) => {
    const req = (payload && typeof payload === 'object' && !Array.isArray(payload)
      ? payload
      : {}) as Record<string, unknown>;
    const rawItems = Array.isArray(req.items) ? req.items : [];
    const normalized = rawItems
      .map((entry, idx) => normalizeCslItem(entry, idx))
      .filter((entry): entry is CslItem => entry !== null);
    const result = formatBibliography(normalized, typeof req.style === 'string' ? req.style : settings.defaultStyle, {
      sort: req.sort === 'author' ? 'author' : 'appearance',
      numbered: typeof req.numbered === 'boolean' ? req.numbered : true,
    });
    return result as unknown as PluginJson;
  });

  // ---- Register Agent context provider (@文献) & assistant tools ----
  await tano.assistant.registerContextProvider('literature', async (_query, ctx) => {
    const fileId = ctx.activeFileId || (await tano.editor.active())?.fileId;
    if (!fileId) {
      return {
        title: '当前文档引用文献',
        content: '当前没有打开的 Markdown 文档。',
      };
    }
    const doc = await tano.documents.read(fileId);
    const extracted = extractCitations(doc.content);
    if (!extracted.orderedCitekeys.length) {
      return {
        title: `引用文献（${doc.path}）`,
        content: `文档 ${doc.path} 中未检测到 [@citekey] 引用。当前已加载文献库共 ${items.length} 条。`,
      };
    }

    const lines: string[] = [`文档：${doc.path}`, `共引用 ${extracted.orderedCitekeys.length} 条文献：`, ''];
    const missing: string[] = [];
    for (let idx = 0; idx < extracted.orderedCitekeys.length; idx++) {
      const key = extracted.orderedCitekeys[idx]!;
      const meta = byKey.get(key);
      if (!meta) {
        missing.push(key);
        continue;
      }
      const year = extractYear(meta);
      const authors = formatAuthorsSummary(meta.author, 4);
      const venue = meta['container-title'] ?? meta.publisher ?? '';
      lines.push(
        `- [@${meta.id}] ${meta.title || meta.id}` +
          `${authors ? `｜作者：${authors}` : ''}` +
          `${year ? `｜年份：${year}` : ''}` +
          `${venue ? `｜出处：${venue}` : ''}` +
          `${meta.DOI ? `｜DOI：${meta.DOI}` : ''}`,
      );
    }
    if (missing.length) {
      lines.push('', `未在文献库中解析的 citekey：${missing.map((k) => `@${k}`).join(', ')}`);
    }
    return {
      title: `引用文献（${extracted.orderedCitekeys.length} 条）`,
      content: lines.join('\n').slice(0, 11500),
      metadata: {
        fileId,
        path: doc.path,
        citedCount: extracted.orderedCitekeys.length,
        missingCount: missing.length,
      },
    };
  });

  await tano.assistant.registerTool('search_citations', async (args) => {
    const matched = lookupCitations(items, {
      query: typeof args.query === 'string' ? args.query : undefined,
      citekey: typeof args.citekey === 'string' ? args.citekey : undefined,
      doi: typeof args.doi === 'string' ? args.doi : undefined,
      limit: typeof args.limit === 'number' ? Math.min(50, Math.max(1, args.limit)) : 10,
    });
    return {
      items: matched as unknown as PluginJson[],
      total: matched.length,
      librarySize: items.length,
      source: librarySource,
    };
  });

  await tano.assistant.registerTool('insert_citation', async (args, ctx) => {
    const rawKeys = Array.isArray(args.citekeys)
      ? args.citekeys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
      : [];
    if (!rawKeys.length) {
      throw new Error('请至少提供一个有效的 citekey');
    }
    const targetFileId = typeof args.fileId === 'string' && args.fileId.trim() ? args.fileId.trim() : undefined;
    const outcome = await insertCitekeysIntoEditor(rawKeys, targetFileId);
    const unresolved = rawKeys.filter((k) => !byKey.has(k.trim().replace(/^@+/, '')));
    return {
      inserted: outcome.syntax,
      fileId: outcome.fileId,
      status: outcome.status,
      workspaceId: ctx.workspaceId,
      ...(unresolved.length ? { warning: `以下 citekey 尚未在文献库中找到：${unresolved.join(', ')}` } : {}),
    };
  });

  // ---- Register Commands ----
  await tano.commands.register('insert-citation', async () => {
    if (!items.length) {
      await tano.ui.toast('文献库为空，请先导入 .bib / .json 或同步 Zotero。', 'warning');
      await tano.views.open('library');
      return;
    }
    const chosen = await pickCitekeysInteractive();
    if (!chosen?.length) return;
    try {
      const outcome = await insertCitekeysIntoEditor(chosen);
      await tano.ui.toast(`已插入引用 ${outcome.syntax}`, 'success');
    } catch (error) {
      await tano.ui.toast(readErrorMessage(error), 'error');
    }
  });

  await tano.commands.register('generate-bibliography', async (context) => {
    await runGenerateBibliography(context?.fileId);
  });

  await tano.commands.register('create-paper-object', async () => {
    await runCreatePaperObject();
  });

  await tano.commands.register('open-library', async (context) => {
    if (!context?.viewAlreadyOpen) {
      await tano.views.open('library');
    }
    if (context?.fileId) {
      await loadLibraryFromAttachment(context.fileId, true);
    } else {
      await renderAllViews();
    }
  });

  await tano.commands.register('sync-zotero', async () => {
    await syncFromZotero(true);
  });

  await tano.commands.register('reload-library', async () => {
    if (sourceFileId) {
      await loadLibraryFromAttachment(sourceFileId, true);
    } else if (settings.zoteroLibraryId) {
      await syncFromZotero(true);
    } else if (settings.libraryPath) {
      const msg = `已配置路径 ${settings.libraryPath}。由于附件读取需要文件 ID，请在左侧文件树中点击该 .bib 文件完成首次绑定，或点击「文献库」页眉导入按钮。`;
      statusNotice = msg;
      await renderAllViews();
      await tano.ui.toast(msg, 'info');
    } else {
      await tano.ui.toast('尚未配置工作区文献文件或 Zotero 库，请先导入 .bib / .json。', 'info');
      await tano.views.open('library');
    }
  });

  // ---- View message bridges (`citations` sidebar & `library` tab) ----
  const unsubCitationsMsg = tano.views.onMessage('citations', async (message) => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    const msg = message as Record<string, unknown>;
    if (msg.type === 'ready' || msg.type === 'refresh') {
      await refreshActiveDocument();
      await renderAllViews();
    } else if (msg.type === 'insert-citation') {
      if (!items.length) {
        await tano.ui.toast('文献库为空，请先导入 .bib / .json 或同步 Zotero。', 'warning');
        await tano.views.open('library');
        return;
      }
      const chosen = await pickCitekeysInteractive();
      if (chosen?.length) {
        try {
          await insertCitekeysIntoEditor(chosen);
        } catch (error) {
          await tano.ui.toast(readErrorMessage(error), 'error');
        }
      }
    } else if (msg.type === 'generate-bibliography') {
      const style = typeof msg.style === 'string' ? normalizeStyleId(msg.style) : settings.defaultStyle;
      await runGenerateBibliography(activeFileId || undefined, style);
    } else if (msg.type === 'create-paper' && typeof msg.citekey === 'string') {
      await runCreatePaperObject(msg.citekey);
    } else if (msg.type === 'open-library') {
      await tano.views.open('library');
      await renderAllViews();
    } else if (msg.type === 'set-style' && typeof msg.style === 'string') {
      const nextStyle = normalizeStyleId(msg.style);
      settings = { ...settings, defaultStyle: nextStyle };
      try {
        await tano.settings.set('format.default-style', nextStyle);
      } catch {
        // Keep in-session preference even if workspace settings are read-only.
      }
      await refreshActiveDocument();
      await renderAllViews();
    }
  });

  const unsubLibraryMsg = tano.views.onMessage('library', async (message) => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    const msg = message as Record<string, unknown>;
    if (msg.type === 'ready') {
      await renderAllViews();
      return;
    }
    if (msg.type === 'header-action') {
      if (msg.action === 'sync-zotero') await syncFromZotero(true);
      else if (msg.action === 'reload') {
        if (sourceFileId) await loadLibraryFromAttachment(sourceFileId, true);
        else if (settings.zoteroLibraryId) await syncFromZotero(true);
        else await tano.ui.toast('请先导入 .bib / .json 或配置 Zotero 库。', 'info');
      } else if (msg.action === 'insert') {
        const chosen = await pickCitekeysInteractive();
        if (chosen?.length) {
          try {
            await insertCitekeysIntoEditor(chosen);
          } catch (error) {
            await tano.ui.toast(readErrorMessage(error), 'error');
          }
        }
      } else if (msg.action === 'bibliography') {
        await runGenerateBibliography();
      }
      return;
    }
    if (msg.type === 'header-file-start' && msg.action === 'import' && typeof msg.transferId === 'string') {
      activeUpload = {
        transferId: msg.transferId,
        name: typeof msg.name === 'string' ? msg.name : 'library.bib',
        total: 0,
        chunks: [],
        received: 0,
      };
      busy = true;
      statusNotice = `正在读取本机文件 ${activeUpload.name}…`;
      await renderAllViews();
      return;
    }
    if (msg.type === 'header-file-error' && activeUpload?.transferId === msg.transferId) {
      activeUpload = undefined;
      busy = false;
      statusNotice = `读取文件失败：${String(msg.error ?? '未知错误')}`;
      await renderAllViews();
      return;
    }
    if (
      msg.type === 'header-file' &&
      msg.action === 'import' &&
      typeof msg.transferId === 'string' &&
      typeof msg.chunk === 'string' &&
      typeof msg.total === 'number'
    ) {
      if (!activeUpload || activeUpload.transferId !== msg.transferId) {
        activeUpload = {
          transferId: msg.transferId,
          name: typeof msg.name === 'string' ? msg.name : 'library.bib',
          total: msg.total,
          chunks: [],
          received: 0,
        };
      }
      const chunkBytes = decodeBase64ToBytes(msg.chunk);
      activeUpload.total = msg.total;
      activeUpload.chunks.push(chunkBytes);
      activeUpload.received += chunkBytes.length;
      if (activeUpload.received >= activeUpload.total) {
        const completed = activeUpload;
        activeUpload = undefined;
        await handleImportedBytes(completed.name, concatUint8Arrays(completed.chunks));
      }
      return;
    }
    if (msg.type === 'insert-citekeys' && Array.isArray(msg.citekeys)) {
      const keys = msg.citekeys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0);
      if (!keys.length) return;
      try {
        const outcome = await insertCitekeysIntoEditor(keys);
        await tano.ui.toast(`已插入引用 ${outcome.syntax}`, 'success');
      } catch (error) {
        await tano.ui.toast(readErrorMessage(error), 'error');
      }
      return;
    }
    if (msg.type === 'create-paper' && typeof msg.citekey === 'string') {
      await runCreatePaperObject(msg.citekey);
      return;
    }
    if (msg.type === 'sync-zotero') {
      await syncFromZotero(true);
      return;
    }
    if (msg.type === 'generate-bibliography') {
      const style = typeof msg.style === 'string' ? normalizeStyleId(msg.style) : settings.defaultStyle;
      await runGenerateBibliography(undefined, style);
      return;
    }
    if (msg.type === 'set-style' && typeof msg.style === 'string') {
      const nextStyle = normalizeStyleId(msg.style);
      settings = { ...settings, defaultStyle: nextStyle };
      try {
        await tano.settings.set('format.default-style', nextStyle);
      } catch {
        // Ignore read-only settings.
      }
      await refreshActiveDocument();
      await renderAllViews();
      return;
    }
  });

  // ---- Subscriptions & Graceful Lifecycle ----
  const unsubEvents = tano.events.subscribe(
    (event) => {
      if (event.type === 'documents.changed' || event.type === 'workspace.changed') {
        scheduleRefresh();
      } else if (event.type === 'objects.changed') {
        void probeResearchPaperAvailability().then(() => renderAllViews());
      }
    },
    { types: ['workspace.changed', 'documents.changed', 'objects.changed'] },
  );

  const unsubSettings = tano.settings.onDidChange(async () => {
    const latest = (await tano.settings.get()) as Record<string, unknown>;
    settings = normalizeSettings(latest);
    if (!settings.enableDecorations) {
      await tano.editor.clearDecorations().catch(() => {});
    }
    await refreshActiveDocument();
    await renderAllViews();
  });

  tano.lifecycle.onDeactivate(async () => {
    disposed = true;
    if (refreshTimer !== undefined) {
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
    }
    unsubCitationsMsg();
    unsubLibraryMsg();
    unsubEvents();
    unsubSettings();
    await tano.editor.clearDecorations().catch(() => {});
  });

  // Initial hydration from storage cache and active document
  await restoreFromStorage();
  await probeResearchPaperAvailability();
  await refreshActiveDocument();
  await renderAllViews();
}
