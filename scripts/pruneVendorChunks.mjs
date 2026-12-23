const MERMAID_STUB_ID = '\0disabled:mermaid-to-excalidraw'
const MERMAID_STUB_CODE = `export async function parseMermaidToExcalidraw() {
  throw new Error('Mermaid-to-Excalidraw is disabled in this build.')
}
`

const UNIVER_DOC_SKELETON_RE =
  /\/node_modules\/@univerjs\/engine-render\/lib\/es\/doc-skeleton-[^/]+\.js$/
const PATTERN_LOADERS_RE = /(const PATTERN_LOADERS = \{)([\s\S]*?)(\n\};)/
const PATTERN_ENTRY_RE = /^\s*\["([^"]+)"\]:.*$/gm

const EXCALIDRAW_INDEX_RE = /\/node_modules\/@excalidraw\/excalidraw\/dist\/prod\/index\.js$/
const EXCALIDRAW_LOCALE_MAP_RE =
  /\{"\.\/locales\/[^"]+\.json":\(\)=>import\("\.\/locales\/[^"]+"\)(?:,"\.\/locales\/[^"]+\.json":\(\)=>import\("\.\/locales\/[^"]+"\))*\}/
const EXCALIDRAW_LOCALE_ENTRY_RE =
  /"\.\/locales\/([^"]+)\.json":\(\)=>import\("\.\/locales\/[^"]+"\)/g

export const KEPT_HYPHENATION_LOCALES = new Set(['en-us', 'en-gb'])
export const KEPT_EXCALIDRAW_LOCALES = new Set(['en'])

export function pruneHyphenationLoaders(code, keep = KEPT_HYPHENATION_LOCALES) {
  const match = PATTERN_LOADERS_RE.exec(code)
  if (!match) return null

  const [, open, body, close] = match
  const keptLines = []
  let removed = 0
  for (const entry of body.matchAll(PATTERN_ENTRY_RE)) {
    const line = entry[0]
    const locale = entry[1]
    if (keep.has(locale)) {
      keptLines.push(line.replace(/,\s*$/, ''))
    } else {
      removed += 1
    }
  }
  if (removed === 0) return null

  const replacement = `${open}\n${keptLines.join(',\n')}\n${close.trimStart()}`
  return code.slice(0, match.index) + replacement + code.slice(match.index + match[0].length)
}

export function pruneExcalidrawLocales(code, keep = KEPT_EXCALIDRAW_LOCALES) {
  const match = EXCALIDRAW_LOCALE_MAP_RE.exec(code)
  if (!match) return null

  const keptEntries = []
  let removed = 0
  for (const entry of match[0].matchAll(EXCALIDRAW_LOCALE_ENTRY_RE)) {
    const locale = entry[1]
    if (keep.has(locale)) {
      keptEntries.push(entry[0])
    } else {
      removed += 1
    }
  }
  if (removed === 0) return null

  return (
    code.slice(0, match.index) +
    `{${keptEntries.join(',')}}` +
    code.slice(match.index + match[0].length)
  )
}

export function pruneVendorChunksPlugin() {
  return {
    name: 'prune-vendor-chunks',
    enforce: 'pre',
    resolveId(id) {
      if (id === '@excalidraw/mermaid-to-excalidraw') return MERMAID_STUB_ID
      return null
    },
    load(id) {
      if (id === MERMAID_STUB_ID) return MERMAID_STUB_CODE
      return null
    },
    transform(code, id) {
      const normalized = id.split('?')[0].replaceAll('\\', '/')
      if (UNIVER_DOC_SKELETON_RE.test(normalized)) {
        const pruned = pruneHyphenationLoaders(code)
        if (pruned !== null) return { code: pruned, map: null }
        if (!code.includes('const PATTERN_LOADERS = {')) {
          this.warn(
            `Expected PATTERN_LOADERS in ${normalized}; Univer hyphenation patterns were not pruned.`,
          )
        }
        return null
      }
      if (EXCALIDRAW_INDEX_RE.test(normalized)) {
        const pruned = pruneExcalidrawLocales(code)
        if (pruned !== null) return { code: pruned, map: null }
        if (!code.includes('"./locales/en.json":()=>import(')) {
          this.warn(
            `Expected Excalidraw locale map in ${normalized}; Excalidraw locales were not pruned.`,
          )
        }
        return null
      }
      return null
    },
  }
}
