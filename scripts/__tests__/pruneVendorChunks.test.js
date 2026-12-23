import { describe, expect, it } from 'vitest'

import {
  pruneExcalidrawLocales,
  pruneHyphenationLoaders,
  pruneVendorChunksPlugin,
} from '../pruneVendorChunks.mjs'

describe('pruneHyphenationLoaders', () => {
  it('keeps only the configured locales in PATTERN_LOADERS', () => {
    const input = `
// pattern-loaders
const PATTERN_LOADERS = {
\t["af"]: () => import("./af-CYmDZ4fF.js"),
\t["de-1901"]: () => import("./de-1901-qqf2iWLB.js"),
\t["en-gb"]: () => import("./en-gb-BGHhUzDC.js"),
\t["en-us"]: () => Promise.resolve().then(() => en_us_exports),
\t["hu"]: () => import("./hu-DghCDVxq.js")
};
export { PATTERN_LOADERS };`

    const result = pruneHyphenationLoaders(input)

    expect(result).not.toBeNull()
    expect(result).toContain('["en-gb"]: () => import("./en-gb-BGHhUzDC.js"),')
    expect(result).toContain('["en-us"]: () => Promise.resolve().then(() => en_us_exports)')
    expect(result).not.toContain('["af"]')
    expect(result).not.toContain('["de-1901"]')
    expect(result).not.toContain('["hu"]')
    expect(result).toContain('export { PATTERN_LOADERS };')
  })

  it('returns null when PATTERN_LOADERS is absent', () => {
    expect(pruneHyphenationLoaders('export const value = 1;')).toBeNull()
  })

  it('returns null when no entries would be removed', () => {
    const input = `const PATTERN_LOADERS = {
\t["en-gb"]: () => import("./en-gb-BGHhUzDC.js"),
\t["en-us"]: () => Promise.resolve().then(() => en_us_exports)
};`
    expect(pruneHyphenationLoaders(input)).toBeNull()
  })
})

describe('pruneExcalidrawLocales', () => {
  it('keeps only the configured Excalidraw locales', () => {
    const input =
      'var YT=Qg({"./locales/ar-SA.json":()=>import("./locales/ar-SA-G6X2FPQ2.js"),"./locales/en.json":()=>import("./locales/en-B4ZKOASM.js"),"./locales/hu-HU.json":()=>import("./locales/hu-HU-A5ZG7DT2.js")});'

    const result = pruneExcalidrawLocales(input)

    expect(result).toBe('var YT=Qg({"./locales/en.json":()=>import("./locales/en-B4ZKOASM.js")});')
  })

  it('returns null when the locale map is absent', () => {
    expect(pruneExcalidrawLocales('export const value = 1;')).toBeNull()
  })

  it('returns null when no entries would be removed', () => {
    const input = 'var YT=Qg({"./locales/en.json":()=>import("./locales/en-B4ZKOASM.js")});'
    expect(pruneExcalidrawLocales(input)).toBeNull()
  })
})

describe('pruneVendorChunksPlugin', () => {
  it('stubs @excalidraw/mermaid-to-excalidraw', () => {
    const plugin = pruneVendorChunksPlugin()
    const resolved = plugin.resolveId('@excalidraw/mermaid-to-excalidraw')
    expect(resolved).toBeTruthy()
    expect(plugin.resolveId('react')).toBeNull()
    expect(plugin.load(resolved)).toContain('export async function parseMermaidToExcalidraw')
  })

  it('only transforms Univer doc-skeleton and Excalidraw prod index modules', () => {
    const plugin = pruneVendorChunksPlugin()
    const transform = plugin.transform.bind({ warn() {} })
    const univerCode = `const PATTERN_LOADERS = {
\t["de-1901"]: () => import("./de-1901.js"),
\t["en-us"]: () => Promise.resolve().then(() => en_us_exports)
};`
    const excalidrawCode =
      'var YT=Qg({"./locales/en.json":()=>import("./locales/en-B4ZKOASM.js"),"./locales/fr-FR.json":()=>import("./locales/fr-FR-RHASNOE6.js")});'

    expect(transform(univerCode, '/repo/src/other.js')).toBeNull()
    const univerResult = transform(
      univerCode,
      '/repo/node_modules/@univerjs/engine-render/lib/es/doc-skeleton-Cwms151V.js',
    )
    expect(univerResult?.code).toContain('["en-us"]')
    expect(univerResult?.code).not.toContain('["de-1901"]')

    const excalidrawResult = transform(
      excalidrawCode,
      '/repo/node_modules/@excalidraw/excalidraw/dist/prod/index.js',
    )
    expect(excalidrawResult?.code).toContain('"./locales/en.json"')
    expect(excalidrawResult?.code).not.toContain('"./locales/fr-FR.json"')
  })
})
