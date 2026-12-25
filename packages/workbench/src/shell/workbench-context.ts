import { provide, proxyRefs, shallowReactive, type InjectionKey } from 'vue';
import type { Workspace } from '@tano.page/protocol';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WorkbenchContextRecord = Record<string, any>;

export interface WorkbenchShellContext extends WorkbenchContextRecord {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly store: any;
  readonly workspace: Workspace | null;
  readonly documentToolItems: Array<{ id: string; label: string; separatorBefore?: boolean }>;
  readonly reloadWorkbench?: () => Promise<void>;
  readonly refreshTab?: (tabId: string, paneId?: string) => Promise<void>;
  readonly tabRefreshRevisions?: Readonly<Record<string, number>>;
}

export interface WorkbenchBundle {
  prefs: WorkbenchContextRecord;
  shell: WorkbenchContextRecord;
  documents: WorkbenchContextRecord;
  treeMenus: WorkbenchContextRecord;
  modals: WorkbenchContextRecord;
}

export type WorkbenchPrefsContext = WorkbenchContextRecord;
export type WorkbenchDocumentsContext = WorkbenchContextRecord;
export type WorkbenchTreeMenusContext = WorkbenchContextRecord;
export type WorkbenchModalsContext = WorkbenchContextRecord;

export const workbenchPrefsKey: InjectionKey<WorkbenchPrefsContext> = Symbol('tano-workbench-prefs');
export const workbenchShellKey: InjectionKey<WorkbenchShellContext> = Symbol('tano-workbench-shell');
export const workbenchDocumentsKey: InjectionKey<WorkbenchDocumentsContext> = Symbol('tano-workbench-documents');
export const workbenchTreeMenusKey: InjectionKey<WorkbenchTreeMenusContext> = Symbol('tano-workbench-tree-menus');
export const workbenchModalsKey: InjectionKey<WorkbenchModalsContext> = Symbol('tano-workbench-modals');

export function provideWorkbenchContexts(bundle: WorkbenchBundle) {
  const prefs = shallowReactive(proxyRefs(bundle.prefs));
  const shell = shallowReactive(proxyRefs(bundle.shell)) as WorkbenchShellContext;
  const documents = shallowReactive(proxyRefs(bundle.documents));
  const treeMenus = shallowReactive(proxyRefs(bundle.treeMenus));
  const modals = shallowReactive(proxyRefs(bundle.modals));

  provide(workbenchPrefsKey, prefs);
  provide(workbenchShellKey, shell);
  provide(workbenchDocumentsKey, documents);
  provide(workbenchTreeMenusKey, treeMenus);
  provide(workbenchModalsKey, modals);

  return { prefs, shell, documents, treeMenus, modals };
}
