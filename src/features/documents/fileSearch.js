// Attachments open in the original message. The PDF preview can jump to
// the matching page without fetching a second copy of the object.
export function fileRoute(file) {
  if (file.messageId) return `/inbox?open=${encodeURIComponent(file.messageId)}&linked=1`
  const page = file.page ? `?page=${file.page}` : ''
  return `/documents/file/${encodeURIComponent(file.id)}${page}`
}

export function fileOrigin(file) {
  const origin = file.messageId ? 'Email attachment' : 'Uploaded file'
  return file.page ? `${origin} · Page ${file.page}` : origin
}
