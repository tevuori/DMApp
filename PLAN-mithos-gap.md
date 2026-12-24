# PLAN: DMApp vs. MITHOS — gap analýza a vylepšení

Cíl: dohnat UX/produktovou vyspělost MITHOS (Steam, 93% positive)
bez ztráty toho, v čem je DMApp lepší (LLM agent, lore vrstva,
encounter math, session workflow). DMApp zůstává D&D-First;
system-agnostic se řeší jen tam, kde to nic nestojí.

## Fáze 1 — Player-facing screen (největší produktová díra)

MITHOS klíčový feature; u nás jen nepřímo přes Dungeon Revealer.

- Nové `BrowserWindow` (druhé okno, fullscreen na 2. monitoru /
  přes HDMI na TV), renderuje čistý „player view".
- Obsah player view (přepínatelné z DM cockpit):
  - obrázek/mapa z campaign assets (dfile → projekce)
  - iniciativní pořadí z combat trackeru (jen jména + pořadí,
    bez HP/AC/statblocků)
  - „handout" markdown snippet (read-aloud blok)
- IPC: `playerView:show { kind: 'image'|'initiative'|'text', payload }`,
  tlačítko 📺 v CombatPanelu, Gallery i MarkdownView („projektovat").
- Později: fog reveal patří dál Dungeon Revealeru; player window
  je pro rychlé „podívejte se na tohle".

## Fáze 2 — Modulární workspace (infinite canvas lite)

Plný free-panning canvas je drahý; udělat staged:

- 2a. **Uložené layouty**: konfigurace viditelných tabů + jejich
  pořadí + šířky panelů per kampaň, persist v `session_ui_state`/
  nová tabulka `layout`. Presety „Prep" a „Session".
- 2b. **Přeskládatelný RightPanel**: drag&drop pořadí sekcí,
  collapsible sekce už máme — přidat reorder + persist.
- 2c. (optional, později) Popout panely do vlastních oken —
  připravuje půdu pro player screen i multi-monitor workflow.

## Fáze 3 — Generátory (levné, LLM už máme)

- **NPC generátor**: LLM tool `generate_npc` (jméno, role, rys,
  tajemství, hláska) → uložit do `npc` + entity mirror; UI tlačítko
  v NpcPanelu („🎲 nové NPC"), varianty dle rasy/profese/kampaně.
- **Shop generátor**: tool `generate_shop` (typ obchodu, level
  družiny, setting) → markdown tabulka zboží s cenami → do
  dokumentu nebo clipboard; itemy lze poslat do loot trackeru.
- **Weather tool**: deterministický seed per (kampaň, in-game datum)
  → malá karta v session panelu; LLM flavour text optional.
- Všechny tři sdílí pattern: prompt builder v `llmTools.ts`,
  výstup jako ChatMacro/makrko řádky konzistentní se stylem kampaně.

## Fáze 4 — Kalendář & timekeeper

- `calendar` tabulka per kampaň: definice (měsíce, dny, epoch label),
  `campaign_time` (aktuální in-game datum/čas).
- UI karta „⏳" v session panelu: aktuální datum, +1h/+8h/+den
  tlačítka, zápis posunů do session logu (`time_advance` event).
- Hooky/checklist mohou nést „deadline" (in-game datum) → zvýraznění.
- Později napojit weather tool na datum (deterministika).

## Fáze 5 — Sticky notes & session recorder

- **Sticky notes**: tabulka `sticky_note` (text, barva, doc_anchor?),
  plovoucí nálepky nad markdown view nebo v RightPanelu;
  Ctrl+Shift+S nová nálepka. Persist per kampaň/dokument.
- **Session recorder**: assistant sidecar už umí audio → přidat
  record-to-file režim (opus do `sessions/` složky kampaně),
  metadata do `session_run`. Jen záznam+play, žádný editor.

## Fáze 6 — Polish & produktovost

- Onboarding: first-run wizard (vyber workspace, vytvoř/založ kampaň,
  sample kampaň s demo scénou).
- Empty states + tooltips s ikonkami (teď hodně „holté UI").
- i18n připravit architektonicky: strings do `strings.ts`,
  čeština default; angličtina jako druhý jazyk až bude potřeba.
- Ikony/tab vizuální systém sjednotit (teď emoji mix → lucide/inline SVG).

## Záměrně nedělat

- Plný infinite canvas s pan/ zoom karet — vysoká cena, malý přínos
  proti tabům + layoutům + popoutům.
- OneNote/Notion integrace — md jako source of truth je náš model;
  Obsidian vault funguje dnes zdarma (je to jen složka .md).
- Cloud sync / subscription — proti filozofii (offline first).

## Pořadí doporučení

1. Player-facing screen (fáze 1) — největší perceived gap.
2. Generátory NPC/shop (fáze 3) — levné, okamžitý wow.
3. Kalendář/timekeeper (fáze 4) — timekeeper chtějí DMové často.
4. Layouty (fáze 2a/2b) — postupně.
5. Sticky notes + recorder (fáze 5) — nice-to-have.
6. Polish (fáze 6) — průběžně.
