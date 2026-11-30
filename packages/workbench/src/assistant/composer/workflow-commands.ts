export type AssistantWorkflowCommandId = 'plan' | 'goal' | 'grill-me' | 'learn';
export type StickyWorkflowMode = 'plan' | 'goal' | 'grill-me';

export interface ResolvedWorkflowCommand {
  id: AssistantWorkflowCommandId;
  /** User-facing prompt text sent in the conversation turn. */
  userPrompt: string;
  /** System-level workflow directive injected for this turn. */
  systemDirective: string;
  /** Whether hard read-only tool sandbox is enforced for this command. */
  readOnlySandbox?: boolean;
  /** Whether autonomous goal loop + goal_complete gate is enforced. */
  goalMode?: boolean;
  /** Optional elevated tool-calling round limit for this turn. */
  maxRounds?: number;
  /** Whether diagnostics tools should be eagerly exposed from round 1. */
  eagerDiagnosticsTools?: boolean;
  /** Whether long-term memory tools should be eagerly exposed from round 1. */
  eagerMemoryTools?: boolean;
}

export interface WorkflowRuntimePolicy {
  /** Session-level sticky mode active for this turn (null for ordinary / one-shot turns). */
  activeMode: StickyWorkflowMode | null;
  /** Workflow system directives to inject for this turn. */
  directives: { id: AssistantWorkflowCommandId; content: string }[];
  /** Hard read-only sandbox: strips edit/write/shell/proposal tools at engine & bridge layers. */
  readOnlySandbox: boolean;
  /** Autonomous goal loop: enables goal_complete verification gate and elevated budgets. */
  goalMode: boolean;
  /** Optional elevated round limit. */
  maxRounds?: number;
  /** Eagerly expose check_diagnostics from round 1. */
  eagerDiagnosticsTools: boolean;
  /** Eagerly expose memory_* tools from round 1. */
  eagerMemoryTools: boolean;
}

const WORKFLOW_COMMAND_ALIASES: Readonly<Record<string, AssistantWorkflowCommandId>> = {
  plan: 'plan',
  planning: 'plan',
  goal: 'goal',
  deep: 'goal',
  'grill-me': 'grill-me',
  grill: 'grill-me',
  interview: 'grill-me',
  learn: 'learn',
  remember: 'learn',
};

export function isWorkflowCommandId(id: string): id is AssistantWorkflowCommandId {
  return id === 'plan' || id === 'goal' || id === 'grill-me' || id === 'learn';
}

export function isStickyWorkflowMode(id: string): id is StickyWorkflowMode {
  return id === 'plan' || id === 'goal' || id === 'grill-me';
}

const WORKFLOW_DIRECTIVES: Readonly<Record<AssistantWorkflowCommandId, string>> = {
  plan: [
    '当前处于 /plan（计划模式 · 只读沙箱已锁定）。宿主已禁用所有文件写入、对象变更与终端执行工具，请严格遵循以下工作流：',
    '1. 只读调研：优先阅读与任务相关的文档、代码、任务对象或上下文，摸清现状与约束。',
    '2. 澄清歧义：若关键需求、范围或取舍尚不明确，优先调用 ask_user 提出聚焦问题。',
    '3. 输出结构化实施计划：包含「目标与范围」「关键决策与取舍」「分步实施步骤（注明具体文件路径/文档）」「验证与验收标准」。',
    '4. 等待批准：结尾告知用户可继续微调计划，或点击输入框上方的「按计划执行」正式解锁写入并开始实施。',
  ].join('\n'),
  goal: [
    '当前处于 /goal（深度目标模式 · 自动闭环）。宿主已提高工具轮次与提案预算，并启用了 goal_complete 完成核验门禁，请严格遵循以下工作流：',
    '1. 端到端达成目标：将用户目标拆解为清晰里程碑，逐项彻底调查、实施并推进，不要停留在肤浅大纲或半成品。',
    '2. 持续自检与闭环验证：每完成关键修改后主动核对结果（重读改动文件、调用 check_diagnostics 或运行测试），发现边界问题或错误时自行修复。',
    '3. 显式闭环：全部完成并实际核验后，必须先调用 goal_complete(summary, verified=true) 登记核验结果，再输出简洁的最终交付总结；若遇到必须由用户介入的外部阻塞，请调用 ask_user 或调用 goal_complete(verified=false, blocked=true, blockerReason=...)。',
  ].join('\n'),
  'grill-me': [
    '当前处于 /grill-me（深度追问对齐 · 只读访谈沙箱已锁定）。宿主已禁用所有写入与执行工具，请扮演严谨但建设性的方案评审者：',
    '1. 先查再问：先只读检查工作区相关文档、代码或历史上下文，能从现有资料确认的事实不要拿来问用户。',
    '2. 沿决策树逐层深挖：主动压力测试隐含假设、边界条件、异常场景、权衡取舍与验收口径。',
    '3. 控制每轮节奏：每轮只提 1 到 3 个最关键、最高杠杆的问题；优先调用 ask_user 弹出结构化选项并标注你的推荐项。',
    '4. 收敛后交接：当核心分歧与盲区全部收敛后，汇总一份清晰的一致结论，并提示用户可点击「生成实施计划」转入计划模式或结束追问。',
  ].join('\n'),
  learn: [
    '当前处于 /learn（沉淀规则与经验）模式。宿主已直接加载长期记忆工具，请将本次对话中的纠偏、用户偏好、踩坑解法或可复用流程沉淀下来：',
    '1. 提炼高价值经验：回顾近期对话与用户本次说明，提炼具体、可执行、避免重复犯错的规则或偏好（说明“做什么 / 避免什么 / 原因”）。',
    '2. 选择合适的持久化位置：',
    '   - 跨会话个人偏好、事实或高频注意事项：先调用 memory_recall 检查是否已有类似记录避免重复，再调用 memory_store 写入长期记忆（合理设置 tier / scene / tags）。',
    '   - 工作区级团队约定或可复用多步工作流：以审阅建议（mode="review" 或提案）形式提出写入/更新 .tano/rules/ 或 .tano/skills/，让用户确认后再落盘（除非用户明确要求直接写入）。',
    '3. 如实汇报：清楚列出提炼出的条目以及实际写入的记忆 ID 或生成的规则建议。',
  ].join('\n'),
};

export function resolveWorkflowCommand(
  id: AssistantWorkflowCommandId,
  args = '',
): ResolvedWorkflowCommand {
  const trimmedArgs = args.trim();
  const userPrompt = trimmedArgs ? `/${id} ${trimmedArgs}` : `/${id}`;
  return {
    id,
    userPrompt,
    systemDirective: WORKFLOW_DIRECTIVES[id],
    ...(id === 'plan' || id === 'grill-me' ? { readOnlySandbox: true } : {}),
    ...(id === 'goal' ? { goalMode: true, maxRounds: 40, eagerDiagnosticsTools: true } : {}),
    ...(id === 'learn' ? { eagerMemoryTools: true } : {}),
  };
}

const WORKFLOW_TOKEN_PATTERN =
  /(^|[^a-zA-Z0-9._~:/\\-])\/([a-zA-Z0-9_-]+)(?![a-zA-Z0-9_/-]|\.[a-zA-Z0-9])/g;

/**
 * Find all workflow slash commands (`/plan`, `/goal`, `/grill-me`, `/learn` or aliases)
 * anywhere in a prompt (leading, trailing, or mid-sentence), ignoring URLs and file paths.
 */
export function parseWorkflowCommandPrompts(prompt: string): ResolvedWorkflowCommand[] {
  const trimmed = prompt.trim();
  const found: ResolvedWorkflowCommand[] = [];
  const seen = new Set<AssistantWorkflowCommandId>();
  for (const match of trimmed.matchAll(WORKFLOW_TOKEN_PATTERN)) {
    const rawName = (match[2] ?? '').toLocaleLowerCase();
    const id = WORKFLOW_COMMAND_ALIASES[rawName];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    found.push({
      ...resolveWorkflowCommand(id),
      userPrompt: trimmed,
    });
  }
  return found;
}

/**
 * Parse the first workflow slash command (`/plan`, `/goal`, `/grill-me`, `/learn` or aliases)
 * anywhere in a submitted prompt. Returns null when no workflow command token is present.
 */
export function parseWorkflowCommandPrompt(prompt: string): ResolvedWorkflowCommand | null {
  return parseWorkflowCommandPrompts(prompt)[0] ?? null;
}

/**
 * Combine the session's sticky workflow mode with any inline `/plan`, `/goal`, `/grill-me`, `/learn`
 * tokens in the submitted prompt into concrete engine & bridge runtime switches.
 */
export function resolveWorkflowRuntimePolicy(
  currentMode: StickyWorkflowMode | null,
  prompt: string,
): WorkflowRuntimePolicy {
  const inlineCommands = parseWorkflowCommandPrompts(prompt);
  // If the prompt explicitly invokes a sticky workflow command, switch session mode to the last one mentioned.
  let activeMode: StickyWorkflowMode | null = currentMode;
  for (const cmd of inlineCommands) {
    if (isStickyWorkflowMode(cmd.id)) activeMode = cmd.id;
  }

  const directives: { id: AssistantWorkflowCommandId; content: string }[] = [];
  const added = new Set<AssistantWorkflowCommandId>();
  const addDirective = (id: AssistantWorkflowCommandId) => {
    if (added.has(id)) return;
    added.add(id);
    directives.push({ id, content: WORKFLOW_DIRECTIVES[id] });
  };

  for (const cmd of inlineCommands) addDirective(cmd.id);
  if (activeMode) addDirective(activeMode);

  const readOnlySandbox = activeMode === 'plan' || activeMode === 'grill-me';
  const goalMode = activeMode === 'goal' && !readOnlySandbox;
  const eagerMemoryTools = inlineCommands.some(cmd => cmd.eagerMemoryTools);
  const eagerDiagnosticsTools = goalMode;

  return {
    activeMode,
    directives,
    readOnlySandbox,
    goalMode,
    ...(goalMode ? { maxRounds: 40 } : {}),
    eagerDiagnosticsTools,
    eagerMemoryTools,
  };
}
