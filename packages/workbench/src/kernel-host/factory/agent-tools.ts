// SPDX-License-Identifier: Apache-2.0
import type { WorkbenchContributions } from '../../shell/contributions';

type Tool = WorkbenchContributions['agentTools'];

// Consumers may cache a callback while a policy decision or an approval is
// pending. The next activation may register exactly the same object again.
export function bindAgentTool(tool: Tool, lifetime: AbortSignal): Tool {
  function check() {
    if (lifetime.aborted) throw new Error('命令已不可用');
  }
  if ('execute' in tool) {
    return {
      id: tool.id,
      name: tool.name,
      get description() { return tool.description; },
      get parameters() { return tool.parameters; },
      execute(input) {
        check();
        const result = tool.execute(input);
        if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
          return Promise.resolve(result).then(value => { check(); return value; });
        }
        return result;
      },
    };
  }
  return {
    id: tool.id,
    namespace: tool.namespace,
    get summary() { return tool.summary; },
    listTools: context => lifetime.aborted ? [] : tool.listTools(context),
    toolLabel: tool.toolLabel && (name => lifetime.aborted ? undefined : tool.toolLabel!(name)),
    async executeTool(name, args, context) {
      check();
      const signal = AbortSignal.any([lifetime, context.signal]);
      signal.throwIfAborted();
      const outcome = await tool.executeTool(name, args, { ...context, signal });
      check();
      signal.throwIfAborted();
      return outcome;
    },
    applyProposal: tool.applyProposal && (async (...args) => {
      check();
      return tool.applyProposal!(...args);
    }),
  };
}
