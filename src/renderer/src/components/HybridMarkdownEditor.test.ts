import { describe, expect, it } from 'vitest'
import { parseMarkdownImage, parseTableSource } from './markdownLivePreview'

describe('markdown live preview helpers', () => {
  it('parses markdown image source and alt text', () => {
    expect(parseMarkdownImage('![Mapa dungeonu](maps/jeskyne.png)')).toEqual({
      alt: 'Mapa dungeonu',
      src: 'maps/jeskyne.png'
    })
    expect(parseMarkdownImage('not an image')).toBeNull()
  })

  it('parses GFM table rows for the replacement widget', () => {
    expect(parseTableSource('| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |')).toEqual({
      head: ['A', 'B'],
      rows: [
        ['1', '2'],
        ['3', '4']
      ]
    })
  })
})
