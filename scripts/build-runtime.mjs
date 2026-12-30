import { build } from 'tsdown'
import { rmSync } from 'node:fs'
import { promptDefines } from './prompt-markdown.mjs'

// Only this package's generated runtime directory is owned by this build.
rmSync('lib', { recursive: true, force: true })

await build({
  entry: [
    'src/index.ts',
    'src/http.ts',
    'src/errors.ts',
    'src/driver.ts',
    'src/goal-compaction.ts',
    'src/goal-request.ts',
    'src/goal-adjustment.ts',
    'src/goal-todo.ts',
    'src/plan-contract.ts',
    'src/goal-plan.ts',
    'src/goal-round-requests.ts',
    'src/adjustment-log.ts',
    'src/host-contract.ts',
    'src/objective.ts',
    'src/verifier.ts',
    'src/verifier-context.ts',
    'src/wait-sources.ts',
    'src/tool-mask.ts',
    'src/model-config-store.ts',
    'src/verification-store.ts',
    'src/protocol.ts',
  ],
  outDir: 'lib',
  root: 'src',
  unbundle: true,
  platform: 'node',
  format: 'esm',
  outExtensions: () => ({ js: '.js' }),
  target: 'node22',
  sourcemap: true,
  clean: false,
  dts: false,
  deps: { neverBundle: [/.*/] },
  define: promptDefines(),
})

await build({
  entry: ['src/client.tsx'],
  outDir: 'lib',
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  sourcemap: true,
  clean: false,
  dts: false,
  deps: { neverBundle: ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'] },
  outputOptions: {
    entryFileNames: 'client.js',
    banner: 'window.__ModuleLoader__.load({ id: "dsh-goal-verifier", factory: (require) => {',
    intro: 'var module = { exports: {} }; var exports = module.exports;',
    footer: 'return module.exports; } });',
  },
})
