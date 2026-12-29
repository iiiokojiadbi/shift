import styles from './home.module.css'

export function Change() {
  return (
    <svg viewBox="0 0 47 40" class={styles.sketch} aria-hidden="true">
      <path fill="var(--mint)" d="m4 7 26-1-1-5 15 11-13 11-1-6-27 1Z" />
      <path fill="var(--mint)" d="m43 23-26 1v-6L2 30l15 9v-5l25-1Z" />
      <path stroke-width="1" d="M5 9q14-1 25-1M41 31l-25 1M32 6l8 6M6 30l8 5" />
    </svg>
  )
}

export function Folder() {
  return (
    <svg viewBox="0 0 44 36" class={styles.sketch} aria-hidden="true">
      <path fill="var(--blue)" d="M3 30 2 5Q1 2 5 3l10-1 6 6 17-1q3 0 2 4l-1 20-31 1q-4 0-5-2Z" />
      <path fill="var(--leaf)" d="M7 16v-6l25-3v7" />
      <path fill="var(--blue)" d="M3 31 7 14Q7 12 12 12l29-1-4 18q-1 2-3 2L4 32" />
      <path d="M5 31q18 1 30-1m-10-4 8-1" stroke-width="1.3" />
    </svg>
  )
}
export function Pencil() {
  return (
    <svg viewBox="0 0 42 40" class={styles.sketch} aria-hidden="true">
      <path fill="var(--leaf)" d="M8 22 29 2q3-2 7 3 4 3 2 6L16 31 4 35Z" />
      <path fill="var(--gold)" d="m8 22 18-17 9 9-19 17z" />
      <path fill="currentColor" d="m6 30 4 3-6 2Z" />
      <path d="M12 26 29 9M7 37q6 1 11-2c9-6 9 4 19-1" />
    </svg>
  )
}
