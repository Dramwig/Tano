// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent } from 'vue';
import { loadingComponent } from '@tano.page/workbench/shell/loading-component';
import MarkdownEditorSkeleton from '../components/MarkdownEditorSkeleton.vue';

// Keep the document layout mounted while only the editor implementation loads.
export const MarkdownEditor = defineAsyncComponent({
  loader: () => import('@tano.page/editor'),
  delay: 0,
  loadingComponent: MarkdownEditorSkeleton,
});
export const CalloutIconPicker = defineAsyncComponent(
  () => import('../components/menus/CalloutIconPicker.vue'),
);
export const SourceEditor = loadingComponent(() => import('@tano.page/editor/source-editor'), 'editor');
export const CodeEditor = loadingComponent(() => import('@tano.page/editor/code-editor'), 'editor');
export const EditorTools = defineAsyncComponent(
  () => import('@tano.page/workbench/shell/components/toolbar/EditorTools.vue'),
);
export const DocumentComments = defineAsyncComponent(
  () => import('../components/review/DocumentComments.vue'),
);
