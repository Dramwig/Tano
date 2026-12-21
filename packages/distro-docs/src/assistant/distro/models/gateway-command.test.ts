// SPDX-License-Identifier: Apache-2.0
import { it, expect, vi } from 'vitest';
import type { FactoryCapabilityContext } from '@tano.page/workbench/shell/contributions/types';
import { gatewayConsumer } from './gateway-command';

it('pins a user-selected alias, never asks for a direct fallback and drops a retired reply', async () => {
  const lease = new AbortController();
  const complete = vi.fn(async () => ({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }));
  const status = vi.fn(async () => ({ running: true, aliases: ['coding'] }));
  const optionalCapability = vi.fn((id: string) => id === 'models.gateway' ? { complete, status } : undefined);
  const client = gatewayConsumer({ signal: lease.signal, optionalCapability } as unknown as FactoryCapabilityContext);
  expect(await client.aliases()).toEqual(['coding']);
  await expect(client.ask('other', 'question')).rejects.toThrow();
  expect(complete).not.toHaveBeenCalled();
  await expect(client.ask('coding', 'question')).resolves.toBe('ok');
  expect(complete).toHaveBeenCalledWith({ model: 'coding', max_tokens: 1024, stream: false,
    messages: [{ role: 'user', content: 'question' }] }, expect.any(String));
  optionalCapability.mockReturnValueOnce(undefined);
  await expect(client.ask('coding', 'question')).rejects.toThrow();
  expect(complete).toHaveBeenCalledTimes(1);
  complete.mockRejectedValueOnce(Error('upstream'));
  await expect(client.ask('coding', 'question')).rejects.toThrow('upstream');
  expect(complete).toHaveBeenCalledTimes(2);
  complete.mockImplementationOnce(async () => {
    lease.abort();
    return { choices: [{ message: { content: 'late' }, finish_reason: 'stop' }] };
  });
  await expect(client.ask('coding', 'question')).rejects.toThrow();
  expect(optionalCapability.mock.calls.every(([name]) => name === 'models.gateway')).toBe(true);
});
