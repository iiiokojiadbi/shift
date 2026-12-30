import frontmatter from 'remark-frontmatter'
import gfm from 'remark-gfm'
import parse from 'remark-parse'
import { unified } from 'unified'

export const markdownSource = unified().use(parse).use(frontmatter).use(gfm)
