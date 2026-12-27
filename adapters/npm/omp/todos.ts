import { normalize } from 'node:path'
import type { Context, OmpPort, TodoSnapshot } from './port'

// OMP checks the latest branch snapshot before session_stop. A view or a
// failed change does not replace it; a manual edit or an empty list does.
export function openTodos(omp: OmpPort, ctx: Context) {
  if (!omp.getActiveTools().includes('todo')) return false
  const entries = ctx.sessionManager.getBranch()
  for (let i = entries.length - 1; i >= 0; i--) {
    const { customType, data, message } = entries[i]!
    let snapshot: TodoSnapshot | undefined
    if (customType === 'user_todo_edit') snapshot = data as TodoSnapshot
    else if (message?.role === 'toolResult' && message.toolName === 'todo' && !message.isError && message.details?.op !== 'view')
      snapshot = message.details
    if (Array.isArray(snapshot?.phases))
      return snapshot.phases.some(phase =>
        phase.tasks.some(task => task.status === 'pending' || task.status === 'in_progress' || task.status === 'blocked'),
      )
  }
  return false
}

type Scope = {
  getCwd(): string
  ownOverrideValue(limit: Limit): unknown
}
type Limit = {
  get(scope: Scope): number
  override(scope: Scope, value: number): void
  clearOverride(scope: Scope): void
}

type TodoSettings = {
  findScopedSettings(cwd: string): Scope | undefined
  reminders: { get(scope: Scope): boolean }
  limit: Limit
}

// Resolve the optional host modules before acceptance. Only the main OMP
// session needs them, and only when attempting a shift.
export async function loadTodoSettings(): Promise<TodoSettings | undefined> {
  const config = '@oh-my-pi/pi-coding-agent/config'
  try {
    const { findScopedSettings } = await import(config + '/settings')
    const { lookup } = await import(config + '/registry')
    const reminders = lookup('todo.reminders')
    const limit = lookup('todo.remindersMax')
    if (findScopedSettings && reminders?.get && limit?.get && limit.override && limit.clearOverride)
      return { findScopedSettings, reminders, limit }
  } catch {
    // Hosts without scoped overrides retain their normal stop behavior.
  }
}

// Only the stop check reads this limit. Leave mid-turn nudges and the todo
// tool alone. Keep the exact scope for cleanup even after a branch switch.
export class StopReminders {
  settings?: TodoSettings
  private release?: () => void

  pause(cwd: string) {
    if (this.release || !this.settings) return
    const { reminders, limit } = this.settings
    // The active extension scope wins over the path. An empty path rules
    // out a fallback to another session in the same project.
    const scope = this.settings.findScopedSettings('')
    if (!scope?.ownOverrideValue || !cwd || scope.getCwd() !== normalize(cwd) || !reminders.get(scope)) return
    if (!(limit.get(scope) > 0)) return
    const previous = scope.ownOverrideValue(limit)
    // OMP compares the count numerically but preserves the sign in memory.
    // A normal zero written by another extension must survive our cleanup.
    const paused = -0
    this.release = () => {
      if (!Object.is(scope.ownOverrideValue(limit), paused)) return
      if (typeof previous === 'number') limit.override(scope, previous)
      else limit.clearOverride(scope)
    }
    try {
      limit.override(scope, paused)
    } catch {
      this.restore()
    }
  }

  restore() {
    this.release?.()
    this.release = undefined
  }
}
