// The IDs in configuration stay independent of the case database and display language.
export const statusValues = { hold: 'Hold', todo: 'To Do', in_progress: 'In Progress', done: 'Done' } as const
export type StatusId = keyof typeof statusValues
export const languages = ['ru', 'en'] as const
export type Language = (typeof languages)[number]
export const defaults = {
  schema_version: 1,
  ui: { language: 'ru', theme: 'light' },
  cases: { language: 'ru', default_status: 'todo' },
  board: { statuses: Object.keys(statusValues) as StatusId[] },
} as const
