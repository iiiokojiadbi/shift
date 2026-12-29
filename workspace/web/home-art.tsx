import { labels, type Section } from './home-sections'
import { locale, t } from './i18n'
import styles from './home.module.css'

function Change() {
  return (
    <svg viewBox="0 0 47 40" class={styles.sketch} aria-hidden="true">
      <path fill="var(--mint)" d="m4 7 26-1-1-5 15 11-13 11-1-6-27 1Z" />
      <path fill="var(--mint)" d="m43 23-26 1v-6L2 30l15 9v-5l25-1Z" />
      <path stroke-width="1" d="M5 9q14-1 25-1M41 31l-25 1M32 6l8 6M6 30l8 5" />
    </svg>
  )
}

function Folder() {
  return (
    <svg viewBox="0 0 44 36" class={styles.sketch} aria-hidden="true">
      <path fill="var(--blue)" d="M3 30 2 5Q1 2 5 3l10-1 6 6 17-1q3 0 2 4l-1 20-31 1q-4 0-5-2Z" />
      <path fill="var(--leaf)" d="M7 16v-6l25-3v7" />
      <path fill="var(--blue)" d="M3 31 7 14Q7 12 12 12l29-1-4 18q-1 2-3 2L4 32" />
      <path d="M5 31q18 1 30-1m-10-4 8-1" stroke-width="1.3" />
    </svg>
  )
}
function Pencil() {
  return (
    <svg viewBox="0 0 42 40" class={styles.sketch} aria-hidden="true">
      <path fill="var(--leaf)" d="M8 22 29 2q3-2 7 3 4 3 2 6L16 31 4 35Z" />
      <path fill="var(--gold)" d="m8 22 18-17 9 9-19 17z" />
      <path fill="currentColor" d="m6 30 4 3-6 2Z" />
      <path d="M12 26 29 9M7 37q6 1 11-2c9-6 9 4 19-1" />
    </svg>
  )
}

function Checklist() {
  return (
    <svg viewBox="0 0 44 40" class={styles.sketch} aria-hidden="true">
      <path fill="var(--leaf)" d="M7 6 36 4l2 32L8 38z" />
      <path fill="var(--rose)" d="m14 3 14-1 1 8-15 1z" />
      <path d="m12 18 3 3 5-7m-7 14 3 3 5-7M24 18l7-1m-6 11 7-1" />
    </svg>
  )
}

function Bulb() {
  return (
    <svg viewBox="0 0 44 40" class={styles.sketch} aria-hidden="true">
      <path fill="var(--peach)" d="M17 29c1-7-8-7-6-16C13 1 32 2 33 14c1 8-7 9-6 14z" />
      <path d="m18 32 8-1m-6 5 5-1M7 17H2m7-9L5 5m31 4 4-4m-2 12h4m-22 9-2-9 5 3 4-4-3 11" />
    </svg>
  )
}

function Seal() {
  return (
    <svg viewBox="0 0 44 40" class={styles.sketch} aria-hidden="true">
      <path fill="var(--violet)" d="M6 7Q14 6 22 2q8 5 16 6-1 23-16 29C11 32 7 24 6 7Z" />
      <path d="m14 18 6 6 10-12M9 10q0 15 12 23" />
    </svg>
  )
}

const drawings = { files: Folder, shifts: Change, notes: Pencil, cases: Checklist, ideas: Bulb, decisions: Seal }

export function sectionDrawing(section: Section) {
  return drawings[section]()
}

export function SectionLabel(props: { section: Section }) {
  const Drawing = drawings[props.section]
  return (
    <>
      <Drawing />
      <span>{t(labels[props.section])}</span>
    </>
  )
}

export function ShiftTime(props: { at: string }) {
  const date = new Date(props.at)
  if (!Number.isFinite(date.getTime())) return null
  return (
    <time datetime={props.at}>
      {date.toLocaleString(locale(), {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })}
    </time>
  )
}
