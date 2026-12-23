// The search Worker answers a query it can't read (a dangling OR, an
// unclosed bracket, larger:big) with 400 and code invalid_query; its message
// is written for the person searching. Returns that message, or null for any
// other failure.
export function searchQueryError(error) {
  if (error?.status !== 400 || error.body?.code !== 'invalid_query') return null
  return error.userMessage || null
}
