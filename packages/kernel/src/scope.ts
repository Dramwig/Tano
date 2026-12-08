// SPDX-License-Identifier: Apache-2.0
import type { Disposer, ModuleManifest } from './types.js';

export function errorMessage(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error);
  } catch {
    return 'Unknown error';
  }
}

export class ModuleScope {
  readonly #controller = new AbortController();
  readonly #cleanups: Disposer[] = [];
  #disposal?: Promise<void>;

  constructor(
    readonly manifest: ModuleManifest,
    private readonly onCleanupError: (error: unknown) => void,
  ) {}

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  addCleanup(fn: Disposer): void {
    this.#cleanups.push(fn);
  }

  dispose(reason?: unknown): Promise<void> {
    if (this.#disposal) return this.#disposal;
    this.#disposal = Promise.resolve().then(async () => {
      while (this.#cleanups.length > 0) {
        try {
          await this.#cleanups.pop()!();
        } catch (error) {
          this.onCleanupError(error);
        }
      }
    });
    this.#controller.abort(reason);
    return this.#disposal;
  }
}
