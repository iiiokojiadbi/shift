import { afterAll, beforeAll } from 'bun:test'
import { nodeStore } from '../../../storage/node'
import { historyRuntime } from '../../npm/test/native-history'
import { cleanup } from '../../npm/test/scratch'

// Direct session calls share the staged module. Installed hooks and the
// independent archive queries still run in their own processes.
export function useHistoryRuntime(ready?: (archive: Awaited<ReturnType<typeof historyRuntime>>) => void) {
  const previous = nodeStore.archive
  beforeAll(async () => {
    const archive = await historyRuntime()
    nodeStore.archive = archive.run
    ready?.(archive)
  }, 60000)
  afterAll(async () => {
    nodeStore.archive = previous
    await cleanup()
  })
}
