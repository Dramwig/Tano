// SPDX-License-Identifier: Apache-2.0
/**
 * Pure-JS Worker-safe Evernote ENEX parser + MD5 hash matcher (zero DOMParser dependency).
 * Supports embedded base64 `<resource>` attachments > 400 KiB via pipeline chunked staging.
 */

export interface ParsedEnexResource {
  mime: string;
  base64: string;
  fileName?: string;
  md5Hex: string;
}

export interface ParsedEnexNote {
  title: string;
  enml: string;
  resources: ParsedEnexResource[];
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

function stripCdata(raw: string): string {
  const match = raw.match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
  return match ? match[1]! : decodeXmlEntities(raw);
}

/** RFC 1321 MD5 for matching Evernote `<en-media hash="...">` against `<resource>` binary payloads. */
export function md5Bytes(bytes: Uint8Array): string {
  const K = new Uint32Array([
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
  ]);
  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 8) >> 6) * 64 + 64;
  const padded = new Uint8Array(padLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padLen - 8, bitLen >>> 0, true);
  view.setUint32(padLen - 4, Math.floor(bitLen / 0x100000000), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let offset = 0; offset < padLen; offset += 64) {
    const M = new Uint32Array(16);
    for (let j = 0; j < 16; j++) M[j] = view.getUint32(offset + j * 4, true);
    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;
    for (let i = 0; i < 64; i++) {
      let F: number;
      let g: number;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      F = (F + A + K[i]! + M[g]!) >>> 0;
      A = D;
      D = C;
      C = B;
      const shift = S[i]!;
      B = (B + ((F << shift) | (F >>> (32 - shift)))) >>> 0;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return [...out].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function decodeBase64(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function parseEnexXml(xml: string): ParsedEnexNote[] {
  if (!/<en-export\b/i.test(xml)) {
    throw new Error('XML 文件格式无效：缺少 <en-export> 根节点');
  }
  const notes: ParsedEnexNote[] = [];
  for (const match of xml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)) {
    const body = match[1]!;
    const titleMatch = body.match(/<title>([\s\S]*?)<\/title>/i);
    const contentMatch = body.match(/<content>([\s\S]*?)<\/content>/i);
    const title = (titleMatch ? decodeXmlEntities(titleMatch[1]!) : '').trim() || `笔记 ${notes.length + 1}`;
    const enml = contentMatch ? stripCdata(contentMatch[1]!) : '';
    const resources: ParsedEnexResource[] = [];
    for (const resMatch of body.matchAll(/<resource\b[^>]*>([\s\S]*?)<\/resource>/gi)) {
      const resBody = resMatch[1]!;
      const data = resBody.match(/<data\b[^>]*>([\s\S]*?)<\/data>/i)?.[1]?.replace(/\s+/g, '') ?? '';
      const mime = resBody.match(/<mime>([\s\S]*?)<\/mime>/i)?.[1]?.trim() ?? '';
      const fileName = resBody.match(/<file-name>([\s\S]*?)<\/file-name>/i)?.[1]?.trim();
      if (!data || !mime) continue;
      const bytes = decodeBase64(data);
      resources.push({
        mime,
        base64: data,
        ...(fileName ? { fileName: decodeXmlEntities(fileName) } : {}),
        md5Hex: md5Bytes(bytes),
      });
    }
    notes.push({ title, enml, resources });
  }
  if (!notes.length) throw new Error('ENEX 文件中没有笔记');
  return notes;
}

export function enmlToMarkdown(enml: string, resourceByHash: ReadonlyMap<string, string>): string {
  let out = enml
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<\/?en-note\b[^>]*>/gi, '')
    .replace(/<(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

  out = out.replace(/<en-media\b([^>]*)\/?>/gi, (_, attrs: string) => {
    const hash = attrs.match(/\bhash=["']([^"']+)["']/i)?.[1]?.toLowerCase() ?? '';
    const type = attrs.match(/\btype=["']([^"']+)["']/i)?.[1] ?? '附件';
    const target = resourceByHash.get(hash) ?? '';
    if (!target) return `[${type}]`;
    return type.startsWith('image/') ? `![${type}](${target})` : `[${type}](${target})`;
  });

  out = out
    .replace(/<en-todo\b[^>]*\bchecked=["']true["'][^>]*\/?>/gi, '[x] ')
    .replace(/<en-todo\b[^>]*\/?>/gi, '[ ] ')
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl: string, inner: string) => `\n\n${'#'.repeat(Number(lvl))} ${inner.trim()}\n\n`)
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner: string) => `\n\n\`\`\`\n${inner.replace(/<[^>]+>/g, '')}\n\`\`\`\n\n`)
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner: string) => `\`${inner.replace(/<[^>]+>/g, '')}\``)
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __: string, inner: string) => `**${inner.trim()}**`)
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __: string, inner: string) => `*${inner.trim()}*`)
    .replace(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, inner: string) => {
      const normalized = href.replace(/[\u0000-\u0020]/g, '');
      if (/^[\w+.-]+:/.test(normalized) && !/^(https?:|mailto:)/i.test(normalized)) return inner;
      return `[${inner.replace(/<[^>]+>/g, '').trim() || href}](${href})`;
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner: string) => `- ${inner.trim()}\n`)
    .replace(/<hr\b[^>]*\/?>/gi, '\n\n---\n\n')
    .replace(/<br\b[^>]*\/?>/gi, '\n')
    .replace(/<\/(p|div|ul|ol|blockquote)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');

  return decodeXmlEntities(out)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
