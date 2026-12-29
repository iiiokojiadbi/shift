import { render } from '@solidjs/web'
import { Select, SelectContent, SelectItem, SelectItemIndicator, SelectTrigger } from '@ui-sdk/solid/select'
import { createMemo, For } from 'solid-js'
import { languageNames, locale, t } from '../i18n'
import { icon, run } from '../ui'
import styles from './navigation.module.css'

export function languageSwitch(language: HTMLElement, change: (language: string) => void) {
  render(
    () => (
      <fieldset class={styles.languages} aria-label={t('language')}>
        {Object.entries(languageNames).map(([code, name], index) => (
          <>
            {index > 0 && <span aria-hidden="true">/</span>}
            <button
              type="button"
              lang={code}
              title={name}
              aria-label={name}
              aria-pressed={code === locale() ? 'true' : 'false'}
              onClick={() => {
                if (code !== locale()) change(code)
              }}
            >
              {code.toUpperCase()}
            </button>
          </>
        ))}
      </fieldset>
    ),
    language,
  )
}

interface Project {
  id: string
  name: string
  root: string
}

export function projectSwitch(
  header: HTMLElement,
  projects: () => Project[],
  selected: () => string | null,
  refresh: () => Promise<void>,
  activate: (id: string) => Promise<void>,
) {
  render(() => {
    const items = createMemo(() => projects().map(({ id, name, root }) => ({ value: id, label: name, root })))
    const title = () => items().find(item => item.value === selected())?.label ?? t('projects')
    return (
      <Select
        items={items()}
        value={selected()}
        onOpenChange={open => {
          if (open) void run(refresh, false)
        }}
        onValueChange={id => {
          if (id !== null) void run(() => activate(id))
        }}
      >
        <SelectTrigger aria-label={t('projects') + ' · ' + title()} title={t('projects')}>
          {icon('layers')}
          <span>{title()}</span>
          {icon('down')}
        </SelectTrigger>
        <SelectContent class={styles.projects} align="start" sideOffset={10}>
          <For each={items()}>
            {item => (
              <SelectItem value={item.value}>
                <span>
                  {item.label}
                  <small>{item.root}</small>
                </span>
                <SelectItemIndicator>{icon('check')}</SelectItemIndicator>
              </SelectItem>
            )}
          </For>
          {!items().length && <small>{t('noProjects')}</small>}
        </SelectContent>
      </Select>
    )
  }, header)
}
