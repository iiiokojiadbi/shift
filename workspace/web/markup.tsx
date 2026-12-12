import { preview } from './composer/document'
import { type EditFocus, InlineText } from './composer/inline'
import { Visual, type VisualProps } from './composer/visual'
import visual from './composer/visual.module.css'
import styles from './editor.module.css'

export function InlineMarkup(props: { text: string; label: string; disabled: boolean; edit: (focus: EditFocus) => void }) {
  return (
    <div class={styles.compact}>
      <InlineText class={visual.canvas} label={props.label} disabled={props.disabled} edit={props.edit}>
        <div data-static="">{preview(props.text)}</div>
      </InlineText>
    </div>
  )
}

export function MarkupField(props: VisualProps) {
  return (
    <div class={styles.markup}>
      <h3>{props.label}</h3>
      <Visual {...props} />
    </div>
  )
}

export function CompactField(props: VisualProps) {
  return (
    <div class={styles.compact}>
      <Visual {...props} />
    </div>
  )
}
