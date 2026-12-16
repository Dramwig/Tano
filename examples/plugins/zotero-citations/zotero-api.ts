// SPDX-License-Identifier: Apache-2.0

import type { PluginConnectionRequest, PluginConnectionResponse } from '@tano.page/protocol';
import {
  generateFallbackCitekey,
  normalizeDoi,
  parseDateString,
  type CslItem,
  type CslItemType,
  type CslName,
} from './model';

export const ZOTERO_API_ORIGIN = 'https://api.zotero.org';

export type ZoteroLibraryType = 'users' | 'groups';

export interface ZoteroSyncConfig {
  libraryType: ZoteroLibraryType;
  libraryId: string;
  collectionKey?: string;
  pageSize?: number;
  maxPages?: number;
}

export type ZoteroErrorCode =
  | 'INVALID_CONFIG'
  | 'AUTH_ERROR'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'UPSTREAM_ERROR'
  | 'HTTP_ERROR'
  | 'INVALID_RESPONSE';

export class ZoteroApiError extends Error {
  readonly code: ZoteroErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(code: ZoteroErrorCode, message: string, options?: { status?: number; retryable?: boolean }) {
    super(message);
    this.name = 'ZoteroApiError';
    this.code = code;
    this.status = options?.status;
    this.retryable = options?.retryable ?? false;
  }
}

export interface ZoteroConnectionRequester {
  request(origin: string, request: PluginConnectionRequest): Promise<PluginConnectionResponse>;
}

export interface ZoteroCreator {
  creatorType?: string;
  firstName?: string;
  lastName?: string;
  name?: string;
}

export interface ZoteroRawItemData {
  key?: string;
  itemType?: string;
  title?: string;
  creators?: ZoteroCreator[];
  date?: string;
  accessDate?: string;
  publicationTitle?: string;
  proceedingsTitle?: string;
  conferenceName?: string;
  websiteTitle?: string;
  blogTitle?: string;
  bookTitle?: string;
  university?: string;
  institution?: string;
  publisher?: string;
  place?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  DOI?: string;
  url?: string;
  ISBN?: string;
  ISSN?: string;
  thesisType?: string;
  abstractNote?: string;
  extra?: string;
  language?: string;
  citationKey?: string;
}

export interface ZoteroRawEnvelope {
  key?: string;
  version?: number;
  data?: ZoteroRawItemData;
}

export interface ZoteroSyncResult {
  items: CslItem[];
  pagesFetched: number;
  truncated: boolean;
  skippedCount: number;
}

const SKIPPED_ITEM_TYPES = new Set(['attachment', 'note', 'annotation']);

function mapZoteroItemType(itemType?: string): CslItemType {
  switch (itemType) {
    case 'journalArticle':
    case 'magazineArticle':
    case 'newspaperArticle':
      return 'article-journal';
    case 'conferencePaper':
      return 'paper-conference';
    case 'book':
    case 'bookSection':
      return 'book';
    case 'thesis':
      return 'thesis';
    case 'webpage':
    case 'blogPost':
    case 'forumPost':
      return 'webpage';
    case 'report':
      return 'report';
    case 'preprint':
    case 'manuscript':
      return 'manuscript';
    default:
      return 'article-journal';
  }
}

function extractBetterBibTeXKey(extra?: string): string {
  if (!extra) return '';
  const match = /^Citation Key:\s*([^\s\r\n]+)/im.exec(extra);
  return match ? match[1]!.trim() : '';
}

function mapZoteroCreators(creators: ZoteroCreator[] | undefined, roles: readonly string[]): CslName[] {
  if (!Array.isArray(creators)) return [];
  const names: CslName[] = [];
  for (const creator of creators) {
    if (!creator || typeof creator !== 'object') continue;
    if (creator.creatorType && !roles.includes(creator.creatorType)) continue;
    const single = typeof creator.name === 'string' ? creator.name.trim() : '';
    if (single) {
      names.push({ literal: single });
      continue;
    }
    const family = typeof creator.lastName === 'string' ? creator.lastName.trim() : '';
    const given = typeof creator.firstName === 'string' ? creator.firstName.trim() : '';
    if (family || given) {
      names.push({ ...(family ? { family } : {}), ...(given ? { given } : {}) });
    }
  }
  return names;
}

export function zoteroItemToCsl(envelope: ZoteroRawEnvelope, index = 0): CslItem | null {
  const data = envelope?.data;
  if (!data || typeof data !== 'object') return null;
  if (data.itemType && SKIPPED_ITEM_TYPES.has(data.itemType)) return null;

  const title = typeof data.title === 'string' ? data.title.trim() : '';
  const author = mapZoteroCreators(data.creators, ['author', 'presenter', 'programmer', 'inventor', 'cartographer']);
  const editor = mapZoteroCreators(data.creators, ['editor', 'seriesEditor']);
  const issued = typeof data.date === 'string' ? parseDateString(data.date) : undefined;
  const accessed = typeof data.accessDate === 'string' ? parseDateString(data.accessDate) : undefined;
  const type = mapZoteroItemType(data.itemType);

  const containerTitle = (
    data.publicationTitle ??
    data.proceedingsTitle ??
    data.conferenceName ??
    data.websiteTitle ??
    data.blogTitle ??
    data.bookTitle ??
    ''
  ).trim();
  const publisher = (data.publisher ?? data.university ?? data.institution ?? '').trim();
  const publisherPlace = (data.place ?? '').trim();
  const volume = (data.volume ?? '').trim();
  const issue = (data.issue ?? '').trim();
  const page = (data.pages ?? '').trim();
  const doi = normalizeDoi(data.DOI);
  const url = (data.url ?? '').trim();
  const isbn = (data.ISBN ?? '').trim();
  const issn = (data.ISSN ?? '').trim();
  const genre = (data.thesisType ?? '').trim();
  const abstractText = (data.abstractNote ?? '').trim();
  const language = (data.language ?? '').trim();

  const bbtKey = (typeof data.citationKey === 'string' ? data.citationKey.trim() : '') || extractBetterBibTeXKey(data.extra);
  const fallbackKey = generateFallbackCitekey({ title, author, issued }, index);
  const id = bbtKey || fallbackKey || (data.key ?? envelope.key ?? `zotero-${index + 1}`);

  return {
    id,
    type,
    title,
    ...(author.length ? { author } : {}),
    ...(editor.length ? { editor } : {}),
    ...(issued ? { issued } : {}),
    ...(accessed ? { accessed } : {}),
    ...(containerTitle ? { 'container-title': containerTitle } : {}),
    ...(publisher ? { publisher } : {}),
    ...(publisherPlace ? { 'publisher-place': publisherPlace } : {}),
    ...(volume ? { volume } : {}),
    ...(issue ? { issue } : {}),
    ...(page ? { page } : {}),
    ...(doi ? { DOI: doi } : {}),
    ...(url ? { URL: url } : {}),
    ...(isbn ? { ISBN: isbn } : {}),
    ...(issn ? { ISSN: issn } : {}),
    ...(genre ? { genre } : {}),
    ...(abstractText ? { abstract: abstractText } : {}),
    ...(language ? { language } : {}),
  };
}

export function buildZoteroItemsPath(config: ZoteroSyncConfig, start: number, limit: number): string {
  const libraryType: ZoteroLibraryType = config.libraryType === 'groups' ? 'groups' : 'users';
  const libraryId = config.libraryId.trim();
  if (!/^\d{1,20}$/.test(libraryId)) {
    throw new ZoteroApiError(
      'INVALID_CONFIG',
      'Zotero 用户 ID 或群组 ID 无效，请填写纯数字 ID（可在 Zotero 网页版 Feeds/API 设置页查看）。',
    );
  }
  const collectionKey = config.collectionKey?.trim() ?? '';
  if (collectionKey && !/^[A-Za-z0-9]{4,32}$/.test(collectionKey)) {
    throw new ZoteroApiError('INVALID_CONFIG', 'Zotero 集合 Key 格式无效，应为 4–32 位字母或数字。');
  }
  const basePath = collectionKey
    ? `/${libraryType}/${libraryId}/collections/${collectionKey}/items/top`
    : `/${libraryType}/${libraryId}/items/top`;
  const params = new URLSearchParams({
    v: '3',
    format: 'json',
    limit: String(limit),
    start: String(start),
  });
  return `${basePath}?${params.toString()}`;
}

function classifyHttpError(status: number, body: string): ZoteroApiError {
  const snippet = body.trim().slice(0, 160);
  if (status === 401 || status === 403) {
    return new ZoteroApiError(
      'AUTH_ERROR',
      `Zotero 认证失败（HTTP ${status}）。请在「服务连接与凭据」中为 https://api.zotero.org 配置 Bearer API Key，并允许 GET 与 /users/ 或 /groups/ 路径前缀。`,
      { status, retryable: false },
    );
  }
  if (status === 404) {
    return new ZoteroApiError(
      'NOT_FOUND',
      '未找到指定的 Zotero 文献库或集合（HTTP 404），请检查用户 ID、群组 ID 或集合 Key。',
      { status, retryable: false },
    );
  }
  if (status === 429) {
    return new ZoteroApiError(
      'RATE_LIMITED',
      'Zotero Web API 请求过于频繁（HTTP 429），请稍后再试。',
      { status, retryable: true },
    );
  }
  if (status >= 500) {
    return new ZoteroApiError(
      'UPSTREAM_ERROR',
      `Zotero 服务器暂时不可用（HTTP ${status}），请稍后重试。`,
      { status, retryable: true },
    );
  }
  return new ZoteroApiError(
    'HTTP_ERROR',
    `Zotero API 返回异常状态码 HTTP ${status}${snippet ? `：${snippet}` : ''}`,
    { status, retryable: false },
  );
}

/**
 * Fetches paginated Zotero Web API v3 items through `connections.request` and converts them
 * to deduplicated CSL-JSON items.
 */
export async function fetchZoteroLibrary(
  connections: ZoteroConnectionRequester,
  config: ZoteroSyncConfig,
): Promise<ZoteroSyncResult> {
  const pageSize = Math.max(1, Math.min(100, config.pageSize ?? 50));
  const maxPages = Math.max(1, Math.min(40, config.maxPages ?? 20));

  const items: CslItem[] = [];
  const usedIds = new Map<string, number>();
  let pagesFetched = 0;
  let skippedCount = 0;
  let truncated = false;
  let start = 0;

  while (pagesFetched < maxPages) {
    const path = buildZoteroItemsPath(config, start, pageSize);
    const response = await connections.request(ZOTERO_API_ORIGIN, { path, method: 'GET' });
    if (response.status !== 200) {
      throw classifyHttpError(response.status, response.body ?? '');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body);
    } catch {
      throw new ZoteroApiError('INVALID_RESPONSE', 'Zotero API 返回的响应不是有效的 JSON 数组。');
    }
    if (!Array.isArray(parsed)) {
      throw new ZoteroApiError('INVALID_RESPONSE', 'Zotero API 返回结构异常，期望条目数组。');
    }

    pagesFetched++;
    for (const raw of parsed) {
      const converted = zoteroItemToCsl(raw as ZoteroRawEnvelope, items.length);
      if (!converted) {
        skippedCount++;
        continue;
      }
      const seenCount = usedIds.get(converted.id) ?? 0;
      if (seenCount > 0) {
        converted.id = `${converted.id}-${seenCount + 1}`;
      }
      usedIds.set(converted.id, seenCount + 1);
      items.push(converted);
    }

    if (parsed.length < pageSize) {
      break;
    }
    start += parsed.length;
    if (pagesFetched >= maxPages) {
      truncated = true;
    }
  }

  return { items, pagesFetched, truncated, skippedCount };
}
