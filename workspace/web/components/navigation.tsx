import { render } from '@solidjs/web'
import { languageNames, locale, t } from '../i18n'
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
