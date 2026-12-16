// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import type { AssistantConnection, AssistantSession } from '@tano.page/protocol';
import { useAssistantStore } from '../assistant/store';

/** Test-only controls scoped to the consuming workbench's Pinia. */
export interface AssistantFixture {
  setConnections(connections: readonly AssistantConnection[]): void;
  setSessions(sessions: readonly AssistantSession[]): void;
  setBusy(busy: boolean): void;
  setDraft(prompt: string): void;
  readonly draft: string;
  readonly sessionId: string | undefined;
}

export function createAssistantFixture(pinia: Pinia): AssistantFixture {
  const store = useAssistantStore(pinia);
  return {
    setConnections(connections) { store.connections = [...connections]; },
    setSessions(sessions) { store.sessions = [...sessions]; },
    setBusy(busy) { store.busy = busy; },
    setDraft(prompt) { store.prompt = prompt; },
    get draft() { return store.prompt; },
    get sessionId() { return store.session?.id; },
  };
}
