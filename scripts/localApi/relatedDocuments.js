// The fixture has no vector index. Exercise the same connections using
// saved titles, paragraphs, tags and the Cookie links in the fixture.
function terms(doc) {
  const text = [doc.title, ...doc.blocks.map((block) => block.data?.text ?? '')]
    .join(' ')
    .replace(/<[^>]*>/g, ' ')
    .toLowerCase()
  const words = text.match(/[\p{L}][\p{L}\p{M}\p{N}]{2,}/gu) ?? []
  return new Set(words.filter((word) => !/^(and|for|from|notes|our|the|this|with)$/.test(word)))
}

export function relatedDocuments(source, documents, linksOf) {
  const links = linksOf(source)
  const words = terms(source)
  const linksTo = (rows, id) => rows.some((row) => row.type === 'document' && row.id === id)
  const suggestions = []
  for (const doc of documents) {
    if (source.id === doc.id || linksTo(links, doc.id)) continue
    const other = linksOf(doc)
    if (linksTo(other, source.id)) continue
    const sharedTarget =
      links.find((link) => other.some((item) => item.type === link.type && item.id === link.id))
        ?.type ?? null
    const sharedTags = source.tags.filter((tag) => doc.tags.includes(tag)).slice(0, 2)
    const common = [...terms(doc)].filter((word) => words.has(word))
    const sharedTerms = common.length >= 2 ? common.slice(0, 3) : []
    if (!sharedTarget && !sharedTags.length && !sharedTerms.length) continue
    suggestions.push({
      documentId: doc.id,
      title: doc.title,
      emoji: doc.emoji,
      sharedTags,
      sharedTerms,
      sharedTarget,
    })
  }
  return suggestions.slice(0, 5)
}
