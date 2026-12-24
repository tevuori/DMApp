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
- ~~Undo a bezpečnost AI zápisů~~ ✅ chráněný write path pro AI document
  tools: gzip snapshoty před/po v SQLite (rotace payloadů posledních N na
  soubor, metadata historie zůstávají), diff confirm modal před zápisem
  (výchozí; v Nastavení jde zapnout auto-approve), dry-run toggle v chatu i
  Nastavení s diff náhledem přímo ve zprávě a 🧪 badgem, persistentní
  historie AI operací s diffem + per-entry rollbackem, one-click ↩ v chatu.
  Rollback sám snapshotuje aktuální stav před restore — znovu použití
  rollbacku na undo záznam funguje jako redo; změnu dokumentu během otevřeného
  confirm dialogu write path detekuje a bezpečně zabortuje
- ~~live session log~~ ✅ `session_run`/`session_event` SQLite timeline:
  poznámky `/`→Enter + quick chips, one-click ☠ monster kill, automatické
  hody kostek (UI i LLM tool), loot add/status a NPC status změny; timer
  Start zakládá session, Konec session otevře debrief; recap prompt používá
  chronologický log a LLM výstup se parsuje do review checkboxů — canon se
  zapisuje jako proposed (`session-log`) a hooky jako open až po výběru
- ~~canon workflow + konzistence~~ ✅ 📜 tab přepracován: editace/mazání
  faktů inline, rozbalitelná timeline změn per fakt (navrženo/potvrzeno/
  vráceno/upraveno/sloučeno + session, zdroj, čas — nová `canon_event`
  tabulka), zdroj faktu jako klikací `soubor.md#anchor`/` řádek` link
  (source_ref, plněný z manuálního přidání, LLM toolu i debriefu);
  deduplikace — přesné duplicity se auto-přeskočí s upozorněním, podobné
  fakty (token podobnost, diakritika-insensitive) nabídnou sloučení do
  existujícího / přidat přesto; detekce rozporů při potvrzování přes LLM
  ("Tento fakt odporuje potvrzenému kanonu: …" → potvrdit přesto /
  upravit / zrušit, graceful fallback bez API klíče); debrief recap prompt
  žádá atomické kanonické návrhy, review checkboxy jsou editovatelné,
  zápis deduplikuje proti existujícímu kanonu

- ~~správa družiny (PC)~~ ✅ 🧝 tab: PC jako first-class entity v SQLite
  (`pc` + `pc_item` tabulky) — jméno, hráč, povolání/level, AC, HP,
  bonusy Vnímání/Vhled/Pátrání, jazyky, inventář s attunement flagy
  (limit 3 attunované předměty vynucený v DB vrstvě); damage/heal s
  clamp 0..maxHP, stavy/zranění jako čhipy — vše se zapisuje do live
  session logu (pc_damage/pc_heal/pc_condition); session panel ukazuje
  kolapsibilní tabulku „Pasivní smysly družiny“ (👁/🧠/🔍 = 10+bonus,
  řazeno dle Vnímání, s HP) + hook loot holder a canon fact mají datalist
  postav (volný text zůstává jako fallback), canon_fact má nový sloupec
  `pc` (migrace ALTER TABLE); IPC `party:getSnapshot` vrací počet, levele,
  ø level a XP rozpočty (DMG thresholdy easy/medium/hard/deadly) pro
  odhad obtížnosti encounterů; LLM tools `damage_pc`/`heal_pc`/
  `pc_condition` (lookup postavy case-insensitive exact→partial)

- ~~M8 inteligentní lore vrstva~~ ✅ persistentní FTS5 index všech md
  dokumentů kampaně v SQLite (`lore_fts`, unicode61 + remove_diacritics →
  diakritika-insensitive), inkrementální refresh přes mtime/size v `lore_doc`
  (líně při každém hledání — reindexují se jen změněné soubory), substring
  grep jako fallback pro podřetězce uprostřed slov; zobecněné entity
  (npc/place/faction/artifact) v tabulce `entity` — NPC zůstávají primárně
  v `npc` tabulce a zrcadlí se do entity (migrace existujících řádků při
  startu); `entity_alias` s folded unikátností per kampaň, editor aliasů
  v NPC detailu i entity detailu („Mirek“ = „Kapitán Mirek“ = „kapitán“);
  automatické backlinky — zmínky entity = FTS dotazy přes jméno + všechny
  aliasy, mergnuté file:line + heading kontext, klik otevře soubor; 🏷 entity
  panel seskupený podle typu s CRUD + aliasy + backlinky; zvýraznění známých
  entit přímo v markdownu — rehype plugin obalí zmínky do `<entitymark>`
  (dotted underline per typ, tooltip, klik → entity tab), skipuje
  pre/code/a/ChatMacro; LLM `search_lore` tool používá FTS index → modelu
  se posílají jen relevantní řádky s kontextem, ne celé dokumenty

- ~~encounter builder/balancer~~ ✅ ⚖ tab: D&D 5e difficulty math
  (XP prahy per level, encounter multiplikátory, easy/medium/hard/deadly
  bandy — `lib/difficulty.ts` + testy), XP z AideDD `Challenge` extra
  včetně offline generated statblocků v dokumentu, per-scéna analýza
  encounter tabulek s českými doporučeními ("uber 2 enemy", "přidej
  miniony", "deadly — zvaž předělat"), ruční úprava počtů monster
  s okamžitým přepočtem bandu/variant, persistentní encounter presety
  v SQLite (uložit/načíst/smazat, reuse i přes scény včetně preset-only
  monster), varianty lehká/standard/deadly (greedy škálování počtů)
  s 📋 kopírováním md řádků i ⚔ vytvořením combatu, one-click combat
  tracker pro scénu (reuses combatImport → setup combat v DB, ⚔ tab ho
  nabere), party profil v SQLite za čistým `getPartySnapshot()` IPC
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

## Session Desk a rozšíření inspirovaná MITHOS

- ✅ Session Desk zůstává výchozí pracovní plochou: aktivní scéna, pacing,
  party summary a live log jsou dostupné bez nahrazení stávajících panelů.
  Akce „Zobrazit hráčům“ a „Zatáhnout“ jsou přímo u právě hrané scény.
- ✅ Hráčská obrazovka je samostatné, sandboxované read-only okno s vlastním
  minimálním preload API. GM výslovně publikuje název, obrázek z galerie a
  volitelně pouze jména a HP družiny; tajné poznámky, kanon, AI výstup a GM UI
  se do snapshotu nekopírují. Galerie také umožňuje přímo zobrazit mapu/handout.
- ✅ Družina zachovává D&D výpočty a současně dovoluje vlastní atributy a
  libovolně pojmenované stavy. Entity podporují vlastní typy bez změny
  výchozích kategorií NPC/míst/frakcí/artefaktů.
- ✅ Verzovaný export/import kampaně přenáší kampaní soubory a související
  strukturovaná data včetně session historie. Import vytvoří novou kampaň,
  remapuje interní ID a cesty souborů a při chybě databázové transakce odstraní
  nově vytvořenou složku. Záloha družiny zůstává dostupná samostatně.
  Archiv zahrnuje běžné textové, obrazové, PDF, audio a datové soubory;
  souhrnná velikost souborů kampaně je omezena na 100 MB (výsledný JSON
  nejvýše 200 MB). Globální nastavení, tajné klíče, AI write/rollback
  snapshoty, provozní logy a data ostatních kampaní se neexportují.
- Dungeon Revealer zůstává specializovaným mapovým editorem pro tokeny a fog;
  DMApp nepřidává paralelní editor map ani další izolované generátory bez
  ověřené poptávky. Kalendář/počasí zůstávají odložené.

## Poznámky k LLM

- opencode free chat modely vrací HTTP 403 mimo OpenCode klienta — pro appku
  nejsou použitelné bez placeného Go/paid modelu. Proto provider-agnostická vrstva.
- Generování obrázků zůstává na ručním Gemini workflow (`gemini-prompty.txt`).
