import { redactDiscordWebhookUrls } from '../../../shared/discordWebhook'

/**
 * Player-safe recap export helpers. The source recap is usually generated from
 * the live log, so this is deliberately conservative: DM-only sections,
 * read-aloud blocks, HTML comments and mechanics macros are stripped.
 */

const DM_ONLY_HEADING =
  /spoiler|secret|tajn|skryt|pro\s+dm|dm\s+only|pouze\s+pro\s+dm|pozn(?:a|á)mky\s+pro\s+dm/i

function foldHeading(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

function isDmOnlyHeading(text: string): boolean {
  const plain = text.replace(/[*_`]/g, '').trim()
  return DM_ONLY_HEADING.test(plain) || DM_ONLY_HEADING.test(foldHeading(plain))
}

function stripHtmlComments(md: string): string {
  return md.replace(/<!--[\s\S]*?-->/g, '')
}

/** Collapse more than two consecutive blank lines and trim outer whitespace. */
function tidyMarkdown(md: string): string {
  return md
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Remove material players should not see. Read-aloud blockquotes are removed
 * as blocks even though they are safe at the table: in a recap they are scene
 * text rather than facts, and keeping them usually duplicates the narrative.
 */
export function stripSpoilers(markdown: string): string {
  const lines = stripHtmlComments(markdown).split('\n')
  const out: string[] = []
  let skippingDepth = 0
  let inFence = false

  for (const line of lines) {
    if (/^```/.test(line.trim())) inFence = !inFence
    const heading = !inFence ? line.match(/^(#{1,6})\s+(.+?)\s*$/) : null

    if (skippingDepth) {
      if (heading && heading[1].length <= skippingDepth) {
        skippingDepth = 0
        // fall through: this heading starts a new, potentially visible section
      } else {
        continue
      }
    }

    if (heading && isDmOnlyHeading(heading[2])) {
      skippingDepth = heading[1].length
      continue
    }

    const trimmed = line.trim()
    if (!inFence && trimmed.startsWith('>')) continue
    if (!inFence && /<ChatMacro\b/i.test(line)) continue
    if (!inFence && /^<(?:\/)?(?:details|summary)\b/i.test(trimmed)) continue
    out.push(line)
  }
  return tidyMarkdown(out.join('\n'))
}


/**
 * Hide only explicit DM-only/spoiler sections and HTML comments. Unlike
 * stripSpoilers this keeps read-aloud text intact — used by the live document
 * "skrýt spoilery" toggle rather than by player export.
 */
export function stripDmOnlySections(markdown: string): string {
  const lines = stripHtmlComments(markdown).split('\n')
  const out: string[] = []
  let skippingDepth = 0
  let inFence = false
  for (const line of lines) {
    if (/^```/.test(line.trim())) inFence = !inFence
    const heading = !inFence ? line.match(/^(#{1,6})\s+(.+?)\s*$/) : null
    if (skippingDepth) {
      if (heading && heading[1].length <= skippingDepth) skippingDepth = 0
      else continue
    }
    if (heading && isDmOnlyHeading(heading[2])) {
      skippingDepth = heading[1].length
      continue
    }
    out.push(line)
  }
  return tidyMarkdown(out.join('\n'))
}

/**
 * The debrief draft contains DM working sections (`Canon návrhy`, `Hooky`) in
 * addition to the narrative recap. For player export, prefer only the H2 Recap
 * body when that stable structure is present; otherwise treat the whole input
 * as an already-recap-only markdown document.
 */
function recapBodyOnly(markdown: string): string {
  const lines = markdown.split('\n')
  const body: string[] = []
  let inRecap = false
  let found = false
  for (const line of lines) {
    const h = line.trim().match(/^##\s+(.+?)\s*$/)
    if (h) {
      const normalized = foldHeading(h[1])
      if (normalized.startsWith('recap')) {
        found = true
        inRecap = true
        continue
      }
      if (inRecap) break
    }
    if (inRecap) body.push(line)
  }
  return found ? body.join('\n').trim() : markdown
}

/** Markdown document suitable for handing to players. */
export function playerRecapMarkdown(title: string, recapMarkdown: string): string {
  const body = stripSpoilers(recapBodyOnly(recapMarkdown))
  const safeTitle = title.trim() || 'Session recap'
  return tidyMarkdown(redactDiscordWebhookUrls(`# Recap pro hráče — ${safeTitle}\n\n${body || '_Bez poznámek._'}`))
}

/**
 * Discord-flavoured single-message export. Discord markdown supports headings
 * poorly/inconsistently, so headings become bold lines. The result is capped to
 * fit the common 2000-character message limit.
 */
export function formatRecapForDiscord(title: string, recapMarkdown: string, limit = 1900): string {
  const md = stripSpoilers(recapBodyOnly(recapMarkdown))
  const lines: string[] = [`**Recap pro hráče — ${title.trim() || 'session'}**`, '']
  for (const line of md.split('\n')) {
    const h = line.match(/^(#{1,6})\s+(.+?)\s*$/)
    if (h) {
      lines.push('', `**${h[2].replace(/[*_]/g, '').trim()}**`)
      continue
    }
    lines.push(line.replace(/^[-*]\s+/, '• '))
  }
  const full = tidyMarkdown(redactDiscordWebhookUrls(lines.join('\n')))
  if (full.length <= limit) return full
  const suffix = '\n… _(zkráceno pro Discord)_'
  return `${full.slice(0, Math.max(0, limit - suffix.length)).replace(/[\s([{-]+$/, '')}${suffix}`
}
