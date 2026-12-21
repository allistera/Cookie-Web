import DOMPurify from 'dompurify'

import { PLAIN_LANGUAGE, normalizeCodeLanguage } from './codeHighlight'
import { parseCookieLink } from './documentLinks'
import { isPrivateDocumentImage, resolveDocumentImageUrl } from './documentImages'

// The fence/class language tag for a code block; plain text carries none.
function codeLanguage(data) {
  const language = normalizeCodeLanguage(data?.language)
  return language === PLAIN_LANGUAGE ? '' : language
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

const INLINE_OPTIONS = {
  ALLOWED_TAGS: ['b', 'strong', 'i', 'em', 'u', 's', 'del', 'code', 'a', 'br'],
  ALLOWED_ATTR: ['href'],
}

function inline(value) {
  return DOMPurify.sanitize(String(value ?? ''), INLINE_OPTIONS)
}

// Cookie in-app links mean nothing outside the app, so exports keep only
// their text; every other link stays. Export-only: the editor keeps the links.
function exportInline(value) {
  const text = String(value ?? '')
  // Sheets export one call per cell; only text with an anchor needs a DOM.
  if (!/<a[\s>]/i.test(text)) return inline(text)
  const fragment = DOMPurify.sanitize(text, { ...INLINE_OPTIONS, RETURN_DOM_FRAGMENT: true })
  for (const anchor of fragment.querySelectorAll('a')) {
    if (parseCookieLink(anchor.getAttribute('href')) === null) continue
    anchor.replaceWith(...anchor.childNodes)
  }
  const holder = document.createElement('div')
  holder.append(fragment)
  return holder.innerHTML
}

// Editor.js renders stored block HTML as is, and the Worker (and the MCP
// write tool) store whatever HTML a writer sent. Before blocks reach the
// editor, the text of paragraphs, headings and list items (at every depth)
// goes through the same inline allow-list as the export. Anything that is not
// a string — and every other block type — is passed through untouched. The
// result is a copy for display only; the stored blocks are not changed.
function inlineText(value) {
  return String(value) === value ? inline(value) : value
}
function sanitizeListItems(items) {
  if (!Array.isArray(items)) return items
  return items.map((item) => {
    if (String(item) === item) return inline(item)
    if (Object(item) !== item || Array.isArray(item)) return item
    const copy = { ...item }
    if (Object.hasOwn(copy, 'content')) copy.content = inlineText(copy.content)
    if (Object.hasOwn(copy, 'text')) copy.text = inlineText(copy.text)
    if (Object.hasOwn(copy, 'items')) copy.items = sanitizeListItems(copy.items)
    return copy
  })
}
export function sanitizeEditorBlocks(blocks) {
  if (!Array.isArray(blocks)) return []
  return blocks.map((block) => {
    const data = block?.data
    if (Object(data) !== data || Array.isArray(data)) return block
    if (block.type === 'paragraph' || block.type === 'header') {
      if (!Object.hasOwn(data, 'text')) return block
      return { ...block, data: { ...data, text: inlineText(data.text) } }
    }
    if (block.type === 'list' && Object.hasOwn(data, 'items')) {
      return { ...block, data: { ...data, items: sanitizeListItems(data.items) } }
    }
    return block
  })
}

function itemText(item) {
  return item?.content ?? item?.text ?? item ?? ''
}
function checked(item) {
  return item?.meta?.checked ?? item?.checked ?? false
}

function listMarkdown(items, style, depth = 0, start = 1) {
  return items
    .map((item, index) => {
      const prefix =
        style === 'ordered'
          ? `${start + index}.`
          : style === 'checklist'
            ? `- [${checked(item) ? 'x' : ' '}]`
            : '-'
      return (
        `${'    '.repeat(depth)}${prefix} ${exportInline(itemText(item))}\n` +
        listMarkdown(item?.items ?? [], style, depth + 1)
      )
    })
    .join('')
}

function normalizeHeadingLevel(level) {
  const parsed = Number.parseInt(level, 10)
  return Number.isInteger(parsed) ? Math.min(6, Math.max(1, parsed)) : 1
}

function normalizeListStart(start) {
  const parsed = Number.parseInt(start, 10)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 1
}

function listHTML(items, style, start = 1) {
  const tag = style === 'ordered' ? 'ol' : 'ul'
  const safeStart = normalizeListStart(start)
  return (
    `<${tag}${tag === 'ol' ? ` start="${safeStart}"` : ''}>` +
    items
      .map(
        (item) =>
          `<li>${style === 'checklist' ? (checked(item) ? '☑ ' : '☐ ') : ''}${exportInline(itemText(item))}${item?.items?.length ? listHTML(item.items, style) : ''}</li>`,
      )
      .join('') +
    `</${tag}>`
  )
}

// Math.max(...values) passes every value as an argument, which overflows the
// call stack once a big sheet or code block yields a few hundred thousand.
function maxOf(values, floor) {
  return values.reduce((max, value) => (value > max ? value : max), floor)
}

function tableSheets(data) {
  if (!data.workbook) {
    return [{ name: '', rows: Array.isArray(data.content) ? data.content : [] }]
  }
  const { sheets = {}, sheetOrder = Object.keys(sheets) } = data.workbook
  return sheetOrder.map((id) => {
    const sheet = sheets[id]
    if (!sheet) throw new Error('A spreadsheet sheet is missing from the document.')
    const cells = []
    for (const [r, row] of Object.entries(sheet.cellData ?? {})) {
      for (const [c, cell] of Object.entries(row ?? {})) {
        const value = cell?.v ?? cell?.p?.body?.dataStream?.trimEnd() ?? cell?.f ?? ''
        if (value !== '') cells.push([Number(r), Number(c), value])
      }
    }
    const height = maxOf(
      cells.map(([r]) => r + 1),
      0,
    )
    const width = maxOf(
      cells.map(([, c]) => c + 1),
      0,
    )
    if (
      !Number.isSafeInteger(height * width) ||
      height * width > 10000 ||
      cells.some(([r, c]) => r < 0 || c < 0 || !Number.isInteger(r) || !Number.isInteger(c))
    ) {
      throw new Error('This spreadsheet is too large to export; reduce its used range first.')
    }
    const rows = Array.from({ length: height }, () => Array(width).fill(''))
    for (const [r, c, value] of cells) rows[r][c] = escapeHtml(value)
    return { name: sheet.name ?? '', rows }
  })
}

function tablesMarkdown(data) {
  return tableSheets(data)
    .map(({ name, rows }) => {
      if (!rows.length) return name ? `### ${escapeHtml(name)}\n\n` : ''
      const width = maxOf(
        rows.map((row) => row.length),
        0,
      )
      const line = (row) =>
        `| ${Array.from({ length: width }, (_, i) => exportInline(row[i]).replaceAll('|', '&#124;').replaceAll('\n', '<br>')).join(' | ')} |\n`
      return (
        (name ? `### ${escapeHtml(name)}\n\n` : '') +
        line(rows[0]) +
        line(Array(width).fill('---')) +
        rows.slice(1).map(line).join('') +
        '\n'
      )
    })
    .join('')
}

function tablesHTML(data) {
  return tableSheets(data)
    .map(
      ({ name, rows }) =>
        (name ? `<h3>${escapeHtml(name)}</h3>` : '') +
        '<table>' +
        rows
          .map(
            (row) =>
              '<tr>' + row.map((cell) => `<td>${exportInline(cell)}</td>`).join('') + '</tr>',
          )
          .join('') +
        '</table>',
    )
    .join('')
}

function imageURL(data) {
  const url = data.file?.url || data.url || ''
  if (!/^(https?:|data:image\/(png|jpeg|gif|webp);base64,)/i.test(url))
    throw new Error('An image could not be exported.')
  return url
}

// Render saved scenes only when exporting; neither the drawing runtime nor
// the image conversion adds work to ordinary document loading.
function blobToDataUrl(blob, failure) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error(failure))
    reader.readAsDataURL(blob)
  })
}

// Private document images only open through a short-lived signed link, so an
// export embeds the image itself; the file then works outside the app.
async function inlinePrivateImage(block, resolveImage) {
  const signedUrl = await resolveImage(block.data.file.url)
  const response = await fetch(signedUrl)
  if (!response.ok) throw new Error('An image could not be exported.')
  const url = await blobToDataUrl(await response.blob(), 'An image could not be exported.')
  return { ...block, data: { ...block.data, file: { ...block.data.file, url } } }
}

export async function prepareExportBlocks(
  blocks,
  { resolveImage = (url) => resolveDocumentImageUrl(url) } = {},
) {
  return Promise.all(
    blocks.map(async (block) => {
      if (block.type === 'image' && isPrivateDocumentImage(block.data?.file?.url)) {
        return inlinePrivateImage(block, resolveImage)
      }
      if (block.type !== 'excalidraw' || block.data.file?.url || block.data.url) return block
      if (!block.data.elements?.some((element) => !element.isDeleted)) return null
      const { exportToBlob } = await import('@excalidraw/excalidraw')
      const blob = await exportToBlob({
        elements: block.data.elements,
        files: block.data.files ?? {},
        appState: { ...block.data.appState, exportBackground: true },
        mimeType: 'image/png',
      })
      const url = await blobToDataUrl(blob, 'Could not render the drawing.')
      return { type: 'image', data: { file: { url }, caption: '' } }
    }),
  ).then((prepared) => prepared.filter(Boolean))
}

function plainText(value) {
  return DOMPurify.sanitize(String(value ?? ''), { ALLOWED_TAGS: [], RETURN_DOM: true })
    .textContent.replace(/\s+/g, ' ')
    .trim()
}

// GitHub-style anchor: lower case, punctuation dropped, spaces to hyphens,
// with -1, -2... on repeats so every heading gets its own target.
function headingOutline(blocks) {
  const outline = new Map()
  const used = new Map()
  blocks.forEach(({ type, data }, index) => {
    if (type !== 'header') return
    const text = plainText(data?.text)
    if (!text) return
    const base =
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, '')
        .trim()
        .replace(/\s/g, '-') || 'section'
    const seen = used.get(base) ?? 0
    used.set(base, seen + 1)
    const level = normalizeHeadingLevel(data.level)
    outline.set(index, { level, text, slug: seen ? `${base}-${seen}` : base })
  })
  return outline
}

function tocMarkdown(outline) {
  const entries = [...outline.values()]
  if (!entries.length) return ''
  const top = Math.min(...entries.map((entry) => entry.level))
  return (
    entries
      .map(
        ({ level, text, slug }) =>
          `${'  '.repeat(level - top)}- [${escapeHtml(text).replaceAll(']', '&#93;')}](#${slug})\n`,
      )
      .join('') + '\n'
  )
}

function tocHTML(outline) {
  const entries = [...outline.values()]
  if (!entries.length) return ''
  const top = Math.min(...entries.map((entry) => entry.level))
  return (
    '<nav aria-label="Table of contents"><ul>' +
    entries
      .map(
        ({ level, text, slug }) =>
          `<li style="margin-left:${(level - top) * 1.5}em"><a href="#${slug}">${escapeHtml(text)}</a></li>`,
      )
      .join('') +
    '</ul></nav>'
  )
}

export function convertBlocksToMarkdown(blocks, title = '') {
  let markdown = title ? `# ${escapeHtml(title)}\n\n` : ''
  const outline = headingOutline(blocks)
  for (const { type, data } of blocks) {
    switch (type) {
      case 'taskList':
        markdown += `**Live task list${data.label ? ' — ' + escapeHtml(data.label) : ''}**\n\n`
        break
      case 'toc':
        markdown += tocMarkdown(outline)
        break
      case 'header':
        markdown += `${'#'.repeat(normalizeHeadingLevel(data.level))} ${exportInline(data.text)}\n\n`
        break
      case 'paragraph':
        markdown += `${exportInline(data.text)}\n\n`
        break
      case 'list':
        markdown += listMarkdown(data.items ?? [], data.style, 0, data.meta?.start ?? 1) + '\n'
        break
      case 'code': {
        const runs = String(data.code ?? '').match(/`+/g) ?? []
        const fence = '`'.repeat(
          maxOf(
            runs.map((run) => run.length + 1),
            3,
          ),
        )
        markdown += `${fence}${codeLanguage(data)}\n${data.code ?? ''}\n${fence}\n\n`
        break
      }
      case 'delimiter':
        markdown += '---\n\n'
        break
      case 'image':
      case 'excalidraw':
        markdown += `![${escapeHtml(data.caption).replaceAll(']', '&#93;')}](${imageURL(data).replaceAll(')', '%29')})\n\n`
        break
      case 'table':
        markdown += tablesMarkdown(data)
        break
      case 'kanban':
        markdown += (data.lanes ?? [])
          .map(
            (lane) =>
              `### ${escapeHtml(lane.title)}\n\n` +
              (lane.tasks ?? [])
                .map(
                  (task) =>
                    `- **${escapeHtml(task.title)}**${task.description ? `: ${escapeHtml(task.description)}` : ''}\n`,
                )
                .join('') +
              '\n',
          )
          .join('')
        break
      default:
        throw new Error(`The ${type} block cannot be exported.`)
    }
  }
  return markdown
}

export function convertBlocksToHTML(blocks, title = '') {
  let html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>${escapeHtml(title) || 'Document'}</title>
  <style>
    .cookie-export-body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
      max-width: 800px;
      margin: 0 auto;
      padding: 40px;
      line-height: 1.6;
      color: #333;
    }
    .cookie-export-body h1,
    .cookie-export-body h2,
    .cookie-export-body h3 {
      margin-top: 1.5em;
      margin-bottom: 0.5em;
      line-height: 1.2;
    }
    .cookie-export-body h1 { font-size: 2em; }
    .cookie-export-body h2 { font-size: 1.5em; }
    .cookie-export-body h3 { font-size: 1.25em; }
    .cookie-export-body p { margin-bottom: 1em; }
    .cookie-export-body ul,
    .cookie-export-body ol { margin-bottom: 1em; padding-left: 2em; }
    .cookie-export-body code {
      background: #f4f4f4;
      padding: 0.2em 0.4em;
      border-radius: 3px;
      font-family: monospace;
    }
    .cookie-export-body pre {
      background: #f4f4f4;
      padding: 1em;
      border-radius: 6px;
      overflow-x: auto;
    }
    .cookie-export-body pre code {
      background: none;
      padding: 0;
    }
    .cookie-export-body img {
      max-width: 100%;
      height: auto;
      display: block;
      margin: 1em 0;
    }
    .cookie-export-body hr {
      border: none;
      border-top: 1px solid #ddd;
      margin: 2em 0;
    }
    .cookie-export-body table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 1em;
    }
    .cookie-export-body table td,
    .cookie-export-body table th {
      border: 1px solid #ddd;
      padding: 8px;
      text-align: left;
    }
  </style>
</head>
<body>
  <div class="cookie-export-body">
  ${title ? `<h1>${escapeHtml(title)}</h1>` : ''}
`

  const outline = headingOutline(blocks)
  for (const [index, { type, data }] of blocks.entries()) {
    switch (type) {
      case 'taskList':
        html += `<p><strong>Live task list${data.label ? ' — ' + escapeHtml(data.label) : ''}</strong></p>`
        break
      case 'toc':
        html += tocHTML(outline)
        break
      case 'header': {
        const level = normalizeHeadingLevel(data.level)
        const slug = outline.get(index)?.slug
        const id = slug ? ` id="${slug}"` : ''
        html += `<h${level}${id}>${exportInline(data.text)}</h${level}>`
        break
      }
      case 'paragraph':
        html += `<p>${exportInline(data.text)}</p>`
        break
      case 'list':
        html += listHTML(data.items ?? [], data.style, data.meta?.start ?? 1)
        break
      case 'code': {
        const language = codeLanguage(data)
        const attr = language ? ` class="language-${language}"` : ''
        html += `<pre><code${attr}>${escapeHtml(data.code)}</code></pre>`
        break
      }
      case 'delimiter':
        html += '<hr>'
        break
      case 'image':
      case 'excalidraw':
        html += `<img src="${escapeHtml(imageURL(data))}" alt="${escapeHtml(data.caption)}">${data.caption ? `<p>${escapeHtml(data.caption)}</p>` : ''}`
        break
      case 'table':
        html += tablesHTML(data)
        break
      case 'kanban':
        html += (data.lanes ?? [])
          .map(
            (lane) =>
              `<h3>${escapeHtml(lane.title)}</h3><ul>` +
              (lane.tasks ?? [])
                .map(
                  (task) =>
                    `<li><strong>${escapeHtml(task.title)}</strong>${task.description ? `<p>${escapeHtml(task.description)}</p>` : ''}</li>`,
                )
                .join('') +
              '</ul>',
          )
          .join('')
        break
      default:
        throw new Error(`The ${type} block cannot be exported.`)
    }
  }
  return html + '</div></body></html>'
}

// One page layout for a PDF, whether it is downloaded or handed on.
const PDF_LAYOUT = {
  margin: [10, 10, 10, 10],
  image: { type: 'jpeg', quality: 0.98 },
  html2canvas: { scale: 2, useCORS: true },
  jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
}

// Lazy-loaded: exports are rare, so paying for html2pdf (+html2canvas +
// jsPDF, several hundred KB) on every document open is pure waste.
async function loadHtml2pdf() {
  return (await import('html2pdf.js')).default
}

/**
 * Generates and downloads a PDF from document content
 * @param {string} html - HTML content to convert to PDF
 * @param {string} filename - Output filename (without .pdf extension)
 * @param {() => Promise<Function>} loadEngine - Resolves to html2pdf
 */
export async function downloadPDF(html, filename = 'document', loadEngine = loadHtml2pdf) {
  try {
    const html2pdf = await loadEngine()
    await html2pdf()
      .set({ ...PDF_LAYOUT, filename: `${filename}.pdf` })
      .from(html)
      .save()
  } catch (error) {
    console.error('PDF generation failed:', error)
    throw new Error('Failed to generate PDF', { cause: error })
  }
}

/**
 * Generates the same PDF without downloading it, for a caller that sends it
 * somewhere else (the composer attaches it).
 * @param {string} html - HTML content to convert to PDF
 * @param {() => Promise<Function>} loadEngine - Resolves to html2pdf
 * @returns {Promise<Blob>}
 */
export async function renderPDF(html, loadEngine = loadHtml2pdf) {
  try {
    const html2pdf = await loadEngine()
    return await html2pdf().set(PDF_LAYOUT).from(html).outputPdf('blob')
  } catch (error) {
    console.error('PDF generation failed:', error)
    throw new Error('Failed to generate PDF', { cause: error })
  }
}

/**
 * Downloads a markdown file
 * @param {string} markdown - Markdown content
 * @param {string} filename - Output filename (without .md extension)
 */
export function downloadMarkdown(markdown, filename = 'document') {
  const blob = new Blob([markdown], { type: 'text/markdown' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${filename}.md`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

/**
 * Sanitizes filename by removing special characters
 * @param {string} filename - Original filename
 * @returns {string} Sanitized filename
 */
export function sanitizeFilename(filename) {
  return (
    filename
      .replace(/[<>:"/\\|?*]/g, '') // Remove invalid characters
      .replace(/\s+/g, '-') // Replace spaces with hyphens
      .substring(0, 100) // Limit length
      .trim() || 'document'
  )
}
