// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  createBufferDeactivationPreflight,
  describeWorkbenchBufferConflict,
  flushWorkbenchBuffers,
  hasDirtyWorkbenchBuffer,
  listWorkbenchBuffers,
  type BufferProviderContribution,
} from './buffers';

describe('workbench.buffers contract', () => {
  it('aggregates multiple buffer providers and blocks close on conflict or failure', async () => {
    let fileDirty = true;
    const fileProvider: BufferProviderContribution = {
      id: 'tano.workspace',
      schemes: ['file'],
      list: () => [{ id: 'doc-1', uri: 'file:doc-1', title: 'Notes.md', dirty: fileDirty, conflict: true }],
      isDirty: () => fileDirty,
      flush: async () => ({ status: 'conflict', summary: '外部修改冲突', detail: '已保留冲突副本' }),
      describeConflict: (uri) =>
        uri === 'file:doc-1' ? { summary: '外部修改冲突', detail: '已保留冲突副本' } : undefined,
    };
    const mailProvider: BufferProviderContribution = {
      id: 'tano.mail',
      schemes: ['mail'],
      list: () => [{ id: 'draft-1', uri: 'mail:draft-1', title: '草稿', dirty: true }],
      isDirty: () => true,
      flush: async () => ({ status: 'saved' }),
    };

    expect(listWorkbenchBuffers([fileProvider, mailProvider])).toHaveLength(2);
    expect(hasDirtyWorkbenchBuffer([fileProvider, mailProvider], 'file:doc-1')).toBe(true);
    expect(describeWorkbenchBufferConflict([fileProvider, mailProvider], 'file:doc-1')).toEqual({
      summary: '外部修改冲突',
      detail: '已保留冲突副本',
    });

    const allOutcome = await flushWorkbenchBuffers([fileProvider, mailProvider]);
    expect(allOutcome.allow).toBe(false);
    expect(allOutcome.saved).toEqual(['tano.mail']);
    expect(allOutcome.conflicts).toEqual([
      { providerId: 'tano.workspace', summary: '外部修改冲突', detail: '已保留冲突副本' },
    ]);

    const mailOnlyOutcome = await flushWorkbenchBuffers([fileProvider, mailProvider], 'mail:draft-1');
    expect(mailOnlyOutcome.allow).toBe(true);
    expect(mailOnlyOutcome.saved).toEqual(['tano.mail']);

    fileDirty = false;
    expect(hasDirtyWorkbenchBuffer([fileProvider], 'file:doc-1')).toBe(false);
  });

  it('catches thrown provider errors without silently discarding dirty edits', async () => {
    const broken: BufferProviderContribution = {
      id: 'broken.provider',
      list: () => [{ id: 'x', uri: 'board:x', dirty: true }],
      isDirty: () => true,
      flush: async () => {
        throw new Error('Disk full');
      },
    };
    const outcome = await flushWorkbenchBuffers([broken]);
    expect(outcome.allow).toBe(false);
    expect(outcome.failures).toEqual([{ providerId: 'broken.provider', reason: 'Disk full' }]);
  });

  it('vetoes deactivation on user cancel, unresolved conflict, or save failure and allows clean save (W35-04)', async () => {
    let dirty = true;
    let conflict = false;
    let flushMode: 'saved' | 'cancelled' | 'failed' = 'saved';
    const provider: BufferProviderContribution = {
      id: 'workspace.buffers',
      schemes: ['file'],
      list: () => [{ id: 'd1', uri: 'file:d1', title: 'Draft.md', dirty, conflict }],
      isDirty: () => dirty,
      flush: async () => {
        if (flushMode === 'saved') {
          dirty = false;
          return { status: 'saved' };
        }
        if (flushMode === 'cancelled') return { status: 'cancelled' };
        return { status: 'failed', reason: 'EACCES' };
      },
    };

    // 1. User cancels confirmation
    const cancelPreflight = createBufferDeactivationPreflight(() => [provider], {
      confirmFlush: () => false,
    });
    expect(await cancelPreflight(['tano.workspace'])).toMatchObject({ allow: false });
    expect(dirty).toBe(true);

    // 2. Unresolved conflict vetoes even before flush
    conflict = true;
    const conflictPreflight = createBufferDeactivationPreflight(() => [provider]);
    expect(await conflictPreflight(['tano.workspace'])).toMatchObject({ allow: false });
    conflict = false;

    // 3. Save failure vetoes
    flushMode = 'failed';
    const failPreflight = createBufferDeactivationPreflight(() => [provider]);
    expect(await failPreflight(['tano.workspace'])).toEqual({ allow: false, reason: 'EACCES' });

    // 4. Clean save allows deactivation
    flushMode = 'saved';
    const okPreflight = createBufferDeactivationPreflight(() => [provider], {
      confirmFlush: () => true,
    });
    expect(await okPreflight(['tano.workspace'])).toEqual({ allow: true });
    expect(dirty).toBe(false);
  });
});
