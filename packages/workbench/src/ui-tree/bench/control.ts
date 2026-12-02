// SPDX-License-Identifier: MIT
import type { UiCaptureRequest } from '@tano/protocol/ui-tree';
import type { UiTreeCaptureHandler, WorkbenchUiTreeHost } from '../registry';

export type BenchTierMode = 'l0' | 'l0_l1' | 'full';
export interface BenchOptions {
  tierMode: BenchTierMode;
  bypassConfirmationForBench: boolean;
}

/** Compile-time opt-in set only by the independent AUTP-Bench build. */
export function isBenchBuild(): boolean {
  return import.meta.env?.VITE_AUTP_BENCH === '1';
}

export function installBenchControl(host: WorkbenchUiTreeHost): () => void {
  if (!isBenchBuild() || typeof window === 'undefined') return () => {};
  const key = Symbol.for('autp-bench.control.v1');
  const target = window as unknown as Record<symbol, unknown>;
  const control = Object.freeze({
    configure: (options: Partial<BenchOptions>) => host.configureBench(options),
    capture: (request: UiCaptureRequest, handler: UiTreeCaptureHandler) => host.captureForBench(request, handler),
  });
  target[key] = control;
  return () => { if (target[key] === control) delete target[key]; };
}
