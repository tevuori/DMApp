# AI kontinuální asistent — plán implementace

> Stav: **Fáze 1 implementována a otestována end-to-end** (2026-12-10 večer).
> Zapsáno 2026-12-10 na základě research-e STT/LLM modelů a ověření na cílovém stroji
> (Fedora 44, PipeWire 1.6, RTX 3050 6GB laptop, 13 GB RAM, python3.12 k dispozici).
>
> **Fáze 1 — hotovo ✅** (souvislý poslech mic+sys → živý transcript v tabu 🎙 AI ucho,
> perzistence v SQLite, restart logika, čistý shutdown). Ověřené výsledky:
> - RTF ~0.12 na CPU (1.1 s decode na 9 s segmentu), latence 1–2 s po konci věty
> - česká narativní řeč přepisuje téměř beze chyb; radio/stream funguje
> - mic i sys kanál ověřené end-to-end v reálné appce
> - **potvrzeno code-switching riziko**: „saving throw" v české větě zmizelo úplně,
>   „advantage" přežilo → korekční vrstva fáze 4 je nutná, ne nice-to-have
> - **potvrzeno NPC jména riziko**: „Kapitán Mirek"→„Pan Marek", „Kael"→„Paj"
> - **echo-duplikace potvrzena empiricky**: reproduktor slyšitelný v micu vytváří
>   duplicitní (horší) přepis téhož — sluchátka u Discord session jsou prakticky nutnost
> - **autostart s session timerem ověřen** (session:start → sidecar naskočí sám,
>   segmenty se linkují na session_id); toggly mic/sys v panelu restartují capture
>
> **Setup na čistém stroji**: `bash assistant/setup.sh` (venv + sherpa-onnx + parakeet
> int8 model ~650 MB + silero VAD do `~/.config/dmapp/`), pak 🎙 AI ucho → Poslouchat.
> Debug: log `[assistant]` v main procesu, sidecar umí standalone režim
> `stt_sidecar.py --mic auto --sys auto` pro testy mimo Electron.

Kontinuální „DM copilot" poslouchající hru (mic + systémový zvuk), převádějící ji
do českého transcriptu a proaktivně nabízející hinty DM-i: read-aloud návrhy,
enemáky pro improvizaci, NPC quicksheety. S dlouhodobou pamětí napojenou na
existující canon/entity systém. Transkript i hinty vidí jen DM (součást Electron
appky, nikdy se neposílají hráčům).

---

## 1. Rozhodnutí o STT modelu

### Vyřazení navržených kandidátů

| Model               | Důvod vyřazení                                                |
| ------------------- | ------------------------------------------------------------- |
| Whisper Small       | český WER 37–40 % (FLEURS) — 4 z 10 slov špatně, nepoužitelné |
| Moonshine Tiny/Base | neumí česky vůbec (angličtina + pár jazyků, čeština chybí)    |
| Distil-Whisper      | monolingvální angličtina (oficiálně potvrzeno autory)         |

### Srovnání relevantních modelů pro češtinu (FLEURS cs, benchmark Handy, Q8)

| Model | Czech WER | Rychlost (slabé CPU) | Velikost |
|---|---|---|---|
| canary-1b-v2 (NVIDIA) | 8.6 % | 8.3× RT | 1.07 GB |
| whisper-large-v3 | 10.5 % | 1.0× RT | 1.55 GB |
| whisper-large-v3-turbo | 11.8 % | 1.4× RT | 0.83 GB |
| **parakeet-tdt-0.6b-v3** | **12.3 %** | **13.7× RT** | **0.69 GB** |
| whisper-small | 40.6 % | 5.9× RT | 0.25 GB |

### Rozhodnutí: NVIDIA Parakeet TDT 0.6B v3, int8 ONNX, přes `sherpa-onnx`

- Nativně podporuje češtinu (jeden z 25 jazyků), auto-detekce jazyka,
  interpunkce, kapitalizace, diakritika (hodí se pro entity matching).
- int8 export běží na CPU 13–25× rychleji než realtime → **GPU vůbec není
  potřeba, zůstává celé volné pro lokální LLM** (klíčové na 13 GB RAM laptopu).
- `sherpa-onnx` má hotové balíčky (fp32 i int8), Python bindingy a **vestavěný
  Silero VAD** → celý STT stack v jedné knihovně, žádné NeMo/PyTorch peklo.
- Licence CC-BY-4.0.
- Model: `sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` (~700 MB),
  download z GitHub releases k2-fsa/sherpa-onnx.

**Fallback**: whisper-large-v3-turbo přes faster-whisper na CUDA (~11.8 % WER,
RTX 3050 v int8/fp16 zvládne). Výhoda Whisperu: `initial_prompt` pro doménové
zatížení (D&D žargon) — parakeet to neumí, řešíme post-processing korekcí
(fáze 4). Použít jen pokud parakeet v praxi zklame.

**Pseudo-streaming**: parakeet je offline model (ne streaming-native). Pipeline
= Silero VAD segmentace → decode per segment → latence cca 2–4 s. Pro DM
asistenta plně dostačující.

---

## 2. Rozhodnutí o LLM pro hint-engine

### Architektonická výhoda: DMApp už je provider-agnostický

`llm.ts` mluví OpenAI-compatible `POST {baseUrl}/chat/completions` → LM Studio,
ollama, llama.cpp `llama-server` i OpenAI/OpenRouter se připojí **bez jediné
změny kódu**, jen konfigurací endpointu. Lokální model tedy není nová integrace,
ale nový deployment profil.

### Doporučená strategie: hybrid, dvě LLM profilová nastavení

| Profil | Účel | Doporučení |
|---|---|---|
| **assistant-tick** | kontinuální scan každých 60–90 s, JSON klasifikace „stojí něco za hint?", rolling summary | **lokální model** (levné, rychlé, offline, soukromé) |
| **assistant-deep** | manuální „porad mi", kreativní read-aloud texty, NPC quicksheety, debrief recap | cloud (gpt-5-mini class) nebo silnější lokální — dle chuti |

Důvod hybridu: ticky jsou časté a jednoduché (klasifikace/extrakce — to i 4B
model zvládne), kreativní česká próza je to, kde malé modely znatelně zaostávají.
Když cloud vypadne / není internet (chatka bez signálu), vše padá na lokální —
degradace, ne výpadek.

### Kandidáti na lokální model (RTX 3050 6GB, inference na GPU)

Naměřené/odhadované hodnoty pro RTX 3050 6GB laptop (Q4_K_M, GGUF):

| Model | VRAM | Rychlost | Čeština |
|---|---|---|---|
| **gemma-4-e2b** (2B eff.) | ~3.5 GB | ~36 tok/s | **nejlepší čeština mezi malými** — cs benchmark mean 74.2, cs-en gap jen −4.9; summarization cs 79.3, structured output cs 95.0 |
| **qwen3.5-4b** | ~3.4 GB | ~38 tok/s | dobrá; qwen3.5-2b cs mean 66.1 (4B bude lepší); structured output cs 95+ |
| tiny-aya-global 3.3B | ~2.5 GB | rychlý | nejkonzistentnější cross-lingually (gap −2.4), ale slabší absolultně |
| gemma-3-4b-it | ~5.0 GB | ~43 tok/s | slušná, ale VRAM těsné s kontextem |
| llama-3.1-8b | >6 GB | ~26 tok/s | zaostává v češtině, VRAM nevychází — ne |

Zdroj českých dat: lokalniai.github.io/slm-experiments (benchmark 12 malých
modelů testovaný přímo v češtině — tool calling, structured output, sumarizace,
classification…).

**Výchozí doporučení: gemma-4-e2b Q4_K_M** (nejlepší čeština + výborný JSON/structured
output, což trigger engine potřebuje), alternativa **qwen3.5-4b**. Oba ve 3.5 GB
VRAM → s KV cache pro 8–16k kontext celkem ~4.5–5 GB, v 6 GB vychází. Kontext
nutný dost velký: 10 min českého transcriptu ≈ 1.5–3k tokenů + canon fakty +
dokument + instrukce → realisticky 6–10k tokenů na tick.

**Empirický test v rámci implementace**: vzorky reálného českého D&D transcriptu
pustit přes oba modely a porovnat kvalitu hintů — rozhodnout daty, benchmarky
jsou jen proxy.

### Poctivá poznámka k nákladům cloudu

Lokální model NENÍ nutný z finančních důvodů: tick každých 90 s přes 4h session
≈ 160 ticků × ~2k in/150 out tokenů ≈ **jednotky korun za session** u mini-class
modelů. Skutečné argumenty pro lokální jsou: **offline hraní, soukromí
(transkript hry neopouští stroj), latence, žádná závislost na API klíči**.
Proto hybrid a ne dogma.

### Runtime pro lokální model

- **LM Studio** — už je podporovaný v Nastavení DMApp jako provider; nejjednodušší cesta.
- nebo **llama.cpp `llama-server`** — headless, OpenAI-compatible, scriptovatelný
  start/stop přímo z DMApp (možný pozdější polish: „zapni mozek" tlačítko).
- ollama jako třetí varianta, stejný protokol.

Co je potřeba **naprogramovat** (malý scope): settings rozšířit o druhý LLM
profil (`llmAssistant`: baseUrl/apiKey/model zvlášť), health-check endpointu,
prompty pro malé modely psát striktněji (krátké, explicitní JSON schema, málo
kognitivního branching).

**IMPLEMENTOVÁNO 2026-12-11**: druhý LLM profil pro ticky je hotový —
`assistant.tickBaseUrl` / `tickApiKey` / `tickModel` v Nastavení včetně tlačítka
„Otestovat tick endpoint". Prázdné `tickBaseUrl` = hlavní profil pro všechno.
Prázdný `tickApiKey` = neposílá se Authorization header (lokální servery ho
nevyžadují). Ticky i rolling-memory updater jdou přes tick profil; manuální
hinty, NPC/enemy generování a debrief zůstávají na hlavním profilu. Lokální
runtime: ollama serve (`qwen3:4b` / `gemma3:4b`) nebo llama.cpp llama-server —
oba OpenAI-compatible na :11434/:8080.

---

## 3. Architektura

```
┌─ Electron main ────────────────────────────────────────────────┐
│  assistant/sttSidecar.ts ──spawn──► python3.12 venv:           │
│    stt_sidecar.py ──spawn──► parec (mic) + parec (monitor)     │
│    Silero VAD → Parakeet int8 → NDJSON stdout                  │
│       {source: mic|sys, t0, t1, text}                          │
│                              │                                 │
│  assistant/brain.ts ◄── transcript segmenty                    │
│    trigger engine (interval/event/manual) + kontext assembly   │
│    → llm.ts (2 profily) + llmTools (existující!)               │
│                              │                                 │
│  SQLite: transcript_segment, assistant_hint, session_memory    │
└───────┬────────────────────────────────────────────────────────┘
        │ IPC (assistant:segment / assistant:hint / control)
┌───────▼─ renderer ─────────────────────────────────────────────┐
│  Nový tab 🎙 "AI ucho" (skupina Stůl):                          │
│    transcript feed (mic/sys odlišené) + hint karty + ovládání  │
└────────────────────────────────────────────────────────────────┘
```

**Ověřeno na cílovém stroji (2026-12-10)**:
- `parec` capture z mic i z `alsa_output….monitor` produkuje správná PCM data
  (16 kHz s16le mono) — systémový zvuk (Discord!) i mic zachytitelné bez dalších
  oprávnění či konfigurace.
- pipewire-pulse 1.6.12, default sink monitor existuje.
- python3.12 nainstalován (systémový 3.14 je pro ML wheels moc nový → venv 3.12).
- python sidecar spawnuje `parec` sám; kanály oddělené → **hrubá diarizace pro
  Discord hraní zadarmo** (mic = DM, sys = hráči).

---

## 4. Fáze implementace

### Fáze 1 — STT MVP (největší technické riziko → první)

1. `assistant/` v repu: `stt_sidecar.py`, `requirements.txt` (sherpa-onnx,
   numpy), `setup.sh` — venv python3.12 do `~/.config/dmapp/assistant-venv/`,
   stažení int8 modelu do `~/.config/dmapp/models/`.
2. Sidecar: 2× `parec` subprocess → Silero VAD per kanál → parakeet decode →
   NDJSON na stdout. Konfig přes stdin/env (device names, enable/disable kanálů).
3. `src/main/assistant/sidecar.ts` — spawn/lifecycle, parse NDJSON, restart při
   pádu, IPC re-emit.
4. DB migrace: `transcript_segment` (id, session_id, campaign, source, t0, t1,
   text, ts) — samostatná tabulka (segmentů jsou tisíce; neplést do
   `session_event`), navázaná na `session_run`.
5. Renderer tab 🎙 AI ucho: feed s auto-scrollem, mic/sys barevně, timestampy,
   Start/Stop, toggly zdrojů, stav sidecaru/modelu.
6. Settings: cesta k pythonu venv, model dir, zdroje, autostart s session timerem.

**Akceptační test**: český D&D podcast/YouTube → čitelný transcript; současně
mluvit do mic — oba kanály v feedu. **Povinně otestovat i smíšenou řeč**:
čeština prokládaná anglickými D&D termíny (*saving throw*, *initiative*,
*disengage*, názvy kouzel) — reálné sessiony jsou code-switching a parakeet u
krátkých anglických vložek může česky fonetizovat („sejving tró"). Pokud je to
výrazný problém, je to argument pro faster-whisper fallback (Whisper je na
code-switching tradičně odolnější) nebo aspoň pro posílení korekční vrstvy
z fáze 4.

### Fáze 2 — Manuální asistent (rychlá hodnota) — **HOTOVO ✅ (2026-12-10)**

Implementováno a ověřeno end-to-end s reálným LLM (gpt-5-mini):
- `src/main/assistant/prompts.ts` — pure prompt assembly (testovatelné bez electronu):
  transcript window (15 min od nejnovějšího segmentu, cap 7000 znaků), formátování
  `[HH:MM:SS] DM/hráči:`, ground-truth sekce družina/combat/hooky/kanon
- `src/main/assistant/brain.ts` — `generateHint()`: DB kontext + llmAgentChat se
  standardním approval flow + persistence do `assistant_hint` tabulky
  (status new/accepted/dismissed, linkage na session), single-flight busy guard
- UI v 🎙 AI ucho: 5 quick akcí (📖 👹 🧑 ❓ 💡), hint karty s markdown renderem,
  📋 kopírovat / ⤵ do dokumentu / ✕ zahodit, „…přemýšlím" indikátor řízený
  busy push eventy (funguje i pro hotkey-triggered generace — busy eventy se vysílají
  až za busy-guardem, jinak by refused call zhasl indikátor běžící generace)
- hotkey Ctrl+Shift+A = 💡 „porad mi teď" odkudkoliv + přepne na tab

Ověřené výsledky (integrační testy eval4/eval5):
- generace 7.3s, push eventy, persistence, dismiss/accept workflow, busy-guard
  (souběžné volání: jedno busy=YES jedno ok=YES)
- **kvalita obsahu nad očekávání**: LLM z transcriptu testů fáze 1 správně
  pochopilo situaci, identifikovalo ASR zmatení („Pan Marek vs Kapitán Merek"
  jako možná stejné NPC) a aplikovalo pravidla 5e korektně (surprise, advantage)
- DOM test: quick akce renderují, hint karty persistují přes přepínání tabů,
  hotkey end-to-end, markdown render

1. Quick akce v tabu (UX pattern z ChatPanel): 📖 read-aloud návrh · 👹 enemáci
   pro improvizaci · 🧑 NPC quicksheet · ❓ rekapitulace „co se děje".
2. Kontext: posledních N min transcriptu + otevřený dokument/scéna + canon +
   party snapshot + entity jména → existující `llmAgentChat` (rovnou přístup
   k `search_lore`, `add_monster`, `roll_dice`, …).
   **Klíčový princip: strukturovaný stav hry se NEodvozuje z transcriptu — čte
   se přímo z databáze.** Combat tracker zná přesně kolo/iniciativu/HP, party
   tabulka zná stavy postav, loot/hooky/canon jsou ground truth. LLM-inferovaný
   „state JSON" (jak navrhují generické analýzy) je zbytečná vrstva chyb —
   transcript používáme jen pro to, co v DB není: co se skutečně řeklo u stolu,
   improvizace, sliby NPC, jména.
3. Hotkey Ctrl+Shift+A = „porad mi teď" odkudkoliv.
4. Hint karty: 📋 kopírovat / ⤵ do dokumentu / ✕ zahodit.

### Fáze 3 — Kontinuální smyčka + paměť — **HOTOVO ✅ (2026-12-11)**

Implementováno a ověřeno end-to-end s reálným LLM:
- `src/main/assistant/loop.ts` — trigger engine: interval scan jen při novém
  transcriptu + event triggery (otázka '?', combat start/end, změna checklistu —
  vše detekováno diffem cheap stavu, bez LLM). Strict-JSON scan přes plain llmChat
  (bez tools — levné, deterministické), neparsovatelné výstupy se zahazují
- **token budget ověřen živě**: cap 1500 → 2 scany (1881 tok) → tvrdý stop
  „vyčerpán token budget". Default zvýšen na 500k podle měření (~1600 tok/scan
  → 4h session při 75s kadenci ≈ 330k). UI počítadlo v panelu
- **rolling memory ověřena**: kondenzace každých N ticků (memoryTickInterval,
  hidden knob default 10) — strukturované shrnutí lokace/akce/NPC/vláken,
  watermark segmentů, zvládla i označení ASR poškození jména
- **dlouhodobá paměť ověřena v DB**: canon návrh v atomickém formátu
  „podmět — vztah — doplněk" se status=proposed + entity návrh „návrh asistenta",
  dedupe přes foldText proti existujícím faktům/jménům/aliasům — review flow
  zůstává na uživateli, asistent nic nepotvrzuje sám
- **kvalita auto-hintů nad očekávání**: k otázce „co je za dveřmi?" vygeneroval
  readaloud návrh s korektními 5e skilly (Vnímání/Vyšetřování); nezávisle detekoval
  ASR zmatení jména a vyzval DM k ověření s hráči
- recap enrichment: debrief prompt používá session memory jako primární zdroj
- usage audit: tick/memory/manual druhy v assistant_usage (manual mimo budget)

**Vědomě odloženo — DM pauza trigger**: detekce „DM mlčí" z absence transcriptu je
šumová (hráči debatují, házejí, DM poslouchá — všechno jsou legitimní ticha).
Otázka-trigger pokrývá hlavní akční případ „stůl čeká". Pokud v praxi chybí,
implementovat konzervativně (4+ min ticha + aktivní hra) jako opt-in.

1. **Trigger engine** (kombinace, ne nonstop volání):
   - interval scan 60–90 s (jen když přibyl transcript) — tick profil, striktní
     JSON `{hints: [...]}` nebo prázdně;
   - event triggery: otázka v transcriptu, pauza DM-e, start/end combatu,
     odškrtnutí scény;
   - manuální vždy.
2. Token/cost budget per session + počítadlo v UI (tvrdý strop).
3. `session_memory` — rolling summary inkrementálně updatované (~každých 10
   ticků); krátkodobá paměť session.
4. Dlouhodobá paměť přes existující tools: `add_canon_fact` (status proposed —
   review flow zůstává), `upsertEntity` pro nová jména NPC, `add_hook`.
   Jména NPC přežijí v entity systému (aliasy, backlinky).
5. `assistant_hint` tabulka (kind, content, status new/accepted/dismissed,
   session, ts).
6. Debrief recap prompt obohatit o transcript summary → přesnější recap.

### Fáze 4 — Czech D&D korekce + polish — **HOTOVO ✅ (2026-12-11)**

**Stav implementace** (verifikováno integračními testy s reálným ASR):

1. ✅ Entity-aware korekce — `src/main/assistant/correct.ts` (pure) zapojená
   přímo do ingestu segmentů v sidecar.ts. Fold-text fuzzy match tokenů proti
   `entity`+`entity_alias`; nálezy se auto-seedují do tabulky
   `transcript_correction` (auditovatelná, uživatelsky rozšiřitelná/mazatelná
   mapa v panelu 🎙 AI ucho → „🔤 korekce přepisu").
   **Klíčový designový objev z testů**: české skloňování vs. přeslechy —
   inflektované tvary se liší na KONCI slova, přeslechy uprostřed. Prefix-guard
   (rozdíly jen v posledních 1–2 znacích ⇒ necháme být) zabraňuje přepisování
   validních tvarů („do Bělosedla" zůstane). Limity: fuzzy jen pro len≥4,
   lowercase tokeny jen dist≤1, radikální přeslechy („Paj" místo „Kael") řeší
   jen ruční mapa. Náhrada je nominativum — gramatický pád se neohýbá
   (vědomý tradeoff, čitelnost a entity-linkage vítězí).
   Důkaz: „Pan Marek"→„Mirek", „Kapitán Merek"→„Mirek" v uložených segmentech,
   mapa auto-seedla obě varianty.
2. ✅ Echo dedup — mic kopie sys řeči (akustický přeslech reproduktorů) se
   zahazuje při token-overlapu ≥0.6 v časovém okně ±10 s; sys je digitálně
   čistší. Unit-testováno; v reálu aktivní jen při současné aktivitě obou kanálů.
3. ⏸️ Diarizace in-person (pyannote) — nadále záměrně v2.
4. ✅ Packaging — `assistant/setup.sh` reprodukovatelné; health-check
   „Ověřit instalaci sidecaru" v Nastavení (venv/script/model/VAD/parec/
   python-deps, 6/6 zelených v reálné instalaci).
5. ✅ Pravidlové vyhledávání — **infrastruktura už existuje**: `refreshLoreIndex`
   indexuje všechny md v kampani (hloubka 3) do FTS5 a `search_lore` tool je
   dostupný v každém agentním hintu. Stačí mít pravidla/homebrew jako markdown
   v adresáři kampaně. Limite: PDF se neindexuje (dokumentováno, extract zatím
   neimplementován). Pozor na 2014 vs 2024 mix — indexuje se, co je ve složce.
6. ✅ Experiment: detekce herních akcí — opt-in checkbox v Nastavení
   („experiment: detekce herních akcí"), rozšiřuje tick prompt o pravidlové
   poznámky k deklarovaným akcím. Nikdy auto-applied, combat ground truth
   zůstává manuální tracker.

---

### Fáze 4 — původní specifikace (historie)

1. Entity-aware korekce transcriptu: fold-text fuzzy match proti
   `entity`+`entity_alias` (foldText už je v db.ts) + rozšiřitelná mapa
   „mishearing → entita" — ASR manglující vlastní jména je hlavní praktický
   problém.
2. Echo dedup mic/sys (heuristika podobnosti textů).
3. Diarizace in-person (pyannote) — záměrně až v2.
4. Packaging: install script + health-check v Nastavení (python+onnx ~300 MB,
   nebundlovat do AppImage v1).
5. *(převzato z ChatGPT analýzy, upraveno)* **Pravidlové vyhledávání** — index
   DM-ových vlastních pravidlových md/pdf exportů přes **existující FTS5 lore
   infrastrukturu** (žádné ChromaDB/FAISS — žádná nová závislost). Nízká
   priorita: 4B modely znají běžná pravidla 5e obstojně z tréninku a halucinovaná
   citace je horší než žádná; hodnota je hlavně u homebrew/2024 odlišností.
   Pozor na rozlišení 2014 vs 2024 pravidel — indexovat jen to, co stůl hraje.
6. *(převzato, experimentální)* **Detekce herních akcí z transcriptu** — hráč
   řekne „jdu za goblina a útočím mečem" → hint k opportunity attack / předvyplněné
   makro útoku. Vysoké riziko šumu u 4B modelu → jen jako opt-in experiment,
   nikdy auto-applied; combat ground truth zůstává manuální combat tracker.

---

## 5. Rizika a mitigace

| Riziko | Závažnost | Mitigace |
|---|---|---|
| Echo: mic slyší reproduktory → systémový zvuk se transkribuje 2× | vysoká | sluchátka při Discordu (standard) + dedup heuristika; případně pulseaudio echo-cancel |
| Konverzační/hýčkaná čeština má vyšší WER než benchmark | střední | parakeet = nejlepší dostupný; korekční vrstva; transcript = orientace pro DM, ne notářský zápis |
| In-person: 1 mic, 4–6 mluvčích, překryvy | střední | v1 bez diarizace; Discord hraní má diarizaci z kanálů |
| Code-switching: čeština + anglické D&D termíny v jedné větě | střední | povinný akceptační test fáze 1; fallback faster-whisper nebo korekční vrstva |
| Malý lokální LLM: horší česká kreativní próza | střední | hybrid — kreativní úlohy na cloud/deep profil; ticky jen klasifikace+extrakce |
| 13 GB RAM je skutečný bottleneck (ne VRAM) | střední | LLM celý v VRAM, STT int8 na CPU ~1 GB; ne pouštět LM Studio s obrovskými modely paralelně |
| Náklady cloud ticků | nízká | budget cap, tick interval, lokální profil jako default |
| Python 3.12 venv runtime závislost | nízká | setup script + health check; packaging později |
| Privacita transcriptu při sdílení obrazovky | — | tab neukazovat hráčům při share na Discordu (proces je v DM appce = inherently DM-only) |

---

## 5b. Hardware capture auto-healing (2026-12-11, reálná session diagnostika)

První reálné použití odhalilo, že mic přepis halucinuje do polštiny/ruštiny/angličtiny.
Root cause nebyl v ASR ale ve třech vrstvách capture stacku na laptopu
(ALC287 codec, PipeWire/WirePlumber):

1. **Rozbitý codec capture mux**: ALSA `Capture Source` má na tomto stroji 3 vstupy;
   default `[0] Internal Mic` je floating/nespojený vstup vracející railnutý DC šum
   (RMS 0.9 i v tichu). Skutečný mic je `[1] Internal Mic 1`. Z railnutého šumu
   multilingual ASR nutně halucinuje — odsud polské/ruské/anglické „přepisy".
2. **WirePlumber mux reset**: pipewire si mixer control cacheuje a při aktivaci
   zařízení (i reaktivně na cizí zápis) mux přepisuje zpět na `[0]`. Jednorázový
   amixer zápis proto nestačí — sidecar heal loop re-aplikuje opravu každé 4 s
   po celou dobu capture. Empiricky capture zůstává čistý i přes probíhající
   válku o mux (routing se zřejmě fixuje při otevření streamu).
3. **PipeWire source mute**: wireplumber persistuje mute stav a restoruje ho
   při každé aktivaci — capture pak dodává čisté nuly. Sidecar zruší mute
   v první minutě capture (explicitní „Poslouchat" = consent k mic).

Implementováno v `stt_sidecar.py`:
- `fix_broken_mic_mux()` + `mic_mux_heal_loop()` — detekce ALC287-style muxů,
  výběr fungujícího internal-mic itemu, kontinuální re-aplikace + unmute
- capture watchdog — per-source signal health (zero-ratio, rail-ratio, DC offset),
  po 3 po sobě jdoucích špatných čteních emituje `warn` → UI žlutý warning panel
- `looksLikeNonCzechGarbage()` v korekční vrstvě — mic segmenty s cyrilicí,
  polskou diakritikou/markery (`w` jako samostatné slovo, `-acja` koncovka) se zahazují;
  angličtina prochází (legitimní code-switching)

Ověřeno end-to-end: broken stav (mux=0 + mute=yes) → sidecar sám opraví → český
přepis blízký referenci; šumová scéna (youtube-style noise bed) bez language-flipu.
Známý limit: první ~sekundy capture můžou být degradované, než heal vyhraje aktivaci.

---

## 6. Poznámky

- Canary-1b-v2 má lepší český WER (8.6 %) než parakeet, ale je 1.5× větší,
  pomalejší a bez hotového lehkého ONNX runtime → zatím ne, sledovat.
- NeMo cache-aware streaming existuje, ale tahá PyTorch+NeMo (několik GB
  závislostí) — nepřiměřené pro zisk oproti VAD pseudo-streamingu.
- Whisper `initial_prompt` zatížení slovníku: pokud se ukáže, že parakeet
  systematicaly ničí stejná jména a fuzzy korekce nestačí, faster-whisper turbo
  na GPU je plan B se zabudovaným mechanismem.

---

## 7. Review externí ChatGPT analýzy (2026-12-10)

Nezávislá analýza z ChatGPT byla roztříděna — analýza neznala kontext DMApp,
takže část návrhů duplikuje nebo odporuje existující architektuře.

### Převzato do plánu

- **Rozdělení ASR a LLM do dvou nezávislých subsystémů** — potvrzuje naši
  architekturu (už v plánu).
- **Otázka jazykového mixu** — česko-anglický code-switching jako povinný
  akceptační test fáze 1 + nový řádek v rizicích.
- **Pravidlové vyhledávání** — převzato ve zmenšené formě do fáze 4: FTS5 lore
  infra místo ChromaDB/FAISS, nízká priorita.
- **Detekce herních akcí z transcriptu** — převzato jako opt-in experiment do
  fáze 4 (nikdy auto-applied).

### Zamítnuto / nekontextuální

- **Whisper Small jako „doporučení pro začátek"** — objektivně špatná rada pro
  češtinu: naměřený WER 37–40 % (FLEURS). ChatGPT podlehl popularity heuristice;
  jeho tabulka sloupec „Čeština: Ano" nerozlišuje kvalitu, což je přesně ta
  past. Parakeet má 12 % při vyšší rychlosti.
- **„ASR a LLM nenechávej současně alokovat maximum VRAM"** — problém, který
  v naší architektuře neexistuje: parakeet int8 běží na CPU (13–25× RT),
  celé VRAM je volné pro LLM. Rada řeší důsledek špatného STT rozhodnutí.
- **LLM-inferovaný strukturovaný stav kampaně (JSON s initiative/HP/round)** —
  fundamentálně slabší než to, co DMApp už má: combat tracker, party tabulku,
  loot/hooky v SQLite jako ground truth. Stav se čte z DB, neodvozuje z řeči.
- **Stack FastAPI + WebSocket + React frontend** — DMApp už JE Electron+React
  appka s IPC a SQLite; samostatný webserver je redundantní vrstva. Náš stdio
  NDJSON sidecar je jednodušší (žádné porty ani WS server).
- **Speaker identification jako core feature** — u in-person hraní na jednom
  micu je to best-effort pyannote závislost; pro Discord hraní máme diarizaci
  zdarma z kanálů. Zůstává v2, jak plánováno.
- **LLM analýza „po několika sekundách"** — příliš časté; náš trigger engine
  (60–90 s interval + eventy + manuálně) je levnější a méně hlučný.
- **Qwen3 4B jako výchozí LLM** — rozumná volba, ale zastaralá data: český
  benchmark (lokalniai.github.io) ukazuje lepší češtinu u gemma-4-e2b / qwen3.5-4b.
  Rozhodnutí sebereferenčně empiricky ve fázi 3.
