import { syntaxTree } from '@codemirror/language'
import { StateField, type EditorState, type Extension, type Range } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType
} from '@codemirror/view'
import { dfileUrl } from '../lib/dfile'

const hide = Decoration.replace({})
const strongMark = Decoration.mark({ class: 'cm-md-strong' })
const emphasisMark = Decoration.mark({ class: 'cm-md-emphasis' })
const strikeMark = Decoration.mark({ class: 'cm-md-strikethrough' })
const inlineCodeMark = Decoration.mark({ class: 'cm-md-inline-code' })
const linkMark = Decoration.mark({ class: 'cm-md-link' })
const quoteLine = Decoration.line({ class: 'cm-md-quote' })
const codeLine = Decoration.line({ class: 'cm-md-code-line' })
const headingLines = [1, 2, 3, 4, 5, 6].map((level) =>
  Decoration.line({ class: `cm-md-h${level}` })
)

class BulletWidget extends WidgetType {
  eq(): boolean {
    return true
  }

  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'cm-md-bullet'
    el.textContent = '•'
    return el
  }
}

class RuleWidget extends WidgetType {
  eq(): boolean {
    return true
  }

  toDOM(): HTMLElement {
    const el = document.createElement('div')
    el.className = 'cm-md-rule'
    return el
  }
}

function resolveImageSrc(src: string, baseDir: string): string {
  return /^[a-z]+:/i.test(src) ? src : dfileUrl(`${baseDir}/${src}`)
}

export function parseMarkdownImage(source: string): { alt: string; src: string } | null {
  const match = /^!\[([^\]]*)\]\((\S+)(?:\s+["'][^"']*["'])?\)\s*$/.exec(source.trim())
  return match ? { alt: match[1], src: match[2] } : null
}

class ImageWidget extends WidgetType {
  constructor(
    private readonly src: string,
    private readonly alt: string
  ) {
    super()
  }

  eq(other: ImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt
  }

  toDOM(): HTMLElement {
    const img = document.createElement('img')
    img.className = 'cm-md-image'
    img.src = this.src
    img.alt = this.alt
    img.loading = 'lazy'
    return img
  }

  ignoreEvent(): boolean {
    return false
  }
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => cell.trim())
}

export function parseTableSource(source: string): { head: string[]; rows: string[][] } | null {
  const lines = source.trim().split('\n').filter((line) => line.trim().startsWith('|'))
  if (lines.length < 2) return null
  return {
    head: splitTableRow(lines[0]),
    rows: lines.slice(2).map(splitTableRow)
  }
}

class TableWidget extends WidgetType {
  constructor(private readonly source: string) {
    super()
  }

  eq(other: TableWidget): boolean {
    return other.source === this.source
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-md-table-wrap'
    const parsed = parseTableSource(this.source)
    if (!parsed) {
      wrap.textContent = this.source
      return wrap
    }
    const table = document.createElement('table')
    const thead = document.createElement('thead')
    const headRow = document.createElement('tr')
    for (const cell of parsed.head) {
      const th = document.createElement('th')
      th.textContent = cell
      headRow.appendChild(th)
    }
    thead.appendChild(headRow)
    const tbody = document.createElement('tbody')
    for (const row of parsed.rows) {
      const tr = document.createElement('tr')
      for (const cell of row) {
        const td = document.createElement('td')
        td.textContent = cell
        tr.appendChild(td)
      }
      tbody.appendChild(tr)
    }
    table.append(thead, tbody)
    wrap.appendChild(table)
    return wrap
  }

  ignoreEvent(): boolean {
    return false
  }
}

const bulletWidget = Decoration.replace({ widget: new BulletWidget() })
const ruleWidget = Decoration.replace({ widget: new RuleWidget() })

function buildDecorations(view: EditorView, baseDir: string): DecorationSet {
  const { state } = view
  const doc = state.doc
  const decorations: Range<Decoration>[] = []
  const selection = state.selection
  // An unfocused editor should read as preview. CM initializes the selection
  // at document position 0 even before the user clicks, which otherwise keeps
  // the first heading permanently in raw-editing mode.
  const touches = (from: number, to: number): boolean =>
    view.hasFocus && selection.ranges.some((range) => range.from <= to && range.to >= from)
  const eatFollowingSpace = (to: number): number => (doc.sliceString(to, to + 1) === ' ' ? to + 1 : to)
  const conceal = (node: { from: number; to: number; node: { parent: { from: number; to: number } | null } }, to: number): void => {
    const parent = node.node.parent ?? node
    if (!touches(parent.from, parent.to)) decorations.push(hide.range(node.from, to))
  }

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        const heading = /^ATXHeading([1-6])$/.exec(node.name)
        if (heading) {
          decorations.push(headingLines[Number(heading[1]) - 1].range(doc.lineAt(node.from).from))
          return
        }

        if (node.name === 'Image') {
          const parsed = parseMarkdownImage(doc.sliceString(node.from, node.to))
          if (parsed && !touches(node.from, node.to)) {
            decorations.push(
              Decoration.replace({
                widget: new ImageWidget(resolveImageSrc(parsed.src, baseDir), parsed.alt)
              }).range(node.from, node.to)
            )
            return false
          }
          return
        }

        switch (node.name) {
          case 'HeaderMark':
          case 'QuoteMark':
            conceal(node, eatFollowingSpace(node.to))
            break
          case 'EmphasisMark':
          case 'CodeMark':
          case 'LinkMark':
          case 'URL':
            conceal(node, node.to)
            break
          case 'StrongEmphasis':
            decorations.push(strongMark.range(node.from, node.to))
            break
          case 'Emphasis':
            decorations.push(emphasisMark.range(node.from, node.to))
            break
          case 'Strikethrough':
            decorations.push(strikeMark.range(node.from, node.to))
            break
          case 'InlineCode':
            decorations.push(inlineCodeMark.range(node.from, node.to))
            break
          case 'Link':
            decorations.push(linkMark.range(node.from, node.to))
            break
          case 'ListMark': {
            const marker = doc.sliceString(node.from, node.to)
            if (/^[-*+]$/.test(marker) && !touches(node.from, node.to)) {
              decorations.push(bulletWidget.range(node.from, node.to))
            }
            break
          }
          case 'HorizontalRule':
            if (!touches(node.from, node.to)) decorations.push(ruleWidget.range(node.from, node.to))
            break
          case 'Blockquote': {
            const start = doc.lineAt(node.from).number
            const end = doc.lineAt(node.to).number
            for (let lineNo = start; lineNo <= end; lineNo++) {
              decorations.push(quoteLine.range(doc.line(lineNo).from))
            }
            break
          }
          case 'FencedCode':
          case 'CodeBlock': {
            const start = doc.lineAt(node.from).number
            const end = doc.lineAt(node.to).number
            for (let lineNo = start; lineNo <= end; lineNo++) {
              decorations.push(codeLine.range(doc.line(lineNo).from))
            }
            break
          }
        }
      }
    })
  }
  return Decoration.set(decorations, true)
}

interface TableRange {
  from: number
  to: number
  source: string
}

const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/

function findTables(state: EditorState): TableRange[] {
  const tables: TableRange[] = []
  let inFence = false
  for (let lineNo = 1; lineNo <= state.doc.lines; lineNo++) {
    const line = state.doc.line(lineNo)
    if (line.text.trim().startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (inFence || !line.text.includes('|') || lineNo >= state.doc.lines) continue
    const separator = state.doc.line(lineNo + 1)
    if (!TABLE_SEPARATOR.test(separator.text)) continue

    let endLine = lineNo + 1
    while (endLine + 1 <= state.doc.lines) {
      const next = state.doc.line(endLine + 1)
      if (!next.text.trim().includes('|') || !next.text.trim()) break
      endLine++
    }
    const end = state.doc.line(endLine)
    tables.push({
      from: line.from,
      to: end.to,
      source: state.doc.sliceString(line.from, end.to)
    })
    lineNo = endLine
  }
  return tables
}

function selectionTouches(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((range) => range.from <= to && range.to >= from)
}

function buildTableDecorations(state: EditorState): DecorationSet {
  const decorations: Range<Decoration>[] = []
  for (const table of findTables(state)) {
    if (!selectionTouches(state, table.from, table.to)) {
      decorations.push(
        Decoration.replace({
          widget: new TableWidget(table.source),
          block: true
        }).range(table.from, table.to)
      )
    }
  }
  return Decoration.set(decorations, true)
}

/** Rendered tables must be a state field: CodeMirror deliberately rejects
 * block/multiline replacing decorations supplied by view plugins. */
export function tableLivePreview(): Extension {
  const field = StateField.define<DecorationSet>({
    create: (state) => buildTableDecorations(state),
    update: (value, transaction) => {
      if (transaction.docChanged || transaction.selection) return buildTableDecorations(transaction.state)
      return value
    },
    provide: (field) => EditorView.decorations.from(field)
  })
  return field
}

export function markdownLivePreview(baseDir: string): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view, baseDir)
      }

      update(update: ViewUpdate): void {
        // Markdown parsing of large documents is incremental/asynchronous. The
        // parse-completion update does not necessarily set docChanged,
        // selectionSet or viewportChanged, so rebuild whenever CM notifies us;
        // the walk itself is limited to visible ranges.
        this.decorations = buildDecorations(update.view, baseDir)
      }
    },
    { decorations: (value) => value.decorations }
  )
}

export const livePreviewTheme = EditorView.theme({
  '&': {
    backgroundColor: 'transparent',
    color: 'var(--text)',
    fontSize: '15px'
  },
  '.cm-content': {
    fontFamily: 'inherit',
    caretColor: 'var(--accent)',
    padding: '0 0 60px 0'
  },
  '.cm-line': {
    padding: '0 2px'
  },
  '.cm-cursor': {
    borderLeftColor: 'var(--accent)'
  },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
    background: 'rgba(201,162,39,.22) !important'
  },
  '.cm-md-h1': { fontSize: '1.8em', fontWeight: '750', lineHeight: '1.3', color: 'var(--accent)' },
  '.cm-md-h2': { fontSize: '1.45em', fontWeight: '720', lineHeight: '1.35', color: 'var(--accent)' },
  '.cm-md-h3': { fontSize: '1.22em', fontWeight: '700', lineHeight: '1.35', color: 'var(--accent)' },
  '.cm-md-h4': { fontSize: '1.08em', fontWeight: '700', color: 'var(--accent)' },
  '.cm-md-h5': { fontWeight: '700', color: 'var(--accent)' },
  '.cm-md-h6': { fontWeight: '700', color: 'var(--text-dim)' },
  '.cm-md-strong': { fontWeight: '750' },
  '.cm-md-emphasis': { fontStyle: 'italic' },
  '.cm-md-strikethrough': { textDecoration: 'line-through' },
  '.cm-md-inline-code': {
    fontFamily: 'var(--mono)',
    fontSize: '.88em',
    background: 'rgba(255,255,255,.065)',
    border: '1px solid rgba(255,255,255,.09)',
    borderRadius: '4px',
    padding: '0 4px'
  },
  '.cm-md-link': {
    color: 'var(--accent2)',
    textDecoration: 'underline',
    textUnderlineOffset: '2px'
  },
  '.cm-md-quote': {
    background: 'rgba(92,64,24,.32)',
    borderLeft: '3px solid var(--accent)',
    paddingLeft: '14px',
    color: '#eadfc5',
    fontStyle: 'italic'
  },
  '.cm-md-code-line': {
    fontFamily: 'var(--mono)',
    fontSize: '.9em',
    background: 'rgba(0,0,0,.22)'
  },
  '.cm-md-bullet': {
    color: 'var(--accent)',
    display: 'inline-block',
    width: '1.1em',
    marginLeft: '-.15em'
  },
  '.cm-md-rule': {
    borderTop: '1px solid var(--border)',
    margin: '.8em 0',
    height: '0'
  },
  '.cm-md-image': {
    display: 'block',
    maxWidth: '100%',
    maxHeight: '620px',
    borderRadius: '8px',
    margin: '.45em 0'
  },
  '.cm-md-table-wrap': {
    overflowX: 'auto',
    margin: '.55em 0'
  },
  '.cm-md-table-wrap table': {
    borderCollapse: 'collapse',
    width: '100%',
    fontSize: '.94em'
  },
  '.cm-md-table-wrap th, .cm-md-table-wrap td': {
    border: '1px solid var(--border)',
    padding: '6px 10px',
    textAlign: 'left',
    verticalAlign: 'top'
  },
  '.cm-md-table-wrap th': {
    background: 'rgba(201,162,39,.13)',
    color: 'var(--accent)'
  }
})
