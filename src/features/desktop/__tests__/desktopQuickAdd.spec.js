import { describe, expect, it, vi } from 'vitest'
import { noteBlocksFromText, runDesktopQuickAdd } from '../desktopQuickAdd'

describe('noteBlocksFromText', () => {
  it('splits multiline text into escaped Editor.js paragraph blocks', () => {
    expect(noteBlocksFromText('First <line>\r\n\r\nSecond & "third" \'quote\'')).toEqual([
      { type: 'paragraph', data: { text: 'First &lt;line&gt;' } },
      { type: 'paragraph', data: { text: 'Second &amp; &quot;third&quot; &#39;quote&#39;' } },
    ])
  })

  it('returns an empty list for blank text', () => {
    expect(noteBlocksFromText('   \n\t  ')).toEqual([])
    expect(noteBlocksFromText(null)).toEqual([])
  })
})

describe('runDesktopQuickAdd', () => {
  it('refuses when the user is signed out', async () => {
    const result = await runDesktopQuickAdd(
      { kind: 'task', title: 'Buy milk' },
      { isAuthenticated: false },
    )
    expect(result).toEqual({ ok: false, error: 'Sign in to Cookie first.' })
  })

  it('rejects missing titles or unknown kinds', async () => {
    expect(
      await runDesktopQuickAdd({ kind: 'task', title: '   ' }, { isAuthenticated: true }),
    ).toEqual({ ok: false, error: 'Enter a title first.' })
    expect(
      await runDesktopQuickAdd({ kind: 'email', title: 'Hello' }, { isAuthenticated: true }),
    ).toEqual({ ok: false, error: 'Enter a title first.' })
  })

  it('creates an inbox task when dueToday is false', async () => {
    const createItem = vi.fn().mockResolvedValue({ id: 'task-1', content: 'Follow up with Sam' })
    const result = await runDesktopQuickAdd(
      { kind: 'task', title: '  Follow up   with Sam ', body: '', dueToday: false },
      {
        isAuthenticated: true,
        today: () => '2026-04-20',
        getTaskItemsStore: async () => ({ createItem }),
      },
    )
    expect(createItem).toHaveBeenCalledWith({ content: 'Follow up with Sam' })
    expect(result).toEqual({
      ok: true,
      id: 'task-1',
      title: 'Follow up with Sam',
      path: '/tasks?project=inbox',
    })
  })

  it('creates a task due today with a description', async () => {
    const createItem = vi.fn().mockResolvedValue({ id: 'task-2', content: 'Ship release' })
    const result = await runDesktopQuickAdd(
      { kind: 'task', title: 'Ship release', body: 'Check release notes', dueToday: true },
      {
        isAuthenticated: true,
        today: () => '2026-04-20',
        getTaskItemsStore: async () => ({ createItem }),
      },
    )
    expect(createItem).toHaveBeenCalledWith({
      content: 'Ship release',
      description: 'Check release notes',
      dueDate: '2026-04-20',
    })
    expect(result).toEqual({
      ok: true,
      id: 'task-2',
      title: 'Ship release',
      path: '/tasks?project=today',
    })
  })

  it('creates a title-only note without sending an extra block patch', async () => {
    const createDocument = vi.fn().mockResolvedValue({ id: 'doc-1', title: 'Quick thought' })
    const request = vi.fn()
    const result = await runDesktopQuickAdd(
      { kind: 'note', title: 'Quick thought', body: '   ' },
      {
        isAuthenticated: true,
        getDocumentsStore: async () => ({ createDocument, request }),
      },
    )
    expect(createDocument).toHaveBeenCalledWith({ title: 'Quick thought' })
    expect(request).not.toHaveBeenCalled()
    expect(result).toEqual({
      ok: true,
      id: 'doc-1',
      title: 'Quick thought',
      path: '/documents/doc-1',
    })
  })

  it('creates a note and patches its paragraph blocks when body text is provided', async () => {
    const createDocument = vi.fn().mockResolvedValue({ id: 'doc-2', title: 'Standup notes' })
    const request = vi.fn().mockResolvedValue({ document: { id: 'doc-2' } })
    const result = await runDesktopQuickAdd(
      { kind: 'note', title: 'Standup notes', body: 'Shipped tray\nNext: docs' },
      {
        isAuthenticated: true,
        getDocumentsStore: async () => ({ createDocument, request }),
      },
    )
    expect(request).toHaveBeenCalledWith('PATCH', {
      body: {
        id: 'doc-2',
        blocks: [
          { type: 'paragraph', data: { text: 'Shipped tray' } },
          { type: 'paragraph', data: { text: 'Next: docs' } },
        ],
      },
    })
    expect(result).toEqual({
      ok: true,
      id: 'doc-2',
      title: 'Standup notes',
      path: '/documents/doc-2',
    })
  })

  it('surfaces an error if patching note blocks fails', async () => {
    const createDocument = vi.fn().mockResolvedValue({ id: 'doc-3', title: 'Draft' })
    const request = vi.fn().mockRejectedValue(new Error('network'))
    const result = await runDesktopQuickAdd(
      { kind: 'note', title: 'Draft', body: 'Body text' },
      {
        isAuthenticated: true,
        getDocumentsStore: async () => ({ createDocument, request }),
      },
    )
    expect(result).toEqual({
      ok: false,
      id: 'doc-3',
      title: 'Draft',
      path: '/documents/doc-3',
      error: 'Note created, but its body could not be saved.',
    })
  })
})
