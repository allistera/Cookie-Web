import { Lexer, Parser, Renderer } from 'marked'

import { codeLanguageFromHint } from './codePaste'
import { sanitizeEditorBlocks } from './documentExport'
import { tableBlockData } from './tablePaste'

function literal(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

// Match the editor's inline tools so bold and italic survive its save sanitizer.
class DocumentRenderer extends Renderer {
  strong({ tokens }) {
    return `<b>${this.parser.parseInline(tokens)}</b>`
  }

  em({ tokens }) {
    return `<i>${this.parser.parseInline(tokens)}</i>`
  }

  html({ raw }) {
    return literal(raw)
  }

  image({ raw }) {
    return literal(raw)
  }
}

function inline(tokens) {
  return Parser.parseInline(tokens, { renderer: new DocumentRenderer() })
}

function listItems(list, style) {
  return list.items.map((item) => {
    const content = []
    const items = []
    for (const token of item.tokens) {
      if (token.type === 'list') items.push(...listItems(token, style))
      else if (token.type !== 'space') {
        const isText = token.type === 'text' || token.type === 'paragraph'
        content.push(isText && token.tokens ? inline(token.tokens) : literal(token.raw))
      }
    }
    const taskMark = item.task && style !== 'checklist' ? (item.checked ? '[x] ' : '[ ] ') : ''
    return {
      content: taskMark + content.join('<br>'),
      items,
      meta: item.task ? { checked: item.checked } : {},
    }
  })
}

function block(token) {
  switch (token.type) {
    case 'heading':
      return {
        type: 'header',
        data: { level: Math.min(token.depth, 3), text: inline(token.tokens) },
      }
    case 'paragraph':
      return { type: 'paragraph', data: { text: inline(token.tokens) } }
    case 'hr':
      return { type: 'delimiter', data: {} }
    case 'code':
      return {
        type: 'code',
        data: { code: token.text, language: codeLanguageFromHint(token.lang?.split(/\s/)[0]) },
      }
    case 'list': {
      const style = token.ordered
        ? 'ordered'
        : token.items.every((item) => item.task)
          ? 'checklist'
          : 'unordered'
      const meta = token.ordered ? { start: token.start, counterType: 'numeric' } : {}
      return { type: 'list', data: { style, meta, items: listItems(token, style) } }
    }
    case 'table':
      return {
        type: 'table',
        data: tableBlockData(
          [token.header, ...token.rows].map((row) => row.map((cell) => literal(cell.text))),
        ),
      }
    default:
      return {
        type: 'paragraph',
        data: { text: literal(token.raw.trimEnd()).replaceAll('\n', '<br>') },
      }
  }
}

export function markdownToDocumentBlocks(source) {
  const tokens = Lexer.lex(source)
  return sanitizeEditorBlocks(tokens.filter((token) => token.type !== 'space').map(block))
}
