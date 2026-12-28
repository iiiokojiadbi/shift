import { randomUUID } from 'node:crypto'

// Preparation can fail without an inbox event. Only the plugin that saw
// enqueue knows the item can still be waiting behind a long-running tool.
const ADMISSION_WAIT = 10_000
export type Reservation = { expires: number; queuedBy?: string }

export class Admission {
  private readonly instance = randomUUID()

  reserve(): Reservation {
    return { expires: Date.now() + ADMISSION_WAIT }
  }

  enqueue(reservation: Reservation) {
    reservation.queuedBy = this.instance
  }

  // A retry belongs to the next baseline. Releasing it into a watch
  // about to be replaced would discard the change with that watch.
  notice(reservation: Reservation | undefined, text: string | undefined, notice: string, compacting = false) {
    if (text?.includes(notice)) return 'accepted'
    if (text === undefined && (!reservation || !this.expired(reservation))) return 'waiting'
    if (!compacting) return 'retry'
    if (reservation) {
      delete reservation.queuedBy
      reservation.expires = 0
    }
    return 'waiting'
  }

  // Check for promotion in history before releasing an expired reservation.
  expired(reservation: Reservation) {
    return reservation.queuedBy !== this.instance && Date.now() >= reservation.expires
  }
}
