// SPDX-License-Identifier: Apache-2.0
import type { PluginJson, TanoPluginApi } from '@tano.page/workbench/plugin-sdk';
import { convertAccountPlatformJson } from './model';

const ACCOUNT_SOURCES: PluginJson[] = [
  { id: 'account-notion', label: 'Notion 账号转换器', category: 'platform', connection: 'notion', inputs: { connection: 'notion' } },
  { id: 'account-asana', label: 'Asana 账号转换器', category: 'platform', connection: 'asana', inputs: { connection: 'asana' } },
  { id: 'account-jira', label: 'Jira 账号转换器', category: 'platform', connection: 'jira', inputs: { connection: 'jira' } },
  { id: 'account-monday', label: 'Monday.com 账号转换器', category: 'platform', connection: 'monday', inputs: { connection: 'monday' } },
  { id: 'account-workflowy', label: 'Workflowy 账号转换器', category: 'platform', connection: 'workflowy', inputs: { connection: 'workflowy' } },
  { id: 'account-roam', label: 'Roam Research 账号转换器', category: 'platform', connection: 'roam', inputs: { connection: 'roam' } },
];

export default async function activate(tano: TanoPluginApi) {
  await tano.services.register('import.source', async (payload: PluginJson): Promise<PluginJson> => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('无效的 import.source 请求');
    }
    const req = payload as Record<string, unknown>;
    if (req.action === 'describe') return { sources: ACCOUNT_SOURCES };
    if (req.action !== 'convert') throw new Error(`不支持的 import.source 操作：${String(req.action)}`);

    const sourceId = String(req.sourceId ?? '');
    const provider = sourceId.replace(/^account-/, '');
    const input = (req.input ?? {}) as { accountPayload?: Record<string, unknown> };
    const accountPayload = (input.accountPayload ?? {}) as Record<string, unknown>;
    const documents = convertAccountPlatformJson(provider, accountPayload);
    return { documents, attachments: [], warnings: [] };
  });
}
