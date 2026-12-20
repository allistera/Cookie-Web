import { withPrivateDocumentImages } from './documentImages'

// Editor.js and its block tools (about 340 KB) load when the first document
// editor mounts rather than with the editor's own chunk, so the editor's
// chunk stays small. Every later mount reuses the same promise; a failed load
// (offline, a deploy replaced the chunk) is forgotten so the next mount
// tries again.
let modules = null

// The editor takes the loader through inject() under LOAD_EDITOR_JS, so a test
// can hold the load back and see what happens while it is in flight.
export const LOAD_EDITOR_JS = 'loadEditorJs'

function importEditorJs() {
  return Promise.all([
    import('@editorjs/editorjs'),
    import('@editorjs/header'),
    import('@editorjs/list'),
    import('@editorjs/delimiter'),
    import('@editorjs/image'),
    import('editorjs-drag-drop'),
  ])
}

// `importModules` is for tests, which stand in a failing import.
export function loadEditorJs(importModules = importEditorJs) {
  modules ??= importModules()
    // A stale-chunk recovery can settle an import without its module, so a
    // failure here forgets the load too.
    .then(([editorJs, header, list, delimiter, image, dragDrop]) => ({
      EditorJS: editorJs.default,
      Header: header.default,
      List: list.default,
      Delimiter: delimiter.default,
      // Uploaded images are private; the wrapped tool shows them via signed
      // links.
      ImageTool: withPrivateDocumentImages(image.default),
      DragDrop: dragDrop.default,
    }))
    .catch((error) => {
      modules = null
      throw error
    })
  return modules
}
