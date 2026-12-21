// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { MODULE_SPEC_VERSION, validateModuleSpec } from './module-spec';

const validSpec = {
  specVersion: MODULE_SPEC_VERSION,
  moduleId: 'kanban',
  moduleVersion: '1.1.0',
  goal: 'Render workspace task objects as a drag-and-drop kanban board and support creating or moving tasks.',
  capabilitiesRequired: ['objects.read', 'objects.write', 'ui'],
  capabilitiesProvided: ['service.lane', 'tool.create_task'],
  dataContracts: [
    {
      id: 'task-objects',
      version: 1,
      storageTier: 'tano-objects' as const,
      paths: ['.tano/objects/*.tano.json'],
      schema: {
        type: 'object',
        properties: {
          type: { const: 'task' },
          status: { enum: ['todo', 'doing', 'done'] },
        },
        required: ['type'],
      },
      compatibility: 'additive' as const,
    },
  ],
  acceptanceCases: [
    {
      id: 'create-and-move-task',
      title: 'Create a task and move it across lanes via module AUTP root',
      targetRoot: 'module:kanban',
      sideEffects: 'isolated-only' as const,
      steps: [
        { kind: 'autp-action' as const, target: 'module:kanban/create-task', op: 'press' },
        { kind: 'autp-assert' as const, target: 'module:kanban/lane/todo', expect: { minItems: 1 } },
        { kind: 'restart-verify' as const, target: 'module:kanban/lane/todo' },
      ],
    },
  ],
};

describe('validateModuleSpec (ADR 0008)', () => {
  it('accepts a valid module spec carrying data contracts and shell-independent cases', () => {
    const res = validateModuleSpec(validSpec);
    expect(res.ok).toBe(true);
  });

  it('rejects private-cache storage without justification (ADR 0006 E7.2)', () => {
    const res = validateModuleSpec({
      ...validSpec,
      dataContracts: [
        { ...validSpec.dataContracts[0], storageTier: 'private-cache' },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.some((e) => e.includes('privateCacheJustification'))).toBe(true);
  });

  it('rejects breaking migrations that omit approval requirement (ADR 0006 E7.3)', () => {
    const res = validateModuleSpec({
      ...validSpec,
      dataContracts: [
        {
          ...validSpec.dataContracts[0],
          compatibility: 'breaking-migration',
          migration: { fromVersion: 1, toVersion: 2, requiresApproval: false },
        },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.some((e) => e.includes('requiresApproval'))).toBe(true);
  });

  it('rejects acceptance steps that couple to shell layout or screen coordinates (ADR 0006 E8.3)', () => {
    const res = validateModuleSpec({
      ...validSpec,
      acceptanceCases: [
        {
          ...validSpec.acceptanceCases[0],
          steps: [{ kind: 'autp-action', target: 'shell.workbench.sidebar/kanban' }],
        },
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.some((e) => e.includes('shell layout'))).toBe(true);
  });
});
