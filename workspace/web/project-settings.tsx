import { render } from '@solidjs/web'
import { createSignal } from 'solid-js'
import { Action, Modal, TextField } from './components/controls'
import { t } from './i18n'
import { api, run } from './ui'

export function projectSettings(root: HTMLElement, path: string, prefix: string) {
  function Settings() {
    const [value, setValue] = createSignal<string>(prefix)
    const [busy, setBusy] = createSignal(false)
    function close() {
      if (!busy()) dispose()
    }
    async function save() {
      if (!/^[a-z][a-z0-9]{0,11}$/i.test(value().trim())) throw Error(t('badPrefix'))
      setBusy(true)
      try {
        await api(path, { action: 'prefix', input: { previous: prefix, prefix: value().trim() } })
        dispose()
      } catch (error) {
        setBusy(false)
        if (error instanceof Error && error.message.startsWith('Revision conflict')) throw Error(t('prefixConflict'))
        throw error
      }
    }
    return (
      <Modal
        class="project-settings"
        initialFocus="input"
        close={close}
        title={t('projectSettings')}
        actions={<Action compact symbol="close" label={t('close')} action={close} disabled={busy()} />}
      >
        <div>
          <h3>{t('casePrefix')}</h3>
          <TextField
            bare
            name="prefix"
            label={t('casePrefix')}
            value={value()}
            change={setValue}
            disabled={busy()}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.isComposing) void run(save)
            }}
          />
          <small>{t('prefixHint')}</small>
        </div>
        <Action primary label={t('save')} disabled={busy()} action={save} />
      </Modal>
    )
  }
  const dispose = render(Settings, root)
}
