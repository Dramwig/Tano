// SPDX-License-Identifier: Apache-2.0
import { packageBytes, parseSandboxPackage, SANDBOX_LIMITS, type ModuleOrigin, type StageIssue, type StageReport } from '@tano.page/kernel';
import { hasSandboxView } from '../sandbox-workbench/config';

const secret = /(?:-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|\b(?:sk-(?:proj-)?[\w-]{24,}|gh[op]_[A-Za-z0-9]{24,}|github_pat_[\w-]{24,}|AKIA[A-Z0-9]{16}|AIza[\w-]{30,}|xox[baprs]-[\d-]{10,})\b)/;
const localPath = /(?:\bfile:\/\/|(?:^|[\s'"\x60(=])[A-Za-z]:[\\/]|(?:^|[\s'"\x60(=])\/(?:Users|home|etc|tmp|private|var)\/|(?:^|[\s'"\x60(=])\\\\\\\\[\w.-]+\\)/i;
const nonCode = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|(["'\x60])(?:\\[\s\S]|(?!\1)[^\\])*\1/g;

export function hasPrivateNetworkAddress(text: string): boolean {
  for (const [literal] of text.matchAll(/\b(?:https?|wss?):\/\/[^\s"'<>\\\x60)]+/gi)) {
    let host: string;
    try { host = new URL(literal).hostname.replace(/\.$/, ''); }
    catch { continue; }
    if (host === 'localhost' || host.endsWith('.localhost') || /^\[(?:::1\]|::\]|f[cd][0-9a-f]*:|fe[89ab][0-9a-f]*:)/i.test(host)) return true;
    if (/^(?:0|10|127)\.|^(?:192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))\./.test(host)) return true;
  }
  return false;
}

export function hasHardcodedSecret(text: string): boolean {
  return secret.test(text);
}

export function hasLocalFilesystemPath(text: string): boolean {
  return localPath.test(text);
}

export function scanSandboxTextSafety(location: string, text: string, errors: StageIssue[]): void {
  if (secret.test(text)) errors.push({ code: 'secret', location, message: '发现疑似硬编码的凭据，请移除。' });
  if (localPath.test(text)) errors.push({ code: 'local_path', location, message: '请改用工作区相对路径或文件 ID。' });
  if (hasPrivateNetworkAddress(text)) errors.push({ code: 'private_address', location, message: '源码中包含本机或私有网络地址。' });
}

export function scanSandboxScriptSafety(location: string, source: string, errors: StageIssue[]): void {
  scanScript(location, source, errors);
}

function moduleSyntax(code: string) {
  let depth = 0;
  let previous = '';
  for (const [token] of code.matchAll(/[()[\]{}.]|[A-Za-z_$][\w$]*/g)) {
    if (['(', '[', '{'].includes(token)) depth++;
    else if ([')', ']', '}'].includes(token)) depth = Math.max(0, depth - 1);
    else if (!depth && previous !== '.' && (token === 'import' || token === 'export')) return true;
    previous = token;
  }
  return false;
}

function scanScript(location: string, source: string, errors: StageIssue[]) {
  const record = (code: string, message: string) => errors.push({ code, location, message });
  const code = source.replace(nonCode, value => value.replace(/[^\r\n]/g, ' '));
  if (/\b(?:eval|Function|import)\s*\(/.test(code)) {
    record('dynamic_code', '沙箱脚本不能使用 eval、Function 或动态 import()。');
  }
  if (moduleSyntax(code.replace(/\bimport\s*(?=\()/g, ''))) {
    record('module_syntax', '请使用经典脚本，移除顶层 import 或 export。');
  }
  const lines = source.split(/\r?\n/);
  const escapes = (source.match(/\\(?:x[0-9a-f]{2}|u[0-9a-f]{4})/gi) ?? []).length;
  if (escapes >= 40 || (source.length > 8192 && lines.length <= 3 && lines.some(line => line.length > 6000))) {
    record('obfuscated_code', '脚本疑似混淆，请提交有可读标识符和换行的源码。');
  }
}

export function checkSandboxModule(
  input: unknown,
  origin: ModuleOrigin | readonly ModuleOrigin[] = 'user',
): StageReport {
  const errors: StageIssue[] = [];
  const warnings: StageIssue[] = [];
  let pkg;
  try { pkg = parseSandboxPackage(input, origin); }
  catch (error) {
    return { warnings, errors: [{ code: 'invalid_manifest', location: 'manifest', message: error instanceof Error ? error.message : String(error) }] };
  }
  if (packageBytes(pkg).length > SANDBOX_LIMITS.sourceBytes) {
    return { warnings, errors: [{ code: 'source_size', location: 'package', message: '源码包超过大小上限。' }] };
  }
  const takesRoot = pkg.manifest.surfaces?.includes('root') ?? false;
  const providesShellHost = pkg.manifest.provides?.includes('shell.host') ?? false;
  const chat = pkg.manifest.requires?.some(r => r.name === 'assistant.conversation' && r.config !== undefined);
  const hasTanoViews = pkg.manifest.requires?.some(r => r.name === 'tano.workbench.views' && r.config !== undefined);
  if (providesShellHost && pkg.manifest.requires?.some(r => r.name === 'kernel.modules')) {
    errors.push({
      code: 'forbidden_shell_capability',
      location: 'manifest.requires',
      message: '外壳模块不得申请特权能力：kernel.modules。',
    });
  }
  if (pkg.manifest.id === 'agent.chat' && !chat) {
    errors.push({ code: 'missing_conversation_binding', location: 'manifest.requires', message: 'agent.chat 必须声明对话绑定。' });
  }
  if ((hasSandboxView(pkg) || chat) && !pkg.ui && !pkg.views) {
    errors.push({ code: 'missing_view_ui', location: 'ui', message: '沙箱标签页需要提供 UI 文件。' });
  } else if (pkg.ui && !takesRoot && !providesShellHost && !chat && !hasSandboxView(pkg) && !hasTanoViews) {
    errors.push({ code: 'unused_ui', location: 'ui', message: 'UI 文件需要由窗口接管或工作台标签页显示。' });
  }
  const units: Array<[string, string]> = [['worker', pkg.worker]];
  if (pkg.ui) units.push(['ui.source', pkg.ui.source], ['ui.html', pkg.ui.html], ['ui.css', pkg.ui.css]);
  if (pkg.views) {
    for (const [viewId, bundle] of Object.entries(pkg.views)) {
      units.push(
        [`views.${viewId}.source`, bundle.source],
        [`views.${viewId}.html`, bundle.html],
        [`views.${viewId}.css`, bundle.css],
      );
    }
  }
  for (const [location, text] of units) {
    scanSandboxTextSafety(location, text, errors);
    if (location === 'worker' || location === 'ui.source' || location.endsWith('.source')) {
      scanScript(location, text, errors);
    }
  }
  return { errors, warnings };
}
