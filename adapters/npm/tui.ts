import type { Plugin } from '@opencode/plugin/tui'
import { limitRpc, modelKey } from './opencode-limits'

// This experimental method is absent from older clients and the server plugin.
type Usage = (input: { sessionID: string; includeText: false }) => Promise<{
  sessionID: string
  window: { model?: { providerID: string; id: string }; limit: number; compactionTrigger?: number }
}>

const plugin: Plugin.Definition = {
  id: limitRpc.id,
  setup(ctx) {
    const { client } = ctx
    const api = (client.experimental as { session?: { contextUsage?: Usage } })?.session
    const rpc = api?.contextUsage && client.rpc?.(limitRpc)
    let stopped = false

    async function refresh(sessionID: string) {
      if (!rpc) return
      const session = ctx.data.session.get(sessionID) ?? (await client.session.get({ sessionID }))
      if (stopped || session.parentID || !session.location?.directory) return
      const location = { directory: session.location.directory }
      const ticket = await rpc.begin({ sessionID }, { location })
      if (typeof ticket !== 'string' || stopped) return
      try {
        const [report, entries] = await Promise.all([
          api?.contextUsage?.({ sessionID, includeText: false }),
          client.config.get({ location }),
        ])
        const window = report?.window
        if (stopped || report?.sessionID !== sessionID || !window?.model) {
          await rpc.report({ sessionID, ticket }, { location })
          return
        }
        let enabled = true
        for (const entry of entries) {
          if (entry.type !== 'document') continue
          const auto = entry.info.compaction?.auto
          if (auto !== undefined) enabled = auto
        }
        await rpc.report(
          {
            sessionID,
            ticket,
            model: modelKey(window.model),
            window: window.limit,
            threshold: enabled ? window.compactionTrigger : null,
          },
          { location },
        )
      } catch {
        // Release the ticket without a reading when either API is unavailable.
        await rpc.report({ sessionID, ticket }, { location })
      }
    }

    // The server coalesces terminals and decides when a new report is due.
    // Its invalidation event can arrive after ours. Ask again on the next step.
    function current(sessionID?: string) {
      const route = ctx.ui.router.current()
      if (route.type !== 'session' || (sessionID && route.sessionID !== sessionID)) return
      void refresh(route.sessionID).catch(() => {})
    }
    const remove = ctx.data.listen(({ details }) => {
      switch (details.type) {
        case 'session.tool.success': {
          const { sessionID, metadata } = details.data
          const message = metadata?.shiftNotice
          if (typeof message !== 'string' || !message) return
          const route = ctx.ui.router.current()
          if (route.type === 'session' && route.sessionID === sessionID) ctx.ui.toast.show({ sessionID, message, duration: 10000 })
          break
        }
        case 'config.updated':
        case 'model.updated':
          current()
          break
        case 'session.model.selected':
        case 'session.viewed':
        case 'session.execution.started':
        case 'session.step.ended':
          current(details.data.sessionID)
      }
    })
    current()
    return () => {
      stopped = true
      remove()
    }
  },
}

export default plugin
