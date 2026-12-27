import { createHash } from 'node:crypto'
import { type Plugin } from '@opencode/plugin'
import { acceptMapReceipt, confirmDelivery, containsOffer, mergeClaims, type Project, type WaitNote } from '../../../core/src/index'
import { hasArchive } from '../../../core/src/project/archive'
import { type Session, type sessionStore, type WaitOffer, waitOfferKey } from './sessions'

export function promptDigest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export function waitNoteDigest(note: WaitNote | null): string | null {
  return note === null ? null : promptDigest(JSON.stringify(note))
}

export function matchesWaitOffer(
  offer: Pick<WaitOffer, 'messageID' | 'prefix' | 'length' | 'digest'>,
  messageID: string,
  text: string,
): boolean {
  return offer.messageID === messageID && containsOffer(text, offer.prefix, offer.length, offer.digest, promptDigest)
}

type Client = Parameters<Plugin.Plugin['setup']>[0]
export function deliveryOffers(
  ctx: Pick<Client, 'session'>,
  { keep, loopOf, saveContext }: Pick<ReturnType<typeof sessionStore>, 'keep' | 'loopOf' | 'saveContext'>,
) {
  // Admission events and prompt preparation share the same receipts. Neither waits for the let-go here.
  function receive(session: Session, run: () => Promise<void>): Promise<void> {
    const next = session.receiving.then(run)
    session.receiving = next.catch(() => {})
    return next
  }

  async function saveWaitOffers(sessionID: string, session: Session, offers: WaitOffer[], admitted = session.admitted): Promise<void> {
    // The receipt may precede the first system block, even across a plugin restart.
    const entries = admitted ? [...offers, admitted] : offers
    await keep(waitOfferKey(sessionID), entries.length ? entries : null)
    session.waitOffers = offers
    session.admitted = admitted
  }

  async function promotedOffer(sessionID: string, session: Session) {
    const messages = await ctx.session.context({ sessionID }).catch(() => [])
    return session.waitOffers.find(offer =>
      messages.some(message => message.type === 'user' && matchesWaitOffer(offer, message.id, message.text)),
    )
  }

  async function takeWaitStart(sessionID: string, session: Session) {
    const offer = session.admitted ?? (await promotedOffer(sessionID, session))
    if (!offer?.start) return
    const start = offer.start
    // Seeing the message in history identifies the prepared start. Leave the receipt to the normal prompt or inbox path.
    delete offer.start
    await saveWaitOffers(sessionID, session, session.waitOffers, null)
    return start
  }

  async function confirmWait(sessionID: string, session: Session, offer: WaitOffer, project: Project): Promise<void> {
    const loop = loopOf(sessionID)
    const archive = offer.waiting && project.store.archive && (await hasArchive(project)) ? project : undefined
    // A standalone receipt in the inbox would make the host answer the status row.
    await confirmDelivery(loop, archive, offer.waiting, note => waitNoteDigest(note) === offer.noteDigest)
    await saveWaitOffers(
      sessionID,
      session,
      session.waitOffers.filter(candidate => candidate.waiting !== offer.waiting || candidate.noteDigest !== offer.noteDigest),
      offer.start ? { ...offer, admitted: true } : session.admitted,
    )
  }

  function finishMap(session: Session, map: Session['queuedMaps'][number], accepted: boolean) {
    session.queuedMaps = session.queuedMaps.filter(item => item !== map)
    const looks = session.looks
    if (accepted && !looks.map) {
      if (Object.keys(map.claims).length) session.carried = mergeClaims(session.carried, map.claims)
    } else session.looks = accepted ? acceptMapReceipt(looks, map) : { ...looks, mapNotes: map.pending.concat(looks.mapNotes ?? []) }
  }

  async function confirmNotes(sessionID: string, session: Session) {
    if (!session.startupOffer && !session.pendingNotes && !session.queuedHint && !session.nativeOffer && !session.queuedMaps.length) return
    const messages = await ctx.session.context({ sessionID }).catch(() => undefined)
    if (!messages) return
    const startup = session.startupOffer
    if (startup) {
      const message = messages.find(m => m.type === 'user' && m.id === startup.id)
      if (message?.type === 'user' || (!startup.enqueued && Date.now() >= startup.expires)) {
        if (message?.type === 'user' && message.text.includes(startup.text)) session.looks = { ...session.looks, ownerStarted: true }
        session.startupOffer = undefined
        await saveContext(sessionID, session)
      }
    }
    const queuedMaps = session.queuedMaps
    for (const map of queuedMaps) {
      const message = messages.find(m => m.type === 'user' && m.id === map.id)
      if (message?.type === 'user') finishMap(session, map, message.text.includes(map.text))
      else if (map.expires !== undefined && Date.now() >= map.expires) finishMap(session, map, false)
    }
    if (queuedMaps !== session.queuedMaps) await saveContext(sessionID, session)
    // Only the fingerprint survives a reload. Enqueue alone is reversible.
    const native = session.nativeOffer
    const queued = session.queuedHint
    if (native && !queued) {
      const promoted = messages.find(m => m.type === 'user' && m.id === native.messageID)
      if (promoted?.type === 'user' || (native.expires !== undefined && Date.now() >= native.expires)) {
        if (promoted?.type === 'user' && matchesWaitOffer(native, promoted.id, promoted.text)) {
          session.gauge = { ...session.gauge, unassisted: false }
        } else if (!promoted) {
          // An absent inbox item can still be queued on the server. Retire
          // automatic insertion, leaving a read cue and the saved snapshot.
          const { native: _snapshot, ...rest } = session.gauge
          session.gauge = { ...rest, unassisted: true }
        }
        session.nativeOffer = undefined
        await saveContext(sessionID, session)
      }
    }
    if (queued) {
      const message = messages.find(m => m.type === 'user' && m.id === queued.id)
      if (message?.type === 'user') {
        session.queuedHint = undefined
        session.nativeOffer = undefined
        if (message.text.includes(queued.text)) await queued.confirm()
        else if (message.text.includes(queued.hint.text)) await queued.hint.confirm()
        else await queued.hint.cancel()
        if (native) await saveContext(sessionID, session)
      } else if (queued.expires !== undefined && Date.now() >= queued.expires) {
        // Preparation can fail without an inbox event. Only an admitted message can wait indefinitely.
        session.queuedHint = undefined
        session.nativeOffer = undefined
        await queued.hint.cancel()
        if (native) await saveContext(sessionID, session)
      }
    }
    const pending = session.pendingNotes
    if (pending && messages.some(m => m.type === 'user' && m.id === pending.id && m.text.includes(pending.text))) {
      session.pendingNotes = undefined
      await pending.confirm()
    }
  }

  return { receive, saveWaitOffers, promotedOffer, takeWaitStart, confirmWait, finishMap, confirmNotes }
}
