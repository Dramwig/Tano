// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { packageBytes } from '@tano.page/kernel';
import { seedAgentSuite } from '../kernel-host/agent-suite';
import { sha256HexBytes } from '../kernel-host/factory/sandbox-loader';
import { factoryAgentChat } from './chat/factory';
import { pins } from './image';

it('verifies both compiled factory packages against the recovery pins before distribution', async () => {
  expect(factoryAgentChat.ui?.css.length).toBeGreaterThan(0);
  const packages = [seedAgentSuite, factoryAgentChat];
  expect([...pins.keys()]).toEqual(packages.map(pkg => pkg.manifest.id));
  for (const pkg of packages) {
    expect(await sha256HexBytes(packageBytes(pkg))).toBe(pins.get(pkg.manifest.id));
  }
  expect(seedAgentSuite.worker).not.toContain('shell.host');
});
