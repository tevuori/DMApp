import React, { useMemo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import { childrenToText, slugify } from '../lib/markdown'
import { extractDiceFromMessage, rollDice } from '../lib/dice'
import { dfileUrl } from '../lib/dfile'
import { buildMentionRegex, foldText, mentionNames } from '../lib/entities'
import { rehypeEntityHighlight, type EntityRef } from '../lib/highlightEntities'
import type { EntityWithAliases } from '../../../shared/types'

interface Props {
  content: string
  /** absolute dir of the rendered file — for resolving relative image paths */
  baseDir: string
  onRoll: (expression: string, total: number, detail: string, label: string) => void
  /** known campaign entities — mentions get dotted-underline highlight */
  entities?: EntityWithAliases[]
  /** click on a highlighted entity mention */
  onEntityClick?: (entityId: number) => void
}

function headingId(children: React.ReactNode): string {
  return slugify(childrenToText(children))
}

function MacroButton(props: {
  node?: { properties?: Record<string, unknown> }
  children?: React.ReactNode
  onRoll: Props['onRoll']
}): React.JSX.Element {
  const message = String(props.node?.properties?.message ?? '')
  const label = childrenToText(props.children) || 'Hod'
  const expr = extractDiceFromMessage(message)
  return (
    <button
      className="macro-btn"
      disabled={!expr}
      title={expr ? `${label}: ${expr}` : `${label} — bez kostkového výrazu`}
      onClick={() => {
        if (!expr) return
        const r = rollDice(expr)
        if (r) props.onRoll(r.expression, r.total, r.detail, label)
      }}
    >
      🎲 {label}
    </button>
  )
}

function EntityMark(props: {
  node?: { properties?: Record<string, unknown> }
  children?: React.ReactNode
  onEntityClick?: (entityId: number) => void
}): React.JSX.Element {
  const p = props.node?.properties ?? {}
  const name = String(p.entityName ?? '')
  const type = String(p.entityType ?? '')
  const id = Number(p.entityId ?? 0)
  const TYPE_CS: Record<string, string> = {
    npc: 'NPC',
    place: 'místo',
    faction: 'frakce',
    artifact: 'artefakt'
  }
  return (
    <span
      className={`entity-mark et-${type}`}
      title={`${name}${type ? ` — ${TYPE_CS[type] ?? type}` : ''}`}
      onClick={(e) => {
        e.stopPropagation()
        if (id) props.onEntityClick?.(id)
      }}
    >
      {props.children}
    </span>
  )
}

/** Shared react-markdown component map — used by the doc view and by
 * inline section previews (monster statblocks) so ChatMacro buttons work
 * everywhere identically. */
export function mdComponents(
  baseDir: string,
  onRoll: Props['onRoll'],
  onEntityClick?: (entityId: number) => void
): Components {
  return {
    h1: ({ children }) => <h1 id={headingId(children)}>{children}</h1>,
    h2: ({ children }) => <h2 id={headingId(children)}>{children}</h2>,
    h3: ({ children }) => <h3 id={headingId(children)}>{children}</h3>,
    h4: ({ children }) => <h4 id={headingId(children)}>{children}</h4>,
    blockquote: ({ children }) => (
      <blockquote className="read-aloud">
        <span className="ra-tag">READ ALOUD</span>
        {children}
      </blockquote>
    ),
    img: ({ src, alt }) => {
      const s = String(src ?? '')
      const resolved = /^[a-z]+:/i.test(s) ? s : dfileUrl(`${baseDir}/${s}`)
      return <img src={resolved} alt={alt ?? ''} loading="lazy" />
    },
    a: ({ href, children }) => (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    ),
    table: ({ children }) => (
      <div className="table-wrap">
        <table>{children}</table>
      </div>
    ),
    // dungeon-revealer ChatMacro → clickable dice button
    chatmacro: ((props: { node?: { properties?: Record<string, unknown> }; children?: React.ReactNode }) => (
      <MacroButton {...props} onRoll={onRoll} />
    )) as unknown as Components['code'],
    // entity mention highlight — inserted by rehypeEntityHighlight
    entitymark: ((props: {
      node?: { properties?: Record<string, unknown> }
      children?: React.ReactNode
    }) => <EntityMark {...props} onEntityClick={onEntityClick} />) as unknown as Components['code']
  } as Components
}

export function MarkdownView({ content, baseDir, onRoll, entities, onEntityClick }: Props): React.JSX.Element {
  const components = useMemo<Components>(
    () => mdComponents(baseDir, onRoll, onEntityClick),
    [baseDir, onRoll, onEntityClick]
  )

  // build mention matcher: canonical names win over aliases on fold collision
  const highlight = useMemo(() => {
    if (!entities?.length) return null
    const names = mentionNames(entities)
    const re = buildMentionRegex(names.map((n) => n.text))
    if (!re) return null
    const byFold = new Map<string, EntityRef>()
    for (const e of entities) {
      byFold.set(foldText(e.name), { id: e.id, name: e.name, type: e.type })
    }
    for (const e of entities) {
      for (const a of e.aliases) {
        const f = foldText(a)
        if (!byFold.has(f)) byFold.set(f, { id: e.id, name: e.name, type: e.type })
      }
    }
    const resolve = (text: string): EntityRef | undefined => byFold.get(foldText(text))
    return rehypeEntityHighlight(re, resolve)
  }, [entities])

  const rehypePlugins = useMemo(
    () => (highlight ? [rehypeRaw, highlight] : [rehypeRaw]),
    [highlight]
  )

  return (
    <div className="markdown-body">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={rehypePlugins} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  )
}
