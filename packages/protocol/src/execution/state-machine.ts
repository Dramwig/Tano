// SPDX-License-Identifier: Apache-2.0
import type { ExecutionJobState } from './types';

export const EXECUTION_TERMINAL_STATES: ReadonlySet<ExecutionJobState> = new Set<ExecutionJobState>([
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
]);

const ALLOWED_TRANSITIONS: Readonly<Record<ExecutionJobState, ReadonlySet<ExecutionJobState>>> = {
  draft: new Set<ExecutionJobState>(['pending_approval']),
  pending_approval: new Set<ExecutionJobState>(['queued', 'cancelled']),
  queued: new Set<ExecutionJobState>(['running', 'succeeded', 'failed', 'cancelled', 'timed_out']),
  running: new Set<ExecutionJobState>(['queued', 'succeeded', 'failed', 'cancelled', 'timed_out']),
  succeeded: new Set<ExecutionJobState>(),
  failed: new Set<ExecutionJobState>(),
  cancelled: new Set<ExecutionJobState>(),
  timed_out: new Set<ExecutionJobState>(),
};

export function isTerminalExecutionState(state: ExecutionJobState): boolean {
  return EXECUTION_TERMINAL_STATES.has(state);
}

export function canTransitionExecutionState(
  from: ExecutionJobState,
  to: ExecutionJobState,
): boolean {
  return ALLOWED_TRANSITIONS[from].has(to);
}

export function assertExecutionStateTransition(
  from: ExecutionJobState,
  to: ExecutionJobState,
): void {
  if (!canTransitionExecutionState(from, to)) {
    throw new Error(`Invalid execution job state transition: ${from} -> ${to}`);
  }
}
