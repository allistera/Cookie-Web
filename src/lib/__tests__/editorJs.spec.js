import { describe, expect, it } from 'vitest'

import { loadEditorJs } from '../editorJs'

describe('loadEditorJs', () => {
  it('forgets a failed load, including one that settles without its modules', async () => {
    const error = new Error('offline')
    await expect(loadEditorJs(() => Promise.reject(error))).rejects.toBe(error)

    // A stale-chunk recovery resolves the import with nothing in it.
    await expect(loadEditorJs(() => Promise.resolve([]))).rejects.toThrow(TypeError)

    const modules = await loadEditorJs()
    expect(modules.EditorJS.version).toMatch(/^\d+\.\d+/)
    // Once loaded, every later call shares the same load.
    expect(loadEditorJs(() => Promise.reject(error))).toBe(loadEditorJs())
  })
})
