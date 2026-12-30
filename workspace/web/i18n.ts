import i18next from 'i18next'
import { createSignal, flush } from 'solid-js'
import { type Language, statusValues } from '../options'
import type { Settings } from '../settings'
import en from './locales/en'
import ru from './locales/ru'

type Messages = typeof en
type PluralKey<Key> = Key extends `${infer Stem}_one` ? Stem : never
export const languageNames: Record<Language, string> = { ru: 'Русский', en: 'English' }
const translations: Record<Language, Messages> = { en, ru }
const i18n = i18next.createInstance()
void i18n.init({
  initAsync: false,
  lng: 'ru',
  fallbackLng: 'en',
  resources: Object.fromEntries(Object.entries(translations).map(([key, translation]) => [key, { translation }])),
})
const [locale, setLocale] = createSignal<Language>('ru')

export { locale }
export function t(key: keyof Messages | PluralKey<keyof Messages>, values?: Record<string, number | string>) {
  return i18n.t(key, { ...values, lng: locale(), interpolation: { escapeValue: false } })
}
export function configure(settings: Settings) {
  const { language, theme } = settings.ui
  setLocale(language)
  flush()
  document.documentElement.lang = language
  return {
    theme,
    initial: statusValues[settings.cases.default_status],
    get names() {
      return Object.fromEntries(settings.board.statuses.map(id => [statusValues[id], t(id)]))
    },
  }
}
export const date = (value: string) => new Date(value).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' })
