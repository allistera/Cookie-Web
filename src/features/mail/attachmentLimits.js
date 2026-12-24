// Mirrors MAX_OUTBOUND_ATTACHMENT_BYTES / MAX_ATTACHMENTS on cookie-web-send.
// Cloudflare caps the encoded message at 25 MiB, which leaves 17 MiB for files.
export const MAX_ATTACHMENT_BYTES = 17 * 1024 * 1024
export const MAX_ATTACHMENTS = 20
