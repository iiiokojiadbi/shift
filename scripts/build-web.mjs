import solid from '@solidjs/vite-plugin'
import { build } from 'vite'

// Vite loads its compiler under Node. No development server or external assets in the package.
const result = await build({
  configFile: false,
  publicDir: false,
  logLevel: 'error',
  plugins: [solid()],
  build: {
    write: false,
    target: 'es2022',
    cssCodeSplit: false,
    rolldownOptions: { input: 'workspace/web/start.js', output: { format: 'iife', codeSplitting: false } },
  },
})
const files = {}
for (const output of result.output) {
  // The minifier emits the two spaces of a Markdown hard break at the end of a physical line.
  if (output.type === 'chunk' && output.isEntry) files['app.js'] = output.code.replaceAll('`  \n', '`  \\n')
  else if (output.fileName.endsWith('.css')) files['style.css'] = output.source
  else throw Error(`Unexpected browser asset ${output.fileName}`)
}
if (!files['style.css'] || !files['app.js']) throw Error('Missing workspace assets')
process.stdout.write(JSON.stringify(files))
