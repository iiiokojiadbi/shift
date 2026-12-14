import { date, t } from './i18n'
import { button, el } from './ui'

const labels = {
  off: 'backupOff',
  local: 'backupLocal',
  synced: 'backupSynced',
  pending: 'backupPending',
  'local-error': 'backupLocalError',
  'remote-error': 'backupRemoteError',
  configuration: 'backupConfig',
}

export function renderBackup(content, data, open) {
  content.append(
    el('h2', () => t('backup')),
    el('p', () => t(labels[data.state])),
  )
  if (data.state === 'off') return
  if (data.savedAt) content.append(el('p', () => t('backupSaved', { at: date(data.savedAt) })))
  if (data.pushedAt) content.append(el('p', () => t('backupPushed', { at: date(data.pushedAt) })))
  if (data.count) content.append(el('p', () => t('backupQueue', { count: data.count })))
  if (data.outgoing) content.append(el('p', () => t('backupOutgoing')))
  if (data.gap || data.overflow) content.append(el('p', () => t('backupGap')))
  if (!['local', 'synced'].includes(data.state) || data.count || data.overflow) content.append(el('p', () => t('backupHelp')))
  if (!data.history?.length) return
  content.append(el('h3', () => t('backupChanges')))
  for (const { id, title, at } of data.history) {
    const row = button('', () => open(id), null, 'entry shift')
    row.append(
      el('strong', title),
      el('small', () => `${date(at)} · ${id.slice(0, 12)}`),
    )
    content.append(row)
  }
}
