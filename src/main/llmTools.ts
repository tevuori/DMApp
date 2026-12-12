import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { resolveInWorkspace } from './campaigns'
import { searchLoreFts } from './loreIndex'
import { formatRulesSearchForLlm, searchRulesReference } from './rulesIndex'
import { insertAfterHeading } from './sections'
import { fetchMonster, monsterToMarkdown, searchMonsterIndex, slugFromInput } from './aidedd'
import { generateGeminiAsset, resolveCampaignAsset, type GeneratableAssetKind } from './geminiAssets'
import { monsterStatblockSvg } from './monsterCard'
import { getSettings } from './settings'
import { exportMapToDungeonRevealer, updateDungeonRevealerTokens } from './dungeonRevealer'
import {
  addCanon,
  addHook,
  addLoot,
  addPcCondition,
  damagePc,
  findPcByName,
  getMonster,
  healPc,
  recordRoll,
  removePcCondition,
  saveMonster,
  updatePc,
  listNpcs,
  updateNpc,
  listEntities,
  updateEntity
} from './db'
import { guardedDocumentWrite, type AiApprovalFn, type GuardedWriteResult } from './aiSafety'
import type { AiWritePreview } from '../shared/types'

export interface AgentCtx {
  campaignId?: string | null
  fileRel?: string | null
  /** renderer approval callback injected by the main process (not IPC-serializable) */
  approveWrite?: AiApprovalFn
  /** dry-run previews collected for direct display in chat */
  writePreviews?: AiWritePreview[]
}

/** OpenAI tool schemas offered to the model */
export const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'append_to_document',
      description:
        'Připne markdown blok na konec aktuálně otevřeného dokumentu DM (read-aloud, sekce, poznámky).',
      parameters: {
        type: 'object',
        properties: { markdown: { type: 'string', description: 'Markdown obsah k připnutí' } },
        required: ['markdown']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'insert_under_heading',
      description:
        'Vloží markdown obsah přímo pod konkrétní heading (##/###) v otevřeném dokumentu. Když heading neexistuje, připne na konec.',
      parameters: {
        type: 'object',
        properties: {
          heading: { type: 'string', description: 'Text headingu, např. "6. Dungeon — místnosti"' },
          markdown: { type: 'string' }
        },
        required: ['heading', 'markdown']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'add_monster',
      description:
        'Stáhne statblock monstra z AIDEDD (anglický slug, např. "ghoul", "water-weird"), vygeneruje markdown sekcí s ChatMacro tlačítky a vloží ji na konec otevřeného dokumentu.',
      parameters: {
        type: 'object',
        properties: {
          slug: { type: 'string', description: 'Anglický AIDEDD slug monstra' },
          heading: { type: 'string', description: 'Volitelný vlastní český název pro ### heading' }
        },
        required: ['slug']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'add_canon_fact',
      description: 'Zapíše fakt do kanon databáze kampaně (potvrzený stav / návrh).',
      parameters: {
        type: 'object',
        properties: {
          fact: { type: 'string' },
          session: { type: 'string', description: 'např. "c3"' },
          confirmed: { type: 'boolean', description: 'default true' }
        },
        required: ['fact']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'add_hook',
      description: 'Přidá otevřený hook / "dohrát příště" položku pro session panel.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'co dohrát / nezapomenout' },
          pc: { type: 'string', description: 'postava (nepovinné)' }
        },
        required: ['text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'add_loot',
      description: 'Zapíše loot položku (kdo nese co) do loot trackeru kampaně.',
      parameters: {
        type: 'object',
        properties: {
          item: { type: 'string', description: 'název předmětu' },
          holder: { type: 'string', description: 'kdo nese — PC jméno nebo "party"' },
          note: { type: 'string', description: 'pozn. (cena, zdroj) — nepovinné' }
        },
        required: ['item']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_lore',
      description:
        'Full-text vyhledávání přes FTS index všech markdown dokumentů kampaně (diakritika-insensitive) — lore, NPC zmínky, dřívější fakta. Vrací relevantní řádky s kontextem (file:line + heading), ne celé dokumenty. Pro pravidla/reference použij search_rules.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_rules',
      description:
        'Vyhledá krátké citovatelné pasáže v dedikovaném pravidlovém/reference indexu: homebrew a poznámky aktuální kampaně, root/cross-campaign rules dokumenty (dm-pravidla/pravidla/rules/PHB/DMG) a PDF včetně character sheetů. Markdown je chunkovaný podle sekcí, PDF má stránkové citace. Používej pro mechaniky D&D 5e/2024, domácí pravidla, staty/checky/kouzla a obsah PDF; pro světské lore použij search_lore.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'stručný dotaz nebo klíčová pravidlová hesla' },
          limit: { type: 'number', description: 'maximálně 12 chunků, default 8' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'roll_dice',
      description: 'Hodí kostkami (např. "2d6+3", "1d20") a zapíše hod do logu.',
      parameters: {
        type: 'object',
        properties: {
          expression: { type: 'string', description: 'NdM nebo NdM+K' },
          label: { type: 'string', description: 'popisek hodu (nepovinné)' }
        },
        required: ['expression']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'damage_pc',
      description:
        'Udeří hráčskou postavu — sníží jí aktuální HP o zadané poškození (clamp na 0) a zapíše do live session logu.',
      parameters: {
        type: 'object',
        properties: {
          pc: { type: 'string', description: 'jméno postavy (stačí část)' },
          amount: { type: 'number', description: 'poškození v HP' }
        },
        required: ['pc', 'amount']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'heal_pc',
      description:
        'Vyléčí hráčskou postavu — zvýší jí aktuální HP (max. do max HP) a zapíše do live session logu.',
      parameters: {
        type: 'object',
        properties: {
          pc: { type: 'string', description: 'jméno postavy (stačí část)' },
          amount: { type: 'number', description: 'léčení v HP' }
        },
        required: ['pc', 'amount']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_monster_database',
      description:
        'Prohledá veřejnou databázi monster AIDEDD podle názvu, typu, velikosti, alignmentu nebo požadavku jako "undead cr 3". Vrací kandidáty se slugem, CR, AC, HP a zdrojem. Pro vložení konkrétního výsledku pak použij add_monster.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'hledaný popis monstra / část názvu / typ / CR' },
          limit: { type: 'number', description: 'maximálně 20, default 8' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'generate_visual_asset',
      description:
        'Vygeneruje obrázek přes nastavenou Gemini pipeline, uloží ho do správné kategorie kampaně a zařadí do inventáře assetů. kind: map (battlemapa), scene (scénový obrázek/handout), illustration, portrait nebo token.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'lidský název assetu' },
          prompt: { type: 'string', description: 'detailní anglický image prompt' },
          kind: { type: 'string', description: 'map | scene | illustration | portrait | token' },
          exportToDr: { type: 'boolean', description: 'true = rovnou nahrát do Dungeon Revealeru' }
        },
        required: ['title', 'prompt', 'kind']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'export_asset_to_dungeon_revealer',
      description:
        'Nahraje existovatelný campaign asset (typicky vygenerovanou mapu) do Dungeon Revealeru na VPS. Při shodném titulu mapu aktualizuje. tokensJson může obsahovat JSON pole tokenů: [{"x":100,"y":100,"label":"G1","color":"#3f7a35","radius":32,"visible":false,"movable":false,"imageTitle":"Goblin"}].',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'campaign-relativní cesta nebo cesta včetně campaignId' },
          title: { type: 'string', description: 'název mapy v Dungeon Revealeru' },
          grid: { type: 'boolean', description: 'battlemap grid, default true' },
          tokensJson: { type: 'string', description: 'JSON pole tokenů; prázdné = beze změny tokenů' },
          tokenImageFile: { type: 'string', description: 'volitelně token obrázek k nahrání' },
          tokenImageTitle: { type: 'string', description: 'titulek token obrázku' }
        },
        required: ['file', 'title']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_dungeon_revealer_tokens',
      description:
        'Upraví tokeny na existující mapě v Dungeon Revealeru. mode replace smaže staré tokeny a vloží nové; append jen přidá. tokensJson je JSON pole jako u export_asset_to_dungeon_revealer.',
      parameters: {
        type: 'object',
        properties: {
          mapTitle: { type: 'string' },
          tokensJson: { type: 'string' },
          mode: { type: 'string', description: 'replace (default) nebo append' }
        },
        required: ['mapTitle', 'tokensJson']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_pc_stats',
      description:
        'Aktualizuje staty hráčské postavy: hp, maxHp, ac, level, percBonus, insBonus, invBonus, languages, className, player nebo notes. Pro rychlou poznámku použij notes.',
      parameters: {
        type: 'object',
        properties: {
          pc: { type: 'string', description: 'jméno postavy (stačí část)' },
          hp: { type: 'number' }, maxHp: { type: 'number' }, ac: { type: 'number' }, level: { type: 'number' },
          percBonus: { type: 'number' }, insBonus: { type: 'number' }, invBonus: { type: 'number' },
          languages: { type: 'string' }, className: { type: 'string' }, player: { type: 'string' }, notes: { type: 'string' }
        },
        required: ['pc']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_lore_note',
      description:
        'Rychle upraví lore poznámku NPC nebo entity. Mode append připne poznámku za stávající text; replace ji přepíše. Užitečné pro změny za běhu hry.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'jméno NPC/entity' },
          note: { type: 'string' },
          mode: { type: 'string', description: 'append (default) nebo replace' }
        },
        required: ['name', 'note']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'pc_condition',
      description:
        'Přidá nebo odebere stav/zranění hráčské postavy (např. "otrávená", "zlomená ruka").',
      parameters: {
        type: 'object',
        properties: {
          pc: { type: 'string', description: 'jméno postavy (stačí část)' },
          condition: { type: 'string', description: 'název stavu' },
          action: { type: 'string', description: '"add" (default) nebo "remove"' }
        },
        required: ['pc', 'condition']
      }
    }
  }
]

type ToolArgs = Record<string, string | number | boolean | undefined>

function readDoc(fileRel: string): string {
  const abs = resolveInWorkspace(fileRel)
  if (!abs) throw new Error('soubor mimo workspace')
  return readFileSync(abs, 'utf-8')
}

function recordPreview(
  ctx: AgentCtx,
  result: GuardedWriteResult,
  tool: string,
  fileRel: string,
  summary: string
): void {
  if (result.state === 'dry-run') {
    ctx.writePreviews?.push({ tool, fileRel, summary, diff: result.diff })
  }
}

function writeOutcome(
  result: GuardedWriteResult,
  actions: string[],
  appliedAction: string,
  appliedMessage: string
): string {
  if (result.state === 'applied') {
    actions.push(appliedAction)
    return appliedMessage
  }
  if (result.state === 'dry-run') {
    actions.push(`🧪 dry-run: ${appliedAction.replace(/^[^\s]+ /, '')} (soubor se nezměnil)`)
    return `DRY-RUN — změna se neprovedla. Náhled diffu:\n\n${result.diff.slice(0, 5000)}`
  }
  if (result.state === 'rejected') {
    actions.push('🚫 uživatel zamítl AI změnu dokumentu')
    return 'Uživatel změnu v diff náhledu zamítl — dokument zůstal beze změny.'
  }
  actions.push('📝 žádná změna dokumentu')
  return 'Obsah by byl stejný — dokument se nezměnil.'
}


async function imageUrlToDataUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 DMApp' } })
    if (!res.ok) return null
    const type = res.headers.get('content-type') || 'image/jpeg'
    return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`
  } catch { return null }
}

function saveMonsterCard(campaignId: string, m: Parameters<typeof monsterStatblockSvg>[0], imageData: string | null): string | null {
  try {
    const root = join(getSettings().workspaceRoot, campaignId)
    const dir = join(root, 'assets', 'monsters')
    mkdirSync(dir, { recursive: true })
    const filename = `${m.slug}-statblock.svg`
    writeFileSync(join(dir, filename), monsterStatblockSvg(m, imageData ?? undefined), 'utf-8')
    return `assets/monsters/${filename}`
  } catch { return null }
}

/** Execute one tool call. `actions` collects human-readable log lines. */
export async function execTool(
  name: string,
  args: ToolArgs,
  ctx: AgentCtx,
  actions: string[]
): Promise<string> {
  const str = (k: string): string => String(args[k] ?? '').trim()
  switch (name) {
    case 'append_to_document': {
      if (!ctx.fileRel) return 'Žádný dokument není otevřen — vložení se nepovedlo.'
      const md = str('markdown')
      if (!md) return 'Prázdný obsah.'
      const result = await guardedDocumentWrite({
        fileRel: ctx.fileRel,
        tool: name,
        args,
        summary: `připnutí ${md.length} znaků na konec dokumentu`,
        mutate: (cur) => cur.replace(/\s*$/, '') + `\n\n${md}\n`,
        approve: ctx.approveWrite
      })
      recordPreview(ctx, result, name, ctx.fileRel, `připnutí ${md.length} znaků na konec dokumentu`)
      return writeOutcome(
        result,
        actions,
        `📝 vloženo ${md.length} znaků na konec dokumentu`,
        `Vloženo ${md.length} znaků na konec ${ctx.fileRel}.`
      )
    }

    case 'insert_under_heading': {
      if (!ctx.fileRel) return 'Žádný dokument není otevřen.'
      const heading = str('heading')
      const md = str('markdown')
      if (!heading || !md) return 'Chybí heading/markdown.'
      const cur = readDoc(ctx.fileRel)
      const found = cur
        .split('\n')
        .some((l) => /^#{1,3}\s/.test(l.trim()) && l.trim().replace(/^#+\s*/, '') === heading)
      const result = await guardedDocumentWrite({
        fileRel: ctx.fileRel,
        tool: name,
        args,
        summary: `vložení ${md.length} znaků pod heading "${heading}"`,
        mutate: (current) => insertAfterHeading(current, heading, md),
        approve: ctx.approveWrite
      })
      recordPreview(ctx, result, name, ctx.fileRel, `vložení ${md.length} znaků pod heading "${heading}"`)
      return writeOutcome(
        result,
        actions,
        `📝 vloženo pod "${heading}"${found ? '' : ' (nenalezen → konec doc)'}`,
        found ? `Vloženo pod "${heading}".` : `Heading "${heading}" nenalezen — připnuto na konec.`
      )
    }

    case 'add_monster': {
      const slug = slugFromInput(str('slug'))
      if (!slug) return 'Neznámý slug.'
      let m
      const cached = getMonster(slug)
      if (cached) {
        m = JSON.parse(cached)
      } else {
        m = await fetchMonster(slug)
        if ('error' in m) return `AIDEDD fetch selhal: ${m.error}`
        saveMonster(m.slug, m.name, JSON.stringify(m))
      }
      if (!m.imageUrl) {
        const fresh = await fetchMonster(slug)
        if (!('error' in fresh)) {
          m = fresh
          saveMonster(m.slug, m.name, JSON.stringify(m))
        }
      }
      let visualMd = ''
      if (ctx.campaignId) {
        const imageData = m.imageUrl ? await imageUrlToDataUrl(m.imageUrl) : null
        const cardRel = saveMonsterCard(ctx.campaignId, m, imageData)
        if (cardRel) visualMd = `![${m.name} — kompletní statblock](${cardRel})

`
      }
      let md = visualMd + monsterToMarkdown(m)
      const custom = str('heading')
      if (custom) md = md.replace(/^## .+$/m, `## ${custom} — AideDD 2014`)
      if (ctx.fileRel) {
        const result = await guardedDocumentWrite({
          fileRel: ctx.fileRel,
          tool: name,
          args,
          summary: `vložení statblocku ${m.name}`,
          mutate: (cur) => cur.replace(/\s*$/, '') + `\n\n${md}\n`,
          approve: ctx.approveWrite
        })
        recordPreview(ctx, result, name, ctx.fileRel, `vložení statblocku ${m.name}`)
        return writeOutcome(
          result,
          actions,
          `👹 ${m.name}: statblock vložen do dokumentu`,
          `${m.name} (${m.slug}) — statblock s makry vložen na konec ${ctx.fileRel}.`
        )
      }
      actions.push(`👹 ${m.name}: statblock stažen (žádný otevřený dokument)`)
      return `${m.name} stažen, ale dokument není otevřen — statblock nebyl vložen.\n\n${md.slice(0, 1500)}`
    }

    case 'add_canon_fact': {
      if (!ctx.campaignId) return 'Není vybraná kampaň.'
      const fact = str('fact')
      if (!fact) return 'Prázdný fakt.'
      const status = args.confirmed === false ? 'proposed' : 'confirmed'
      addCanon({
        campaign: ctx.campaignId,
        session: str('session'),
        fact,
        status,
        source: 'llm',
        source_ref: ctx.fileRel ?? ''
      })
      actions.push(`📜 kanon (${status}): ${fact.slice(0, 60)}`)
      return `Fakt zapsán do kanonu jako ${status}.`
    }

    case 'add_hook': {
      if (!ctx.campaignId) return 'Není vybraná kampaň.'
      const text = str('text')
      if (!text) return 'Prázdný text.'
      addHook(ctx.campaignId, str('pc'), text)
      actions.push(`🪝 hook: ${text.slice(0, 60)}`)
      return 'Hook přidán do session fronty.'
    }

    case 'add_loot': {
      if (!ctx.campaignId) return 'Není vybraná kampaň.'
      const item = str('item')
      if (!item) return 'Prázdný předmět.'
      addLoot({
        campaign: ctx.campaignId,
        item,
        holder: str('holder'),
        session: '',
        note: str('note'),
        status: 'held'
      })
      actions.push(`🎒 loot: ${item}${str('holder') ? ` (${str('holder')})` : ''}`)
      return 'Loot položka zapsána.'
    }

    case 'search_lore': {
      if (!ctx.campaignId) return 'Není vybraná kampaň.'
      // FTS index → jen relevantní řádky místo celých dokumentů
      const hits = searchLoreFts(ctx.campaignId, str('query'))
      actions.push(`🔍 lore "${str('query')}" → ${hits.length} zmínek`)
      if (!hits.length) return 'Nic nenalezeno.'
      return hits
        .slice(0, 20)
        .map((h) => `${h.file}:${h.line}${h.heading ? ` [${h.heading}]` : ''} ${h.text}`)
        .join('\n')
    }

    case 'search_rules': {
      if (!ctx.campaignId) return 'Není vybraná kampaň.'
      const query = str('query')
      if (!query) return 'Prázdný dotaz.'
      const limit = Math.max(1, Math.min(Math.floor(Number(args.limit)) || 8, 12))
      const result = await searchRulesReference(ctx.campaignId, query, limit)
      actions.push(`📏 pravidla "${query}" → ${result.hits.length} chunků`)
      return formatRulesSearchForLlm(result, query)
    }

    case 'roll_dice': {
      const m = str('expression').match(/^(\d*)d(\d+)\s*([+-]\s*\d+)?$/i)
      if (!m) return `Neplatný výraz "${str('expression')}".`
      const count = Math.min(Math.max(parseInt(m[1] || '1', 10), 1), 100)
      const sides = Math.min(Math.max(parseInt(m[2], 10), 2), 1000)
      const mod = m[3] ? parseInt(m[3].replace(/\s+/g, ''), 10) : 0
      const rolls = Array.from({ length: count }, () => 1 + Math.floor(Math.random() * sides))
      const total = rolls.reduce((a, b) => a + b, 0) + mod
      const detail = `[${rolls.join(', ')}]${mod ? ` ${mod > 0 ? '+' : ''}${mod}` : ''}`
      const label = str('label')
      recordRoll({
        expression: `${count}d${sides}${mod ? (mod > 0 ? `+${mod}` : mod) : ''}`,
        total,
        detail,
        label
      })
      actions.push(`🎲 ${count}d${sides} = ${total}`)
      return `Hod ${count}d${sides}${mod ? ` ${mod > 0 ? '+' : ''}${mod}` : ''}: ${detail} = **${total}**${label ? ` (${label})` : ''}`
    }

    case 'search_monster_database': {
      const rows = await searchMonsterIndex(str('query'), Math.min(Number(args.limit) || 8, 20))
      actions.push(`👹 AIDEDD search "${str('query')}" → ${rows.length} výsledků`)
      if (!rows.length) return 'Nic nenalezeno.'
      return rows.map((r) => `${r.name} — slug \`${r.slug}\`, CR ${r.cr}, ${r.size} ${r.type}, AC ${r.ac}, HP ${r.hp}, ${r.alignment}; zdroj: ${r.source}`).join('\n')
    }

    case 'generate_visual_asset': {
      if (!ctx.campaignId) return 'Není vybraná kampaň.'
      const kind = str('kind') as GeneratableAssetKind
      if (!['map', 'scene', 'illustration', 'portrait', 'token'].includes(kind)) return 'kind musí být map/scene/illustration/portrait/token.'
      const result = await generateGeminiAsset({ campaignId: ctx.campaignId, title: str('title'), prompt: str('prompt'), kind })
      if (!result.ok || !result.file) return `Generování selhalo: ${result.error}`
      actions.push(`🖼 asset vygenerován: ${result.file}`)
      let drNote = ''
      if (args.exportToDr === true) {
        const abs = resolveCampaignAsset(ctx.campaignId, result.file)
        if (abs) {
          try {
            const dr = await exportMapToDungeonRevealer({ imagePath: abs, title: str('title'), grid: kind === 'map' })
            drNote = ` Dungeon Revealer: ${dr.action} (${dr.mapId}).`
            actions.push(`🗺 DR export: ${str('title')}`)
          } catch (err) { drNote = ` Export do DR selhal: ${err}` }
        }
      }
      const docRelative = result.file.startsWith(`${ctx.campaignId}/`) ? result.file.slice(ctx.campaignId.length + 1) : result.file
      return `Asset vygenerován a zařazen do kategorie ${result.kind}: ${result.file}.${drNote}\nMARKDOWN_OBRÁZEK_PRO_DOKUMENT: ![${str('title')}](${docRelative})\nPOVINNÉ: Když tento asset zmiňuješ v markdown dokumentu, vždy vlož i tento skutečný image embed, ne jen textovou cestu.`
    }

    case 'export_asset_to_dungeon_revealer': {
      if (!ctx.campaignId) return 'Není vybraná kampaň.'
      const abs = resolveCampaignAsset(ctx.campaignId, str('file'))
      if (!abs) return `Asset "${str('file')}" nenalezen v kampani.`
      let tokens
      try { tokens = str('tokensJson') ? JSON.parse(str('tokensJson')) : undefined } catch { return 'tokensJson není validní JSON.' }
      const tokenAbs = str('tokenImageFile') ? resolveCampaignAsset(ctx.campaignId, str('tokenImageFile')) : undefined
      const result = await exportMapToDungeonRevealer({
        imagePath: abs,
        title: str('title'),
        grid: args.grid !== false,
        tokens,
        tokenImagePath: tokenAbs ?? undefined,
        tokenImageTitle: str('tokenImageTitle') || undefined
      })
      actions.push(`🗺 DR ${result.action}: ${str('title')}`)
      return `Dungeon Revealer export hotový: ${result.action}, mapId ${result.mapId}, tokenů ${result.tokens}.`
    }

    case 'update_dungeon_revealer_tokens': {
      let tokens
      try { tokens = JSON.parse(str('tokensJson')) } catch { return 'tokensJson není validní JSON.' }
      if (!Array.isArray(tokens)) return 'tokensJson musí být pole.'
      const result = await updateDungeonRevealerTokens({ mapTitle: str('mapTitle'), tokens, mode: str('mode') === 'append' ? 'append' : 'replace' })
      actions.push(`🎯 DR tokeny: ${str('mapTitle')} (${tokens.length})`)
      return `Tokeny aktualizovány na mapě ${str('mapTitle')} (${result.tokens} tokenů).`
    }

    case 'update_pc_stats': {
      if (!ctx.campaignId) return 'Není vybraná kampaň.'
      const pc = findPcByName(ctx.campaignId, str('pc'))
      if (!pc) return `Postava "${str('pc')}" nenalezena v družině.`
      const fields: Record<string, string | number> = {}
      for (const key of ['hp','maxHp','ac','level','percBonus','insBonus','invBonus','languages','className','player','notes']) {
        if (args[key] !== undefined) fields[key] = args[key] as string | number
      }
      if (!Object.keys(fields).length) return 'Nebylo zadáno žádné pole k aktualizaci.'
      updatePc(pc.id, fields)
      actions.push(`🧑‍🤝‍🧑 ${pc.name}: staty aktualizovány`)
      return `${pc.name}: aktualizováno (${Object.keys(fields).join(', ')}).`
    }

    case 'update_lore_note': {
      if (!ctx.campaignId) return 'Není vybraná kampaň.'
      const needle = str('name').toLowerCase()
      const npc = listNpcs(ctx.campaignId).find((n) => n.name.toLowerCase().includes(needle))
      const append = str('mode') !== 'replace'
      if (npc) {
        const note = append && npc.notes ? `${npc.notes}\n${str('note')}` : str('note')
        updateNpc(npc.id, { notes: note })
        actions.push(`📓 NPC ${npc.name}: poznámka aktualizována`)
        return `NPC ${npc.name}: poznámka ${append ? 'doplněna' : 'přepsána'}.`
      }
      const entity = listEntities(ctx.campaignId).find((e) => e.name.toLowerCase().includes(needle))
      if (!entity) return `NPC ani entita "${str('name')}" nenalezena.`
      const note = append && entity.notes ? `${entity.notes}\n${str('note')}` : str('note')
      updateEntity(entity.id, { notes: note })
      actions.push(`📓 entita ${entity.name}: poznámka aktualizována`)
      return `Entita ${entity.name}: poznámka ${append ? 'doplněna' : 'přepsána'}.`
    }

    case 'damage_pc':
    case 'heal_pc': {
      if (!ctx.campaignId) return 'Není vybraná kampaň.'
      const pc = findPcByName(ctx.campaignId, str('pc'))
      if (!pc) return `Postava "${str('pc')}" nenalezena v družině.`
      const amount = Number(args.amount)
      if (!Number.isFinite(amount) || amount <= 0) return 'Neplatné množství HP.'
      const updated = name === 'damage_pc' ? damagePc(pc.id, amount) : healPc(pc.id, amount)
      if (!updated) return 'Zápis se nepovedl.'
      const verb = name === 'damage_pc' ? 'zasažena' : 'vyléčena'
      actions.push(
        `${name === 'damage_pc' ? '🩸' : '💚'} ${pc.name}: ${name === 'damage_pc' ? '-' : '+'}${amount} HP → ${updated.hp}/${updated.maxHp}`
      )
      return `${pc.name} ${verb}: HP ${updated.hp}/${updated.maxHp}.`
    }

    case 'pc_condition': {
      if (!ctx.campaignId) return 'Není vybraná kampaň.'
      const pc = findPcByName(ctx.campaignId, str('pc'))
      if (!pc) return `Postava "${str('pc')}" nenalezena v družině.`
      const cond = str('condition')
      if (!cond) return 'Prázdný stav.'
      const remove = str('action') === 'remove'
      const updated = remove ? removePcCondition(pc.id, cond) : addPcCondition(pc.id, cond)
      if (!updated) return 'Zápis se nepovedl.'
      actions.push(`🤕 ${pc.name}: stav „${cond}“ ${remove ? 'odebrán' : 'přidán'}`)
      return `${pc.name}: stav „${cond}“ ${remove ? 'odebrán' : 'přidán'}.`
    }

    default:
      return `Neznámý nástroj "${name}".`
  }
}
