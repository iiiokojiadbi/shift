import { z } from 'zod'

const text = z.string().trim().min(1)
const points = z.array(text)
const identity = { id: z.int().positive(), revision: z.int().positive() }
const batch = z.array(
  z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('create'), input: z.strictObject({ text, points: points.optional() }) }),
    z.strictObject({ action: z.literal('update'), input: z.strictObject({ ...identity, text, points }) }),
    z.strictObject({ action: z.literal('delete'), input: z.strictObject(identity) }),
  ]),
)

export function parseIdeaChanges(value: unknown) {
  const result = batch.safeParse(value)
  if (!result.success) throw Error(`Invalid idea changes. See sft idea save --help.\n${z.prettifyError(result.error)}`)
  return result.data
}
