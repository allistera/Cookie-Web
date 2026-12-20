import { Buffer } from 'node:buffer'

// Count each statically imported chunk once, including shared chunks and
// cycles. Dynamic imports have their own feature budgets.
export function staticGraphBytes(bundle, fileName, visited = new Set()) {
  if (visited.has(fileName)) return 0
  const chunk = bundle[fileName]
  if (!chunk || chunk.type !== 'chunk') return 0
  visited.add(fileName)
  return (
    Buffer.byteLength(chunk.code) +
    chunk.imports.reduce(
      (bytes, dependency) => bytes + staticGraphBytes(bundle, dependency, visited),
      0,
    )
  )
}

/**
 * What a lazy chunk costs to open once the app is running: its static graph
 * less the chunks the entry's graph has already loaded. Growth in the entry
 * then counts against the entry's budget only.
 *
 * @internal Exported for its tests.
 */
export function lazyGraphBytes(bundle, fileName, entryFileName) {
  const loaded = new Set()
  staticGraphBytes(bundle, entryFileName, loaded)
  return staticGraphBytes(bundle, fileName, loaded)
}

export function bundleBudgetPlugin() {
  return {
    name: 'bundle-budgets',
    generateBundle(_, bundle) {
      const measurements = []
      const entry = Object.values(bundle).find((chunk) => chunk.type === 'chunk' && chunk.isEntry)
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue
        const id = (chunk.facadeModuleId ?? '').split('?')[0]
        // What each budget counts, and why each limit is what it is (every
        // raise, with its date and reason): docs/bundle-budgets.md. Add a row
        // there when you change one.
        const [budget, lazy] = chunk.isEntry
          ? [544_000, false]
          : id.endsWith('/views/TraditionalInboxView.vue')
            ? [711_000, false]
            : id.endsWith('/components/DocumentEditor.vue') || chunk.name === 'DocumentEditor'
              ? [107_200, true]
              : chunk.name === 'facade' &&
                  chunk.moduleIds?.some((module) => module.includes('/@univerjs/'))
                ? [5_997_800, true]
                : chunk.name === 'editorjs'
                  ? [336_300, true]
                  : [null]
        if (budget === null) continue
        const bytes = lazy
          ? lazyGraphBytes(bundle, chunk.fileName, entry.fileName)
          : staticGraphBytes(bundle, chunk.fileName)
        measurements.push({
          file: chunk.fileName,
          bytes,
          budget,
          ...(lazy && { beyondEntry: true }),
        })
        if (bytes > budget) {
          this.error(
            lazy
              ? `${chunk.fileName} and its static imports add ${bytes} bytes to the entry's, over the ${budget}-byte budget.`
              : `${chunk.fileName} and its static imports total ${bytes} bytes, over the ${budget}-byte budget.`,
          )
        }
      }
      this.emitFile({
        type: 'asset',
        fileName: 'bundle-budgets.json',
        source: JSON.stringify(measurements, null, 2),
      })
    },
  }
}
