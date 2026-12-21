import { afterEach, describe, expect, it, vi } from 'vitest'

import { downloadPDF, renderPDF } from '../documentExport'

// html2pdf draws through a canvas, which jsdom does not have: the chain it
// builds is recorded here in place of the PDF it would make.
function fakeEngine({ fail = false } = {}) {
  const calls = []
  const worker = {
    set(options) {
      calls.push(['set', options])
      return worker
    },
    from(html) {
      calls.push(['from', html])
      return worker
    },
    async save() {
      calls.push(['save'])
    },
    async outputPdf(type) {
      calls.push(['outputPdf', type])
      if (fail) throw new Error('canvas failed')
      return new Blob(['%PDF-made'], { type: 'application/pdf' })
    },
  }
  return { calls, load: async () => () => worker }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('renderPDF', () => {
  it('makes the PDF and hands it back instead of downloading it', async () => {
    const engine = fakeEngine()

    const blob = await renderPDF('<p>Hello</p>', engine.load)

    expect(await blob.text()).toBe('%PDF-made')
    expect(engine.calls.map(([step]) => step)).toEqual(['set', 'from', 'outputPdf'])
    expect(engine.calls[1][1]).toBe('<p>Hello</p>')
    expect(engine.calls[2][1]).toBe('blob')
  })

  it('lays the page out as a download does', async () => {
    const downloaded = fakeEngine()
    const rendered = fakeEngine()

    await downloadPDF('<p>Hello</p>', 'notes', downloaded.load)
    await renderPDF('<p>Hello</p>', rendered.load)

    const { filename: _filename, ...downloadLayout } = downloaded.calls[0][1]
    expect(rendered.calls[0][1]).toEqual(downloadLayout)
    expect(downloadLayout.jsPDF).toEqual({ unit: 'mm', format: 'a4', orientation: 'portrait' })
  })

  it('reports a failure to make the PDF', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(renderPDF('<p>Hello</p>', fakeEngine({ fail: true }).load)).rejects.toThrow(
      'Failed to generate PDF',
    )
  })
})

describe('downloadPDF', () => {
  it('still saves the PDF under the name it is given', async () => {
    const engine = fakeEngine()

    await downloadPDF('<p>Hello</p>', 'notes', engine.load)

    expect(engine.calls[0][1].filename).toBe('notes.pdf')
    expect(engine.calls.map(([step]) => step)).toEqual(['set', 'from', 'save'])
  })
})
