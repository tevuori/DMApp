import React, { useMemo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import { childrenToText, slugify } from '../lib/markdown'
import { extractDiceFromMessage, rollDice } from '../lib/dice'
import { dfileUrl } from '../lib/dfile'

interface Props {
  content: string
  /** absolute dir of the rendered file — for resolving relative image paths */
  baseDir: string
  onRoll: (expression: string, total: number, detail: string, label: string) => void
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

/** Shared react-markdown component map — used by the doc view and by
 * inline section previews (monster statblocks) so ChatMacro buttons work
 * everywhere identically. */
export function mdComponents(baseDir: string, onRoll: Props['onRoll']): Components {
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
    )) as unknown as Components['code']
  } as Components
}

export function MarkdownView({ content, baseDir, onRoll }: Props): React.JSX.Element {
  const components = useMemo<Components>(() => mdComponents(baseDir, onRoll), [baseDir, onRoll])

  return (
    <div className="markdown-body">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  )
}
