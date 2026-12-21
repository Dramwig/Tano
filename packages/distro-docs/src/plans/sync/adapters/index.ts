// SPDX-License-Identifier: Apache-2.0
import { parseSandboxPackage } from '@tano.page/kernel';

const files = import.meta.glob<string>('./*/{manifest.json,worker.js}', { query: '?raw', import: 'default' });

export async function loadPlanProvider(key: string) {
  const [manifest, worker] = await Promise.all([
    files[`./${key}/manifest.json`]?.(),
    files[`./${key}/worker.js`]?.(),
  ]);
  if (!manifest || !worker) throw new Error('计划服务商模块不存在');
  return parseSandboxPackage({ manifest: JSON.parse(manifest), worker }, 'factory');
}
