// SPDX-License-Identifier: Apache-2.0
import type { ExecutionLogChunk, ExecutionLogPage } from '@tano.page/protocol/execution';

const encoder = new TextEncoder();

function byteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

/**
 * Bounded in-memory ring buffer for job stdout/stderr/system logs.
 * Keeps memory bounded by `maxBytes` and supports cursor-based incremental reads.
 */
export class BoundedExecutionLogBuffer {
  private readonly chunks: ExecutionLogChunk[] = [];
  private totalBytes = 0;
  private nextCursor = 1;
  private truncated = false;

  constructor(
    private readonly jobId: string,
    private readonly maxBytes: number,
  ) {}

  append(stream: ExecutionLogChunk['stream'], text: string, timestamp = new Date().toISOString()): ExecutionLogChunk {
    let payload = text;
    let chunkBytes = byteLength(payload);
    if (chunkBytes > this.maxBytes) {
      // Retain the tail within maxBytes so recent diagnostics remain visible.
      const encoded = encoder.encode(payload);
      const sliced = encoded.slice(encoded.byteLength - this.maxBytes);
      payload = new TextDecoder().decode(sliced);
      chunkBytes = byteLength(payload);
      this.truncated = true;
    }

    while (this.chunks.length > 0 && this.totalBytes + chunkBytes > this.maxBytes) {
      const removed = this.chunks.shift()!;
      this.totalBytes -= byteLength(removed.text);
      this.truncated = true;
    }

    const chunk: ExecutionLogChunk = {
      jobId: this.jobId,
      cursor: this.nextCursor++,
      stream,
      text: payload,
      timestamp,
      ...(this.truncated ? { truncated: true } : {}),
    };
    this.chunks.push(chunk);
    this.totalBytes += chunkBytes;
    return chunk;
  }

  get cursor(): number {
    return this.nextCursor - 1;
  }

  get isTruncated(): boolean {
    return this.truncated;
  }

  read(afterCursor: number, maxBytes = Number.POSITIVE_INFINITY, done = false): ExecutionLogPage {
    const out: ExecutionLogChunk[] = [];
    let bytes = 0;
    for (const chunk of this.chunks) {
      if (chunk.cursor <= afterCursor) continue;
      const size = byteLength(chunk.text);
      if (out.length > 0 && bytes + size > maxBytes) break;
      out.push(chunk);
      bytes += size;
    }
    const lastCursor = out.length > 0 ? out[out.length - 1].cursor : Math.max(afterCursor, 0);
    return {
      jobId: this.jobId,
      chunks: out,
      nextCursor: lastCursor,
      done,
    };
  }
}
