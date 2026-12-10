import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { getSettings } from './settings'
import type { AssetKind, AssetPrompt, AssetScan } from '../shared/types'

const ASSET_DIRS: AssetKind[] = ['maps', 'illustrations', 'portraits', 'scenes', 'tokens']

function kindOf(file: string): AssetKind {
  if (file.startsWith('assets/scenes/')) return 'scenes'
  if (file.startsWith('assets/tokens/')) return 'tokens'
  const dir = file.split('/')[0]
  return (ASSET_DIRS as string[]).includes(dir) ? (dir as AssetKind) : 'other'
}

/** `c2-32-bela.png` → "Bela" */
function titleFromFile(file: string): string {
  const base = file.split('/').pop() ?? file
  const name = base.replace(/^[a-z]\d+-\d+-/i, '').replace(/\.[a-z]+$/i, '').replace(/-/g, ' ')
  return name.charAt(0).toUpperCase() + name.slice(1)
}

/**
 * Parse `gemini-prompty.txt` → numbered asset prompts.
 * Two formats coexist:
 *   verbose: `01 — TITLE` + `Soubor: dir/file.png | spec` + prompt lines
 *   compact: `32 | dir/file.png` + prompt lines (portraits/sheep sections)
 * `===` divider blocks carry per-section spec (`1:1, CÍL 1536 × 1536`)
 * and a shared brief prepended to prompts of that section.
 */
export function parsePromptFile(text: string): Omit<AssetPrompt, 'exists' | 'size'>[] {
  const out: Omit<AssetPrompt, 'exists' | 'size'>[] = []
  const headRe = /^(\d{1,3})\s*—\s*(.+)$/
  const fileRe = /^Soubor:\s*(\S+?)\s*(?:\|\s*(.+))?$/
  const compactRe = /^(\d{1,3})\s*\|\s*(\S+\.(?:png|jpe?g|webp))\s*$/i
  const lines = text.split('\n')
  let cur: Omit<AssetPrompt, 'exists' | 'size'> | null = null
  let promptLines: string[] = []
  let divOpen = false
  let divBuf: string[] = []
  let sectionSpec = ''
  let sectionBrief = ''

  const flush = (): void => {
    if (cur) {
      cur.prompt = promptLines.join('\n').trim()
      promptLines = []
      out.push(cur)
      cur = null
    }
  }

  for (const line of lines) {
    if (/^={3,}/.test(line.trim())) {
      flush()
      if (!divOpen) {
        divOpen = true
        divBuf = []
      } else {
        divOpen = false
        const txt = divBuf.join('\n').trim()
        sectionSpec = ''
        sectionBrief = ''
        const sm = txt.match(/\d+:\d+[^\n]*/)
        if (sm) sectionSpec = sm[0].replace(/^—?\s*/, '').trim()
        // shared brief: the divider block, minus its "C. TITLE" line;
        // skip huge blocks (the visual bible)
        if (txt && txt.length <= 800 && !/brief/i.test(txt.split('\n')[0] ?? '')) {
          sectionBrief = txt
            .split('\n')
            .filter((l) => !/^[A-ZÁ-Ž]\.\s/.test(l.trim()))
            .join('\n')
            .trim()
        }
      }
      continue
    }
    if (divOpen) {
      divBuf.push(line)
      continue
    }

    const h = line.match(headRe)
    const c = line.match(compactRe)
    if (h || c) {
      flush()
      const file = c ? c[2].trim() : ''
      cur = {
        id: Number((h ?? c)![1]),
        title: h ? h[2].trim() : titleFromFile(file),
        file,
        spec: sectionSpec,
        kind: kindOf(file),
        prompt: '',
        brief: sectionBrief || undefined
      }
      continue
    }
    if (!cur) continue
    const f = line.match(fileRe)
    if (f) {
      cur.file = f[1].trim()
      cur.spec = (f[2] ?? sectionSpec).trim()
      cur.kind = kindOf(cur.file)
      continue
    }
    promptLines.push(line)
  }
  flush()
  return out
}

/** Full scan: prompts + existence + inventar-obrazku.json + uncovered files. */
export function scanAssets(campaign: string): AssetScan {
  const root = join(getSettings().workspaceRoot, campaign)
  const scan: AssetScan = {
    campaign,
    hasPromptFile: false,
    prompts: [],
    extraFiles: [],
    uploadedToVps: null,
    omittedPromptIds: []
  }
  if (!existsSync(root)) return scan

  const promptFile = join(root, 'gemini-prompty.txt')
  if (existsSync(promptFile)) {
    scan.hasPromptFile = true
    scan.prompts = parsePromptFile(readFileSync(promptFile, 'utf-8')).map((p) => {
      const abs = join(root, p.file)
      const exists = p.file.length > 0 && existsSync(abs)
      return { ...p, exists, size: exists ? statSync(abs).size : undefined }
    })
  }

  const invFile = join(root, 'inventar-obrazku.json')
  if (existsSync(invFile)) {
    try {
      const inv = JSON.parse(readFileSync(invFile, 'utf-8'))
      scan.uploadedToVps = typeof inv.uploaded_to_vps === 'boolean' ? inv.uploaded_to_vps : null
      if (Array.isArray(inv.intentionally_omitted_prompt_ids)) {
        scan.omittedPromptIds = inv.intentionally_omitted_prompt_ids
      }
    } catch {
      // malformed inventory — ignore
    }
  }

  const covered = new Set(scan.prompts.map((p) => p.file))
  const walk = (baseRel: string, absDir: string): void => {
    if (!existsSync(absDir)) return
    for (const name of readdirSync(absDir)) {
      if (name.endsWith('.meta.json')) continue
      const full = join(absDir, name)
      const rel = baseRel ? `${baseRel}/${name}` : name
      if (statSync(full).isDirectory()) {
        walk(rel, full)
      } else if (/\.(png|jpe?g|webp)$/i.test(name) && !covered.has(rel)) {
        scan.extraFiles.push(rel)
      }
    }
  }
  for (const dir of ['maps', 'illustrations', 'portraits']) walk(dir, join(root, dir))
  walk('assets', join(root, 'assets'))
  scan.extraFiles.sort()
  return scan
}
