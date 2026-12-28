import type { Level } from '../../../core/src/index'

export type TodoSnapshot = { op?: string; phases?: { tasks: { status: string }[] }[] }
export type Entry = {
  id?: string
  parentId?: string
  customType?: string
  data?: unknown
  content?: unknown
  message?: { role: string; toolName?: string; isError?: boolean; details?: TodoSnapshot }
}
export type Summary = { summary: string; firstKeptEntryId: string; tokensBefore?: number }
export type CompactEvent = { compactionEntry?: Summary & { id: string }; fromExtension?: boolean }
export type AssistantMessage = { message: { stopReason?: string; content?: readonly unknown[] } }
export type Stop = { last_assistant_message?: { stopReason?: string }; signal: AbortSignal }
export type CompactOptions = {
  internalGuidance: string
  suppressContinuation: true
  onComplete(result: Summary): void
  onError(error: Error): void
}

export type Context = {
  skills?: readonly { name: string; description: string; filePath: string; hide?: boolean; _source?: { level: string } }[]
  toolContext?: { toolCall?: { toolCalls: readonly { name: string }[] } }
  compact?(options: CompactOptions): Promise<void>
  isIdle(): boolean
  hasPendingMessages(): boolean
  cwd: string
  mode: string
  agent: { kind: 'main' | 'sub'; name?: string }
  sessionManager: { getCwd?(): string; getSessionId(): string; getEntries(): readonly Entry[]; getBranch(): readonly Entry[] }
  model?: { provider: string; id: string; contextWindow?: number; maxTokens?: number }
  getContextBreakdown?(): Promise<{ contextWindow: number; thresholdTokens?: number } | undefined>
  getContextUsage(): { tokens: number; contextWindow: number } | undefined
  ui: { notify(text: string, level: Level): void }
}
type Call = { toolName: string; toolCallId: string; input: Record<string, unknown>; parentToolCallId?: string }
type Events = {
  session_clear: unknown
  session_start: unknown
  session_switch: { reason?: string }
  session_tree: { newLeafId?: string; oldLeafId?: string; summaryEntry?: unknown }
  session_branch: unknown
  session_compact: CompactEvent
  assistant_message: AssistantMessage
  session_stop: Stop
  session_shutdown: unknown
  agent_end: { willContinue?: boolean }
  input: { source: string }
  before_agent_start: { prompt?: string; systemPrompt: string[]; reason?: string }
  context: { messages: readonly unknown[] }
  tool_call: Call
  tool_result: Call & { isError: boolean }
  tool_execution_end: { toolCallId: string }
}
export interface OmpPort {
  sendUserMessage?(text: string, options: { attribution: 'agent'; deliverAs: 'aside' | 'followUp' }): Promise<void>
  on<K extends keyof Events>(event: K, handler: (event: Events[K], ctx: Context) => Promise<unknown>): void
  registerTool(tool: {
    name: string
    label: string
    description: string
    parameters: object
    strict: false
    defaultInactive: boolean
    loadMode: 'essential'
    execute(id: string, args: Record<string, unknown>, signal: AbortSignal | undefined, update: unknown, ctx: Context): Promise<unknown>
  }): void
  registerCommand(name: string, command: { description: string; handler: (args: string, ctx: Context) => Promise<void> }): void
  getActiveTools(): string[]
  setActiveTools(names: string[]): Promise<void>
  appendEntry(name: string, data: unknown): void
}
