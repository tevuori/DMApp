# DMApp — DM cockpit

Desktopová aplikace (Electron, Fedora) pro plánování a hraní D&D session.
Markdown soubory v `c1/ c2/ c3/ …` zůstávají source of truth; strukturovaná
data (NPC, kanon, assety) žijí v SQLite v `~/.config/dmapp/`.

## Stack

- electron-vite + React 19 + TypeScript
- better-sqlite3 (NPC, relace, canon fakty, hooky, assety, roll log, FTS5)
- react-markdown + remark-gfm + rehype-raw (ChatMacro → tlačítka kostek)
- LLM: OpenAI-compatible `POST {baseUrl}/chat/completions`
  (OpenAI / opencode inference / OpenRouter / LM Studio — přepínatelné v Nastavení)
- Workspace soubory do rendereru přes `dfile://` protokol (read-only, jen pod workspace rootem)

## Co umí MVP

- Prohlížeč kampaní: auto-detekce `cN/` složek + root md soubory
- Markdown reader: TOC sidebar, zvýrazněné read-aloud blockquoty,
  tabulky, obrázky z workspace, externí odkazy
- Read-aloud režim: ztlumí vše kromě řečených bloků, zvětší text
- Editace md přímo v appce + live reload při změně zvenčí (fs.watch)
- Kostky: panel d4–d100, modifikátor, ADV/DIS, volný výraz, log do SQLite
- ChatMacro (`<ChatMacro message="…[1d20+6]…">`) → klikací makro-tlačítko
- NPC extrakce z `### Jméno — role` headingů → persist do DB
- Kanon panel: potvrzené/navržené fakty per kampaň, FTS5 search-ready
- LLM chat panel: kontext = otevřený dokument, klíč v Nastavení

## Roadmap

- ~~M2 session mode~~ ✅ checklist h2 sekcí (persist v localStorage), timer,
  soundtrack panel (Spotify linky parsované z tabulky v dokumentu)
- ~~M3 AIDEDD import~~ ✅ `aidedd.org/dnd/monstres.php?vo=<slug>` → parse
  statblocku → makro-tlačítka (zásah/poškození/krit) + generovaný ChatMacro
  markdown ve stylu kampaně → vložení do dokumentu / clipboard; DB cache
- ~~M4 NPC relace + lore backlinky~~ ✅ NPC detail (status živá/mrtvá/
  nepřátelská/nezvěstná, poznámky), relace mezi NPC (typ + ✕ delete,
  navigace klikem), kruhový SVG graf relací, lore:search — diakritika-
  insensitive grep všech md kampaně → zmínky s file:line + heading kontext,
  klik otevře soubor
- ~~M5 asset inventář~~ ✅ 🖼 tab: parse `gemini-prompty.txt` (verbose
  `NN —` + kompaktní `NN |` formáty, spec + sdílený brief z `===` bloků),
  ✓/○ stav dle existence souboru, filtry per kind, 📋 kopírovat prompt,
  LLM generátor nového promptu ve stylu bible; `inventar-obrazku.json`
  → uploaded_to_vps badge
- ~~M6 LLM assist (základ)~~ ✅ chat panel: quick akce (read-aloud, NPC
  repliky, shrnutí→fakty), kanon injekce do kontextu (confirmed fakty z DB),
  "⤵ Do dokumentu" připne odpověď na konec otevřeného md; hooky add/done
  v session tabu
- ~~M7 session pacing + debrief~~ ✅ scény `## N.` h2 s `(cíl ~N min)`
  rozpočtem + optional flag → checklist ukazuje budget + skutečný čas
  (timestamp při odškrtnutí), pace řádek odohráno-vs-cíl (zelená/červená),
  👹 monstra per scéna (statblock heading anchor); debrief formulář
  (co se stalo / loot / feedback) → LLM draft "Potvrzený stav po session"
  → kopírovat / ⤵ do dokumentu
- ~~loot tracker~~ ✅ 🎒 tab: item/holder/note, stavy nese se→utraceno/
  prodáno/ztraceno (dropdown), delete, uzavřené collapsible; LLM tool
  `add_loot`
- ~~packaging~~ ✅ `npm run dist` → `release/DMApp-0.1.0.AppImage` (d20
  ikona, `build/` config, asarUnpack pro .node); instalováno do
  `~/Applications/` + `.desktop` entry + hicolor ikona
- ~~LLM agent tools~~ ✅ function calling: append_to_document,
  insert_under_heading, add_monster (AIDEDD + makra → doc),
  add_canon_fact, add_hook, search_lore, roll_dice — tool loop v main,
  action badgy v chatu, fallback na plain chat
- ~~live session log~~ ✅ `session_run`/`session_event` SQLite timeline:
  poznámky `/`→Enter + quick chips, one-click ☠ monster kill, automatické
  hody kostek (UI i LLM tool), loot add/status a NPC status změny; timer
  Start zakládá session, Konec session otevře debrief; recap prompt používá
  chronologický log a LLM výstup se parsuje do review checkboxů — canon se
  zapisuje jako proposed (`session-log`) a hooky jako open až po výběru
- ~~M8 menší rychlá vylepšení~~ ✅ Ctrl+K command palette (fuzzy soubory,
  scény, NPC, monstra, akce i hody včetně vlastních maker, česky,
  klávesové ↑↓/Enter); split editor
  textarea + živý markdown náhled (bez sync scrollu — záměrně jednoduché);
  checklist/timer v `session_ui_state` SQLite včetně migrace starého
  localStorage checklistu a přežití restartu; vlastní pojmenovaná dice makra
  per kampaň s volitelným navázáním na NPC/monstrum/postavu; recap export
  pro hráče jako bezspoilerový markdown nebo Discord zpráva (PDF export
  záměrně vynechán — stačí copy/print workflow); interní PDF náhled přes
  Chromium `<object>`/`iframe` nad `dfile://` (bez pdfjs závislosti — když
  Chromium plugin PDF nepřevezme, zůstává externí otevření); 🎵 audio panel
  se seskupenými Spotify presety podle scén + lokální HTML5 přehrávač pro
  `.mp3/.ogg/.wav/.m4a/.flac/.opus` v kampani; centrální stolní zkratky
  (Ctrl+Shift+K hod, +N další scéna, +J poznámka, +P read-aloud,
  +S spoilery) a F1/Ctrl+/ help overlay

## Poznámky k LLM

- opencode free chat modely vrací HTTP 403 mimo OpenCode klienta — pro appku
  nejsou použitelné bez placeného Go/paid modelu. Proto provider-agnostická vrstva.
- Generování obrázků zůstává na ručním Gemini workflow (`gemini-prompty.txt`).
