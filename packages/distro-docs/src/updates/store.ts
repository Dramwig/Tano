// SPDX-License-Identifier: Apache-2.0
import { computed, markRaw, ref } from 'vue';
import { defineStore } from 'pinia';
import { openExternalUrl } from '@tano.page/workspace/files/attachments';
import { createNativeChannel, nativeInvoke, type InvokeArgs } from '@tano.page/workbench/platform/native-bridge';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { UpdateController, type UpdateCandidate, type UpdateProgress, type UpdateStatus } from './controller';

export const useUpdatesStore = defineStore('updates', () => {
  const workspace = useWorkspaceStore();
  const runtime = useWorkbenchRuntime();
  let invoke: <T>(command: string, args?: InvokeArgs) => Promise<T> = nativeInvoke;
  const revision = ref(0);
  const controller = markRaw(
    new UpdateController(
      {
        status: () => invoke<UpdateStatus>('update_status'),
        check: () => invoke<UpdateCandidate | null>('update_check'),
        openRelease: openExternalUrl,
        async download(id, onProgress) {
          const progress = createNativeChannel<UpdateProgress>();
          progress.onmessage = onProgress;
          await invoke('update_download', { id, progress });
        },
        install: (id) => invoke('update_install', { id }),
        async flush() {
          const saved = await workspace.flush();
          return saved && !workspace.documents.some((document) => document.conflict);
        },
        disconnect: async () => { await runtime.extensions?.().disconnect(); },
      },
      () => {
        revision.value++;
      },
    ),
  );
  const state = computed(() => {
    void revision.value;
    return {
      phase: controller.phase,
      status: controller.status,
      candidate: controller.candidate,
      progress: controller.progress,
      error: controller.error,
      busy: controller.busy,
    };
  });
  return {
    state,
    bind(dispatch: typeof invoke) { invoke = dispatch; },
    initialize: () => controller.initialize(),
    check: () => controller.check(),
    download: () => controller.download(),
    install: () => controller.install(),
    dispose: () => controller.reset(),
  };
});
