import { splitByMentions } from './entities'

/** minimal hast shape — enough for the entity highlight transform */
export interface HastNode {
  type: string
  tagName?: string
  value?: string
  children?: HastNode[]
  properties?: Record<string, unknown>
}

/** never highlight inside these — code, links, macro buttons, existing marks */
const SKIP_TAGS = new Set([
  'pre',
  'code',
  'a',
  'button',
  'chatmacro',
  'entitymark',
  'script',
  'style'
])

export interface EntityRef {
  id: number
  name: string
  type: string
}

/**
 * rehype plugin: wrap entity mentions in `<entitymark>` elements.
 * Runs after rehype-raw so raw HTML (ChatMacro) is already parsed and can be
 * skipped properly. `resolve` maps the matched surface text → entity.
 */
export function rehypeEntityHighlight(re: RegExp, resolve: (text: string) => EntityRef | undefined) {
  const splitText = (value: string): HastNode[] => {
    const parts = splitByMentions(value, re)
    if (parts.length === 1 && !parts[0].mention) return [{ type: 'text', value }]
    return parts.map((p) => {
      if (!p.mention) return { type: 'text', value: p.text }
      const ref = resolve(p.text)
      if (!ref) return { type: 'text', value: p.text }
      return {
        type: 'element',
        tagName: 'entitymark',
        properties: {
          entityId: ref.id,
          entityName: ref.name,
          entityType: ref.type
        },
        children: [{ type: 'text', value: p.text }]
      }
    })
  }

  const walk = (node: HastNode, skip: boolean): void => {
    if (!node.children) return
    const skipHere =
      skip || (node.type === 'element' && !!node.tagName && SKIP_TAGS.has(node.tagName))
    const next: HastNode[] = []
    for (const child of node.children) {
      if (!skipHere && child.type === 'text' && child.value) {
        next.push(...splitText(child.value))
      } else {
        walk(child, skipHere)
        next.push(child)
      }
    }
    node.children = next
  }

  return () => (tree: HastNode) => {
    walk(tree, false)
  }
}
