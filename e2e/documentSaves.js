// The editor's blocks in a document save: the app sends them in the first tab,
// and the Worker works the document's `blocks` out from it.
export function savedBlocks(request) {
  return JSON.parse(request.postData() || '{}').tabs?.[0].blocks
}
