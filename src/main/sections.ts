/**
 * Remove a `## Heading` section from markdown text, including the `---`
 * divider we prepend on insert. Cuts until the next `---` divider or a
 * `#`/`##` heading — `###` subsections inside the block are removed with it.
 * Returns null when the heading isn't found.
 */
export function removeSectionFromText(text: string, heading: string): string | null {
  const lines = text.split('\n')
  const hIdx = lines.findIndex((l) => l.trim() === heading.trim())
  if (hIdx === -1) return null
  let start = hIdx
  while (start > 0 && lines[start - 1].trim() === '') start--
  if (start > 0 && lines[start - 1].trim() === '---') {
    start--
    while (start > 0 && lines[start - 1].trim() === '') start--
  }
  let end = hIdx + 1
  while (end < lines.length) {
    const l = lines[end].trim()
    if (l === '---' || /^#{1,2}\s/.test(l)) break
    end++
  }
  const out = [...lines.slice(0, start), ...lines.slice(end)]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
  // preserve the file's trailing newline (the removed block consumed it)
  return text.endsWith('\n') && !out.endsWith('\n') ? out + '\n' : out
}

/**
 * Insert `content` right after a `#`-`###` heading line (matched by exact
 * heading text, with or without leading #'s). Falls back to appending at
 * the end when the heading isn't found.
 */
export function insertAfterHeading(text: string, heading: string, content: string): string {
  const target = heading.trim().replace(/^#+\s*/, '')
  const lines = text.split('\n')
  const idx = lines.findIndex(
    (l) => /^#{1,3}\s/.test(l.trim()) && l.trim().replace(/^#+\s*/, '') === target
  )
  const block = `\n${content.trim()}\n`
  if (idx === -1) {
    return text.endsWith('\n') ? text + '\n' + block : text + '\n\n' + block
  }
  // skip blank lines right after the heading — insert before existing content
  let at = idx + 1
  while (at < lines.length && lines[at].trim() === '') at++
  const head = lines.slice(0, idx + 1).join('\n')
  const rest = lines.slice(at).join('\n')
  return `${head}\n${block}\n${rest}`
}
