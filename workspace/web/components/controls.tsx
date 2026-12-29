import { type JSX, render } from '@solidjs/web'
import { Button } from '@ui-sdk/solid/button'
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from '@ui-sdk/solid/dialog'
import { Field, FieldLabel } from '@ui-sdk/solid/field'
import { Input } from '@ui-sdk/solid/input'
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from '@ui-sdk/solid/segmented-control'
import { Select, SelectContent, SelectItem, SelectItemIndicator, SelectTrigger, SelectValue } from '@ui-sdk/solid/select'
import { Textarea } from '@ui-sdk/solid/textarea'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { t } from '../i18n'
import { checkHealth, disconnected, icon, reconnected, run } from '../ui'

interface ActionProps {
  label: string
  symbol?: string
  compact?: boolean
  primary?: boolean
  disabled?: boolean
  class?: string
  action: () => unknown
}
export function Action(props: ActionProps) {
  return (
    <Button
      class={props.class}
      data-variant={props.primary ? 'solid' : undefined}
      aria-label={props.symbol ? props.label : undefined}
      title={props.compact ? props.label : undefined}
      disabled={props.disabled}
      onClick={() => run(props.action)}
    >
      {props.symbol && icon(props.symbol)}
      {!props.compact && <span class="control-label">{props.label}</span>}
    </Button>
  )
}

interface ChoiceProps {
  label: string
  value: string
  options: Record<string, string>
  change: (value: string) => void
}
export function Choice(props: ChoiceProps) {
  const items = createMemo(() => Object.entries(props.options).map(([value, label]) => ({ value, label })))
  return (
    <Select
      items={items()}
      value={props.value}
      onValueChange={value => {
        if (value !== null) props.change(value)
      }}
    >
      <SelectTrigger aria-label={props.label}>
        <SelectValue />
        {icon('down')}
      </SelectTrigger>
      <SelectContent>
        {items().map(item => (
          <SelectItem value={item.value}>
            <span class="control-label">{item.label}</span>
            <SelectItemIndicator>{icon('check')}</SelectItemIndicator>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function Segments(props: ChoiceProps) {
  return (
    <SegmentedControl
      aria-label={props.label}
      value={props.value}
      onValueChange={value => {
        if (value !== null) props.change(value)
      }}
    >
      <SegmentedControlIndicator />
      <For each={Object.keys(props.options)}>
        {value => (
          <SegmentedControlItem value={value}>
            <span class="control-label">{props.options[value]}</span>
          </SegmentedControlItem>
        )}
      </For>
    </SegmentedControl>
  )
}

export function SearchField(props: { label: string; value: string; change: (value: string) => void; class: string; clear?: string }) {
  let field!: HTMLInputElement
  return (
    <div class={props.class}>
      {icon('search')}
      <input
        ref={node => {
          field = node
          field.setAttribute('type', 'search')
        }}
        aria-label={props.label}
        placeholder={props.label}
        value={props.value}
        onInput={event => props.change(event.currentTarget.value)}
      />
      <Show when={props.clear && props.value}>
        <button
          aria-label={props.clear}
          onClick={() => {
            props.change('')
            field.focus()
          }}
        >
          {icon('close')}
        </button>
      </Show>
    </div>
  )
}

interface TextProps {
  label: string
  name?: string
  value: string
  change: (value: string) => void
  onKeyDown?: (e: KeyboardEvent) => void
  bare?: boolean
  disabled?: boolean
  placeholder?: string
  rows?: number
}
export function TextField(props: TextProps) {
  if (props.bare)
    return props.rows ? (
      <Textarea
        aria-label={props.label}
        onKeyDown={props.onKeyDown}
        disabled={props.disabled}
        name={props.name}
        rows={props.rows}
        placeholder={props.placeholder}
        value={props.value}
        onValueChange={props.change}
      />
    ) : (
      <Input
        aria-label={props.label}
        onKeyDown={props.onKeyDown}
        disabled={props.disabled}
        name={props.name}
        placeholder={props.placeholder}
        value={props.value}
        onValueChange={props.change}
      />
    )
  return (
    <Field>
      <FieldLabel>{props.label}</FieldLabel>
      {props.rows ? (
        <Textarea name={props.name} rows={props.rows} placeholder={props.placeholder} value={props.value} onValueChange={props.change} />
      ) : (
        <Input name={props.name} value={props.value} onValueChange={props.change} />
      )}
    </Field>
  )
}
function Connection(props: { retry: () => Promise<unknown>; missing?: () => boolean }) {
  const [checking, setChecking] = createSignal(false)
  async function retry() {
    setChecking(true)
    await run(props.retry, false)
    setChecking(false)
  }
  return (
    <Show
      when={disconnected() || props.missing?.()}
      fallback={
        <Show when={reconnected()}>
          <p role="status" class="reconnected">
            {t('reconnected')}
          </p>
        </Show>
      }
    >
      <div class="connection">
        <p role="status">
          <Show when={disconnected()} fallback={t('loadAgain')}>
            {t('noConnection')} {t('restartServer')} <code>sft web --no-open</code>
          </Show>
        </p>
        <Button disabled={checking()} onClick={retry}>
          {checking() ? t('checkingConnection') : t('checkConnection')}
        </Button>
      </div>
    </Show>
  )
}

export function mountConnection(container: HTMLElement, missing: () => boolean, retry: () => Promise<void>) {
  render(() => <Connection retry={retry} missing={missing} />, container)
}

export function Modal(props: {
  title: JSX.Element
  close: () => void
  actions: JSX.Element
  children: JSX.Element
  class: string
  initialFocus: string
}) {
  return (
    <Dialog
      open
      closeOnOutsidePress={false}
      onOpenChange={next => {
        if (!next) props.close()
      }}
    >
      <DialogBackdrop />
      <DialogContent class={props.class} initialFocus={props.initialFocus}>
        <div class="heading">
          <DialogTitle>{props.title}</DialogTitle>
          {props.actions}
        </div>
        <div class="modal-feedback">
          <Connection retry={checkHealth} />
          <p id="modal-error" role="alert" />
        </div>
        {props.children}
      </DialogContent>
    </Dialog>
  )
}

export function Confirmation(props: {
  title: string
  message: string
  cancelLabel: string
  acceptLabel: string
  cancel: () => void
  accept: () => void
}) {
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) props.cancel()
      }}
    >
      <DialogBackdrop />
      <DialogContent class="confirmation" initialFocus="button">
        <DialogTitle>{props.title}</DialogTitle>
        <p>{props.message}</p>
        <div>
          <Button onClick={props.cancel}>
            <span class="control-label">{props.cancelLabel}</span>
          </Button>
          <Button data-variant="solid" onClick={props.accept}>
            <span class="control-label">{props.acceptLabel}</span>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
