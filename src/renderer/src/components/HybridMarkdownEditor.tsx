import { useEffect, useRef } from 'react'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, indentOnInput, syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language'
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown'
import { livePreviewTheme, markdownLivePreview, tableLivePreview } from './markdownLivePreview'

interface Props {
  value: string
  onChange: (next: string) => void
  baseDir: string
  onRoll: (expression: string, total: number, detail: string, label: string) => void
}

/** Obsidian-style live markdown editor built on CodeMirror 6. The source is
 * always one continuous editable document; markdown formatting is concealed
 * or rendered only outside the current selection. */
export function HybridMarkdownEditor({ value, onChange, baseDir }: Props): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    if (!hostRef.current) return
    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          indentOnInput(),
          bracketMatching(),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          markdown({ base: markdownLanguage, addKeymap: false }),
          markdownLivePreview(baseDir),
          tableLivePreview(),
          livePreviewTheme,
          EditorView.lineWrapping,
          keymap.of([...markdownKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString())
          })
        ]
      })
    })
    viewRef.current = view
    return () => {
      view.destroy()
      viewRef.current = null
    }
    // The editor intentionally owns local editing state. Recreate it only for
    // a different document base directory; external value changes are applied
    // by the synchronization effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseDir])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== value) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } })
    }
  }, [value])

  return (
    <div className="hybrid-editor-shell codemirror-shell">
      <div ref={hostRef} className="hybrid-codemirror-host" />
      <p className="muted small hybrid-help">
        Obsidian-style live preview: markdown se formátuje průběžně, zdrojové značky se ukážou jen na místě kurzoru · Ctrl+Z/Ctrl+Y undo/redo
      </p>
    </div>
  )
}
