import { countTokens } from 'gpt-tokenizer'
import { fitDocuments } from '../core/src/documents/startup-map.ts'

const options = { disallowedSpecial: new Set() }
export const tokens = text => countTokens(text, options)
export const startupMap = budget => fitDocuments(budget, tokens)
