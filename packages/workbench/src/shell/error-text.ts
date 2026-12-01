import { t } from '../i18n/i18n';

const NETWORK = /failed to fetch|networkerror|load failed|network request failed|err_connection|econnrefused/i;

/** Turns raw `String(error)` output into a sentence a user can act on. */
export function readableError(raw: unknown): string {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (NETWORK.test(text)) return t('暂时连不上 Tano 服务，请确认应用仍在运行后再试。');
  // Drop the JavaScript class prefix ("TypeError: …", "Error: …"); keep the message itself.
  return text.replace(/^(?:[A-Z]\w*)?Error:\s*/, '') || text;
}

/**
 * Splits "短标题：原因。后续说明" into a heading and body so notifications read
 * as title + detail. Messages without a short leading clause get `fallback`.
 */
export function splitNotice(raw: unknown, fallback: string): { title: string; detail: string } {
  const text = String(raw ?? '').trim().replace(/^(?:[A-Z]\w*)?Error:\s*/, '');
  const colon = text.search(/[：:]/);
  // Only treat it as a heading when it reads like one (not "ENOENT:" or a path).
  if (colon > 0 && colon <= 16 && /[㐀-鿿]/.test(text.slice(0, colon))) {
    const title = text.slice(0, colon).trim(), detail = text.slice(colon + 1).trim();
    // Keep the trailing guidance ("。文档仍会尝试正常保存。") when only the cause is a network error.
    const network = detail.match(/^(?:[A-Z]\w*)?Error:\s*[^。]*?(?:failed to fetch|networkerror|load failed)[^。]*(。.*)?$/i);
    return { title, detail: network ? readableError('Failed to fetch') + (network[1]?.slice(1) ?? '') : readableError(detail) };
  }
  return { title: fallback, detail: readableError(text) };
}
