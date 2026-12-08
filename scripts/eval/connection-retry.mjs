// SPDX-License-Identifier: Apache-2.0
// Hold an attempt until its SSE termination is valid so a retry cannot duplicate text or tool calls.
export async function requestBeforeFirstTool({ request, stream, chunk, signal, canRetry, onRetry }) {
  for (let attempt = 0; ; attempt++) {
    const parser = stream();
    const packets = [];
    let calls;
    try {
      await request(bytes => {
        packets.push(bytes.slice());
        parser.push(bytes);
      });
      calls = parser.finish();
    } catch (error) {
      if (attempt || !canRetry() || signal.aborted ||
          !/connection|network|fetch failed|socket|timed? ?out|EOF|ECONN|连接失败|网络|断开|响应中断|502|503|504/i.test(String(error))) throw error;
      // Both Chat Completions and Responses can announce a call before its arguments finish.
      const decoder = new TextDecoder();
      const wire = packets.map(bytes => decoder.decode(bytes, { stream: true })).join('') + decoder.decode();
      if (/"tool_calls"\s*:\s*\[\s*\{|"(?:function_call|response\.function_call_arguments\.delta)"/.test(wire)) throw error;
      onRetry(error);
      continue;
    }
    for (const packet of packets) chunk(packet);
    return calls;
  }
}
