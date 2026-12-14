import { render } from '@solidjs/web'
import { createSignal, Show } from 'solid-js'
import { Action, Confirmation } from './components/controls'
import { t } from './i18n'
import { run } from './ui'

export function shiftCleanup(root: HTMLElement, id: string, discard: () => Promise<void>) {
  return render(() => {
    const [confirming, confirm] = createSignal(false)
    const [busy, setBusy] = createSignal(false)
    async function remove() {
      if (busy()) return
      setBusy(true)
      confirm(false)
      try {
        await discard()
      } finally {
        setBusy(false)
      }
    }
    return (
      <>
        <Action label={t('discardShift')} symbol="trash" disabled={busy()} action={() => confirm(true)} />
        <Show when={confirming()}>
          <Confirmation
            title={t('discardShiftTitle', { id })}
            message={t('discardShiftWarning')}
            cancelLabel={t('cancel')}
            acceptLabel={t('discardShift')}
            cancel={() => confirm(false)}
            accept={() => run(remove)}
          />
        </Show>
      </>
    )
  }, root)
}
