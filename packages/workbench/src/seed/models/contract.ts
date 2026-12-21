// SPDX-License-Identifier: Apache-2.0
import type { AgentToolSchema } from '@tano.page/kernel';

export interface SeedModelConfig {
  protocol: 'openai' | 'anthropic';
  /** API root, including version for custom paths, e.g. https://example.org/v1 */
  baseUrl: string;
  model: string;
}

export interface SeedToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export type SeedMessage =
  | { role: 'user' | 'system'; text: string }
  | { role: 'assistant'; text: string; toolCalls?: readonly SeedToolCall[] }
  | { role: 'tool'; callId: string; text: string; isError?: boolean };

export interface SeedCompletionRequest {
  messages: readonly SeedMessage[];
  tools: readonly AgentToolSchema[];
  signal: AbortSignal;
  maxOutputTokens: number;
  timeoutMs: number;
  /** Text is provisional until the final message and usage are verified. */
  onText?: (delta: string) => void;
}

export interface SeedCompletionResult {
  /** SHA-256 of the upstream response ID when provided, never a tool-call ID. */
  responseDigest?: string;
  text: string;
  toolCalls: SeedToolCall[];
  usage: { inputTokens: number; outputTokens: number };
  model: string;
}

export interface SeedCompletion {
  complete(request: SeedCompletionRequest): Promise<SeedCompletionResult>;
}

/**
 * Bound by the trusted desktop host to one approved connection and generation.
 * Native code must verify the destination and model, inject the OS credential,
 * forbid redirects, honour cancellation and invalidate the grant on revoke.
 * No JS header bag, local credential or caller-supplied destination is forwarded.
 */
export interface SeedDesktopTransport {
  /** Conservative local limit only. Native checks remain authoritative. */
  readonly remainingRequests?: number;
  send(config: Readonly<SeedModelConfig>, body: string, signal: AbortSignal): Promise<Response>;
  revoke(): void;
}

export type SeedModelErrorCode =
  | 'unavailable' | 'configuration' | 'cancelled' | 'timeout' | 'revoked'
  | 'budget' | 'transport' | 'authentication' | 'rate-limit' | 'upstream'
  | 'protocol' | 'incomplete' | 'meter-unverified' | 'connection' | 'interrupted';

export class SeedModelError extends Error {
  constructor(readonly code: SeedModelErrorCode) {
    super('models.completion: ' + code);
    this.name = 'SeedModelError';
  }
}

/** A complete upstream meter can survive a rejected, truncated payload. */
type Meter = Pick<SeedCompletionResult, 'usage' | 'responseDigest' | 'model'>;

export class MeteredRejection extends SeedModelError {
  constructor(code: 'budget' | 'protocol', readonly meter: Meter) {
    super(code);
  }
}

export class OutputBudgetError extends MeteredRejection {
  constructor(meter: Meter) {
    super('budget', meter);
    this.message += ' (output limit)';
  }
}

export function ensure(condition: unknown, code: SeedModelErrorCode = 'protocol'): asserts condition {
  if (!condition) throw new SeedModelError(code);
}
