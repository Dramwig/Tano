// SPDX-License-Identifier: Apache-2.0
import { KERNEL_ABI_VERSION, type SandboxedModulePackage } from '@tano.page/kernel';

export interface BoardCard {
  id: string;
  title: string;
  column: 'todo' | 'doing' | 'done';
  blocked?: boolean;
}

export interface BoardSettings {
  wipLimit: number;
  compactCards: boolean;
}

export interface DashboardSummary {
  version: string;
  total: number;
  todo: number;
  doing: number;
  done: number;
  completionRate: number;
  blockedCount?: number;
  authoredBy?: string;
}

export const KANBAN_STORAGE_KEY = 'modules/board.kanban/cards.json';
export const SETTINGS_STORAGE_KEY = 'modules/board.kanban/settings.json';
export const SESSION_STORAGE_KEY = 'modules/board.shell/session.json';

export function createKanbanPackage(version = '0.1.0'): SandboxedModulePackage {
  return {
    manifest: {
      id: 'board.kanban',
      version,
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'sandboxed',
      requires: [{ name: 'kernel.storage' }],
      provides: ['board.kanban'],
    },
    worker: `
      const CARDS_KEY = ${JSON.stringify(KANBAN_STORAGE_KEY)};
      const SETTINGS_KEY = ${JSON.stringify(SETTINGS_STORAGE_KEY)};

      async function readState() {
        const res = await api.call('kernel.storage', 'read', CARDS_KEY);
        const cards = res.content ? JSON.parse(res.content) : [];
        return { cards, hash: res.hash };
      }

      async function saveCards(cards, baseHash) {
        return await api.call('kernel.storage', 'writeIfMatch', CARDS_KEY, JSON.stringify(cards), baseHash);
      }

      await api.provide('board.kanban', {
        async listCards() {
          const { cards } = await readState();
          return cards;
        },
        async readWithHash() {
          return await readState();
        },
        async writeCardsConditional(cards, baseHash) {
          return await saveCards(cards, baseHash);
        },
        async addCard(title, column = 'todo', blocked = false) {
          const { cards, hash } = await readState();
          const card = { id: 'card-' + (cards.length + 1), title: String(title), column, blocked: Boolean(blocked) };
          const next = [...cards, card];
          const write = await saveCards(next, hash);
          if (!write.ok) throw new Error('Concurrent write conflict: ' + write.reason);
          return { card, hash: write.hash };
        },
        async moveCard(id, column) {
          const { cards, hash } = await readState();
          const next = cards.map((c) => (c.id === id ? { ...c, column } : c));
          const write = await saveCards(next, hash);
          if (!write.ok) throw new Error('Concurrent write conflict: ' + write.reason);
          return { cards: next, hash: write.hash };
        },
        async getSettings() {
          const res = await api.call('kernel.storage', 'read', SETTINGS_KEY);
          return res.content ? JSON.parse(res.content) : { wipLimit: 5, compactCards: false };
        },
        async updateSettings(patch) {
          const res = await api.call('kernel.storage', 'read', SETTINGS_KEY);
          const current = res.content ? JSON.parse(res.content) : { wipLimit: 5, compactCards: false };
          const next = { ...current, ...patch };
          const write = await api.call('kernel.storage', 'writeIfMatch', SETTINGS_KEY, JSON.stringify(next), res.hash);
          if (!write.ok) throw new Error('Settings write conflict');
          return next;
        },
      });
    `,
  };
}

export function createDashboardPackage(version = '0.1.0'): SandboxedModulePackage {
  return {
    manifest: {
      id: 'board.dashboard',
      version,
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'sandboxed',
      requires: [{ name: 'board.kanban' }],
      provides: ['board.dashboard'],
    },
    worker: `
      await api.provide('board.dashboard', {
        async summarize() {
          const cards = await api.call('board.kanban', 'listCards');
          const total = cards.length;
          const todo = cards.filter((c) => c.column === 'todo').length;
          const doing = cards.filter((c) => c.column === 'doing').length;
          const done = cards.filter((c) => c.column === 'done').length;
          const completionRate = total === 0 ? 0 : Math.round((done / total) * 100);
          return { version: manifest.version, total, todo, doing, done, completionRate };
        },
      });
    `,
  };
}

/**
 * Simulates an Agent-rewritten `board.dashboard` module that adds blocked-card
 * tracking and explicit agent provenance metadata.
 */
export function createAgentRewrittenDashboardPackage(version = '0.2.0-agent'): SandboxedModulePackage {
  return {
    manifest: {
      id: 'board.dashboard',
      version,
      abi: KERNEL_ABI_VERSION,
      origin: 'user',
      domain: 'sandboxed',
      requires: [{ name: 'board.kanban' }],
      provides: ['board.dashboard'],
    },
    worker: `
      await api.provide('board.dashboard', {
        async summarize() {
          const cards = await api.call('board.kanban', 'listCards');
          const total = cards.length;
          const todo = cards.filter((c) => c.column === 'todo').length;
          const doing = cards.filter((c) => c.column === 'doing').length;
          const done = cards.filter((c) => c.column === 'done').length;
          const blockedCount = cards.filter((c) => Boolean(c.blocked)).length;
          const completionRate = total === 0 ? 0 : Math.round((done / total) * 100);
          return {
            version: manifest.version,
            total,
            todo,
            doing,
            done,
            completionRate,
            blockedCount,
            authoredBy: 'agent.suite',
          };
        },
      });
    `,
  };
}

export function createUserNotesPackage(version = '0.1.0'): SandboxedModulePackage {
  return {
    manifest: {
      id: 'board.notes',
      version,
      abi: KERNEL_ABI_VERSION,
      origin: 'user',
      domain: 'sandboxed',
      requires: [{ name: 'kernel.storage' }],
      provides: ['board.notes'],
    },
    worker: `
      const NOTES_KEY = 'modules/board.notes/note.txt';
      await api.provide('board.notes', {
        async saveNote(text) {
          const cur = await api.call('kernel.storage', 'read', NOTES_KEY);
          const res = await api.call('kernel.storage', 'writeIfMatch', NOTES_KEY, String(text), cur.hash);
          if (!res.ok) throw new Error('Note write conflict');
          return { saved: true, hash: res.hash };
        },
        async readNote() {
          const cur = await api.call('kernel.storage', 'read', NOTES_KEY);
          return cur.content;
        },
      });
    `,
  };
}
