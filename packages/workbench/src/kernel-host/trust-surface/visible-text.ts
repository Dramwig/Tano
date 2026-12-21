// SPDX-License-Identifier: Apache-2.0
// Escape only for presentation. Never change the approved bytes or their hash.
export function visibleText(value: string, multiline = false): string {
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, char => {
    if (multiline && (char === '\n' || char === '\t')) return char;
    if (char === '\n') return '\\n';
    if (char === '\r') return '\\r';
    if (char === '\t') return '\\t';
    const code = char.codePointAt(0)!.toString(16);
    return code.length > 4 ? '\\u{' + code + '}' : '\\u' + code.padStart(4, '0');
  });
}
