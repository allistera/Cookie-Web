import { describe, expect, it } from 'vitest'
import { isEditableTarget } from '../dom'

describe('isEditableTarget', () => {
  it('detects form controls and editable elements from both events and nodes', () => {
    const input = document.createElement('input')
    const textarea = document.createElement('textarea')
    const select = document.createElement('select')
    const editableTrue = document.createElement('div')
    editableTrue.setAttribute('contenteditable', 'true')
    const editablePlain = document.createElement('div')
    editablePlain.setAttribute('contenteditable', 'plaintext-only')
    const editableEmpty = document.createElement('div')
    editableEmpty.setAttribute('contenteditable', '')
    const child = document.createElement('span')
    editablePlain.appendChild(child)

    expect(isEditableTarget(input)).toBe(true)
    expect(isEditableTarget({ target: textarea })).toBe(true)
    expect(isEditableTarget({ target: select })).toBe(true)
    expect(isEditableTarget({ target: editableTrue })).toBe(true)
    expect(isEditableTarget({ target: editablePlain })).toBe(true)
    expect(isEditableTarget({ target: editableEmpty })).toBe(true)
    expect(isEditableTarget({ target: child })).toBe(true)
  })

  it('returns false for non-editable elements and contenteditable="false"', () => {
    const button = document.createElement('button')
    const locked = document.createElement('div')
    locked.setAttribute('contenteditable', 'false')

    expect(isEditableTarget(button)).toBe(false)
    expect(isEditableTarget({ target: locked })).toBe(false)
    expect(isEditableTarget({ target: document })).toBe(false)
    expect(isEditableTarget(null)).toBe(false)
  })
})
