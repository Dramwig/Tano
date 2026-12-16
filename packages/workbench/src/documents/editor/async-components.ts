// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent } from 'vue';
import { loadingComponent } from '../../shell/loading-component';
import MarkdownEditorSkeleton from '../components/MarkdownEditorSkeleton.vue';

// Keep the document layout mounted while only the editor implementation loads.
export const MarkdownEditor = defineAsyncComponent({
  loader: () => import('@tano/editor'),
  delay: 0,
  loadingComponent: MarkdownEditorSkeleton,
});
export const CalloutIconPicker = defineAsyncComponent(
  () => import('../components/menus/CalloutIconPicker.vue'),
);
export const SourceEditor = loadingComponent(() => import('@tano/editor/source-editor'), 'editor');
export const CodeEditor = loadingComponent(() => import('@tano/editor/code-editor'), 'editor');
export const EditorTools = defineAsyncComponent(
  () => import('../../shell/components/toolbar/EditorTools.vue'),
);
export const DocumentComments = defineAsyncComponent(
  () => import('../components/review/DocumentComments.vue'),
);
