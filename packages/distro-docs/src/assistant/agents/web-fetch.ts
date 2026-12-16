import { nativeInvoke as invoke } from '@tano.page/workbench/platform/native-bridge';
import type { AssistantRequest } from '@tano.page/protocol';
import { wrapUntrustedPluginData } from '../../plugins/runtime/assistant-bridge';

export const WEB_FETCH_TOOL_SCHEMA: NonNullable<AssistantRequest['tools']>[number] = {
  type: 'function',
  function: {
    name: 'web_fetch',
    description:
      '受控只读抓取外部 HTTPS 网页或接口文档（自动防 SSRF 内网拦截并将 HTML 净化为纯净文本，单次最多 24 KB）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string', description: '要抓取的 HTTPS 网址（或本机 localhost 调试地址）' },
        maxChars: { type: 'integer', description: '可选：最大返回字符数（默认 24000，最大 48000）' },
      },
      required: ['url'],
    },
  },
};

export async function executeWebFetchTool(
  args: Record<string, unknown>,
  invokeNative?: (command: string, payload: Record<string, unknown>) => Promise<unknown>,
) {
  if (typeof args.url !== 'string' || !args.url.trim()) {
    throw new Error('web_fetch 缺少有效的 url 参数');
  }
  const callNative =
    invokeNative ?? ((cmd: string, payload: Record<string, unknown>) => invoke<unknown>(cmd, payload));
  const raw = await callNative('assistant_web_fetch', {
    url: args.url.trim(),
    ...(typeof args.maxChars === 'number' ? { maxChars: args.maxChars } : {}),
  });
  return {
    untrustedPluginData: wrapUntrustedPluginData('web', 'fetch', raw),
  };
}
