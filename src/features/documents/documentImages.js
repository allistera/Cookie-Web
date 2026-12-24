import { TASKS_API_URL } from '../../lib/apiWorkers'
import { api } from '../../lib/api'
import { authHeaders } from '../../lib/authHeaders'
import { UNTRACKED } from '../../lib/jsonRequest'

// Document images live in Cookie's private file storage. A document keeps a
// permanent private URL that names the image but cannot be opened; to show
// one, the tasks Worker returns the bytes of the caller's own image
// (GET /tasks/document-image-content) and the page shows them from memory.
// The host dates from when these files were in Vercel Blob and is only a label.

const PRIVATE_IMAGE_HOST = /\.private\.blob\.vercel-storage\.com$/i

const objectUrls = new Map()

export function isPrivateDocumentImage(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && PRIVATE_IMAGE_HOST.test(parsed.hostname)
  } catch {
    return false
  }
}

/**
 * The bytes of the caller's own private document image.
 *
 * @param {string} url
 * @param {{ getHeaders?: () => Promise<Record<string, string>> }} [options]
 * @returns {Promise<Blob>}
 */
export function fetchDocumentImage(url, { getHeaders = authHeaders } = {}) {
  return api(TASKS_API_URL, getHeaders).get('/tasks/document-image-content', {
    ...UNTRACKED,
    params: { url },
    cache: 'no-store',
    responseType: 'blob',
  })
}

/**
 * A URL that can be used as <img src> for a stored document image: the image
 * itself for ordinary URLs, an in-memory copy for private ones. The copy is
 * kept for the life of the page, so reopening a document does not download
 * its images again.
 *
 * @param {string} url
 * @param {{ getHeaders?: () => Promise<Record<string, string>> }} [options]
 * @internal
 */
export function resolveDocumentImageUrl(url, options) {
  if (!isPrivateDocumentImage(url)) return Promise.resolve(url)
  const cached = objectUrls.get(url)
  if (cached) return cached
  const pending = fetchDocumentImage(url, options).then(
    (blob) => URL.createObjectURL(blob),
    (error) => {
      // Let the next render retry rather than caching the failure.
      if (objectUrls.get(url) === pending) objectUrls.delete(url)
      throw error
    },
  )
  objectUrls.set(url, pending)
  return pending
}

/** @internal */
export function clearDocumentImageCache() {
  objectUrls.clear()
}

/**
 * Wraps Editor.js's image tool so private images render from an in-memory
 * copy while the block keeps saving the permanent private URL.
 *
 * The tool stores and shows an image through its `image` setter, which its
 * constructor also calls for saved blocks, so the override covers both a
 * reopened document and a fresh upload. It mirrors @editorjs/image's setter
 * (the file goes in this._data.file); the private-image test in
 * e2e/documents.spec.js exercises the real tool.
 *
 * @param {any} ImageTool
 * @param {(url: string) => Promise<string>} [resolve]
 */
export function withPrivateDocumentImages(
  ImageTool,
  resolve = (url) => resolveDocumentImageUrl(url),
) {
  return class PrivateDocumentImageTool extends ImageTool {
    set image(file) {
      this._data.file = file || { url: '' }
      const url = file?.url
      if (!url) return
      if (!isPrivateDocumentImage(url)) {
        this.ui.fillImage(url)
        return
      }
      // The <img> arrives after the block has rendered; mark the
      // container so Editor.js does not treat it as a content edit.
      const container = this.ui.nodes?.imageContainer
      if (container) container.dataset.mutationFree = 'true'
      resolve(url).then(
        (imageUrl) => {
          if (this._data.file?.url !== url) return
          this.ui.fillImage(imageUrl)
        },
        (error) => console.error('Failed to load document image:', error),
      )
    }
  }
}
