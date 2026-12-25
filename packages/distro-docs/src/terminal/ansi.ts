// SPDX-License-Identifier: Apache-2.0

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g;

export function decodeBase64Bytes(base64: string): Uint8Array {
  if (!base64) return new Uint8Array(0);
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  }
  return new Uint8Array(Buffer.from(base64, 'base64'));
}

export function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_RE, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

const WINDOWS_EXE_TITLE_RE =
  /^(?:(?:Administrator|管理员|Select|选择)\s*:?\s+)?([A-Za-z]:[\\/][^\r\n]*?\.(?:exe|cmd|bat|com))(?:\s+-\s+(.+))?$/i;
const WINDOWS_PATH_RE = /^[A-Za-z]:[\\/]/;
const POSIX_PATH_RE = /^\/(?:[^\s/]+\/)*[^\s/]+\/?$/;

export function extractShellLabel(shellPath: string): string {
  const normalized = shellPath.replace(/\\/g, '/').trim().replace(/\/+$/, '');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  return base.replace(/\.exe$/i, '') || '终端';
}

export function normalizeTerminalTitle(rawTitle: string): string {
  const trimmed = rawTitle.trim();
  if (!trimmed) return '';

  const winExe = WINDOWS_EXE_TITLE_RE.exec(trimmed);
  if (winExe) {
    const command = winExe[2]?.trim();
    return command || extractShellLabel(winExe[1]);
  }

  if (WINDOWS_PATH_RE.test(trimmed) || POSIX_PATH_RE.test(trimmed)) {
    return extractShellLabel(trimmed);
  }

  return trimmed;
}
