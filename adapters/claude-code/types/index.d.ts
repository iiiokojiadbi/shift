// The contract must be self-contained: ShiftAfter, Gauge, PendingShift, Looks, WaitNote and LoopState mirror the core's types of the same name.
export type ShiftAfter = 'continue' | 'wait'
export type ShiftReview = 'updated' | 'no_changes_needed'
export type Gauge = {
  base: number | null
  hinted: number | null
  milestone?: 'soft' | 'final'
  progressAt?: number
  offeredHint?: { id: number; milestone?: 'soft' | 'final' }
  offeredProgress?: number
  offeredRecovery?: number
  unassisted: boolean
  growth: Record<string, number>
  whole: boolean
}

export type PendingShift = {
  initial?: string
  after: ShiftAfter
  review?: ShiftReview
  letter: string
  hold: string
  dir: string
  sessionId: string
  about: string
  at: number
}

export type Part = { name: string; hash: string }
export type DocumentPrint = {
  stamp: string
  archived: boolean
  header: string
  content: string
  intro: string
  sections: Part[]
  outline?: { hash: number; sections?: [string, number][]; rows?: number[] }
}
export type MapPrints = {
  suggested?: Record<string, number[]>
  text: string
  map: Record<string, string>
  notices: string
  documents?: Record<string, DocumentPrint>
}

export type Looks = {
  seen: Record<string, string> | null
  running: number
  reads?: string[]
  scanAfterBatch?: boolean
  batchWrites?: Record<string, string>
  map?: MapPrints
  mapNotes?: (string | { note: string; events: [string, 'read' | 'review' | 'added' | 'edited' | 'status', string?, number[]?][] })[]
  written?: readonly string[]
  docs?: Record<string, string>
}

// An owner's message held back while a shift is under way, with what it carried besides the text.
export type HeldMessage = { text: string; attachments?: readonly unknown[] }

// A let-go in flight, whether the owner spoke during it, and their messages held for after the letter.
export type LetGo = { dir?: string; heard: boolean; waiting?: number; held?: HeldMessage[] }

// The letter waiting for the owner's next message, and the shift folder it came from.
export type WaitNote = {
  context: string
  dir: string
  files: string[]
  held?: readonly { text: string; attachments?: readonly unknown[] }[]
}

// The fills observed by the compact hook before appending the letter.
export type LetGoDone = {
  tokensBefore?: number
  tokensAfter?: number
}

// The shift loop's state, as the core's LoopState: one atom, so a change of it is one update.
export type LoopState = {
  pending: (PendingShift & { aborted?: boolean }) | null
  note: WaitNote | null
  letting?: LetGo | null
  sending?: string
  received?: string
}

declare module 'claude-code' {
  // The mod's own tools, as `tools/list` gives them. The generated MCP entry is left out of tsconfig: it is a snapshot of whatever servers were connected at its last save.
  interface McpToolInputs {
    mcp__shift__shift: { action: 'prepare' } | { after: ShiftAfter; review: ShiftReview }
    mcp__shift__shift_start: { language?: 'ru' | 'en'; sources?: string[] }
    mcp__shift__shift_guide: {
      section?: 'docs' | 'editing' | 'flow' | 'migration'
    }
    mcp__shift__shift_sizes: { role?: 'main' | 'worker'; details?: boolean }
    mcp__shift__shift_record: {
      action: string
      entry?: string
      annotation?: string
      source?: string
      focus?: boolean
      reason?: string
      sources?: Array<{
        path: string
        lines?: string
        section?: string
        symbol?: string
        pointer?: string
        focus?: boolean
        routeOnly?: boolean
        note?: string
      }>
      places?: Array<{ name?: string; path?: string; lines?: string; section?: string; symbol?: string; pointer?: string }>
      detach?: number[]
      details?: boolean
      full?: boolean
      allowLarge?: boolean
      targets?: Array<{
        name?: string
        path?: string
        revision?: string
        sections?: string[]
        full?: boolean
        allowLarge?: boolean
        hints?: Array<{ section?: string; lines?: string; replacement: string }>
        edits?: Array<{ lines: string; replacement: string } | { section: string; replacement?: string; append?: string }>
        lines?: string
        find?: string
        section?: string
        replacement?: string
      }>
      name?: string
      path?: string
      revision?: string
      lines?: string
      find?: string
      replacement?: string
      sections?: string[]
      edits?: Array<{ lines: string; replacement: string } | { section: string; replacement?: string; append?: string }>
      section?: string
    }
    mcp__shift__shift_history: {
      action?: 'list' | 'read' | 'compare' | 'export' | 'delete' | 'search' | 'take'
      count?: number
      id?: string
      other?: string
      name?: string
      query?: string
    }
    mcp__shift__shift_status: Record<never, never>
    mcp__shift__shift_setup: { section?: 'backup' | 'migration' }
    mcp__shift__shift_read:
      | { case: string }
      | { link: string }
      | { sources: string; section?: string; name?: string; path?: string; query?: string }
      | { annotation: string }
      | { annotation: 'at'; path: string; after?: string }
      | { annotation: 'at'; name: 'glossary'; after?: string }
      | { annotation: 'review'; after?: string }
      | { name: 'map'; full?: boolean; missing?: string }
      | { path: string; section?: string; numbered?: boolean }
      | { name: string; section?: string; sections?: string[]; numbered?: boolean }
      | { ids: string[]; partial?: boolean }
      | {
          reads: Array<
            { id: string } | { name: string; section?: string; numbered?: boolean } | { path: string; section?: string; numbered?: boolean }
          >
          partial?: boolean
        }
    mcp__shift__doc_outline: { name?: string; path?: string; id?: string; section?: string; filter?: string; page?: number }
    mcp__shift__docs_mentioning: { files: string[] }
  }

  interface PluginState {
    shift: {
      // The shift accepted this turn, the letter waiting for the owner, a let-go in flight: one atom, changed whole.
      loop: LoopState
      // A bare /unshift queues the restored shift ID or true for a notice without a letter.
      // Sending the prompt or receiving the owner's message clears it to false.
      resumeKick: boolean | string
      starting: { session: string; start: { id: string; initial?: string | undefined; continuation?: string } } | null
      gauge: Gauge
      // Session awaiting an automatic compact_boundary after classic.PostCompact.
      autoBoundary: string | null
      // The generation also invalidates a summary still being computed when the settings change.
      limit: { revision: number; sample?: { model: string; window: number; threshold?: number | null } } | null
      // false when the project's settings turn the mod off.
      enabled: boolean
      nonTerminal: boolean
      sendingNamed: boolean
      launchAgent: { name: string | null; pending: boolean }
      workerEditing: boolean
      workerMaps: Record<string, { hashes: Record<string, number>; missing: string[]; unseen?: string[]; assetRoots?: string[] }>
      restoringChildren: string[]
      launchRole: 'main' | 'worker' | 'unverified' | 'off' | null
      // false in a project that has not started Shift: only the tool that starts it is shown.
      started: boolean
      // The doctrine for the system prompt with the tools this project shows, set at the session's start.
      doctrine: string | null
      // map, decisions, glossary as one block, read at the session's start and after each shift.
      files: string | null
      // The session the block was read for: a resume or a /clear in the same process starts no session, so a new id
      // is what tells the block to be read again.
      filesSession: string | null
      countsPending: boolean
      // The records as the mod last saw them, `<stamp>#<fingerprint>` per path from the project's root, null before the
      // first look; and the main agent's tools running now: a change seen while one runs may be its own.
      looks: Looks
      // The shift's message while its let-go runs and the instructions its /compact was asked with, for the compact
      // hook to recognize that compaction and append the message; null when no shift is letting go.
      carry: { text: string; instructions: string } | null
      // What that compaction gave back, before the message was appended: the let-go settles the shift from it.
      letGoDone: LetGoDone | null
    }
  }
}
