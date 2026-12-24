interface Props {
  onClose: () => void
}

interface ShortcutGroup {
  title: string
  items: [string, string][]
}

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Globální zkratky',
    items: [
      ['Ctrl+K', 'command paleta — soubory, scény, NPC, monstra, akce a hody'],
      ['Ctrl+Shift+K', 'rychlý hod 1d20'],
      ['Ctrl+Shift+R', 'rychlý hod 1d20 — dev alias'],
      ['Ctrl+Shift+N', 'přejít na další scénu v dokumentu'],
      ['Ctrl+Shift+J', 'zaměřit poznámku live session logu (pokud session běží)'],
      ['Ctrl+Shift+P', 'zapnout/vypnout zvýraznění read-aloud'],
      ['Ctrl+Shift+S', 'skrýt/zobrazit spoilery a DM-only sekce'],
      ['Ctrl+Shift+A', 'AI asistent — „porad mi teď" (generuje hint do 🎙 AI ucha)'],
      ['Ctrl+Shift+L', 'nová nálepka (sticky note) nad dokumentem'],
      ['/', 'zaměřit poznámku běžící session (mimo textová pole)'],
      ['F1 nebo Ctrl+/', 'otevřít/zavřít tuto nápovědu'],
      ['Esc', 'zavřít nápovědu nebo command paletu']
    ]
  },
  {
    title: 'Command paleta',
    items: [
      ['↑ / ↓', 'pohyb ve výsledcích'],
      ['Enter', 'otevřít soubor nebo spustit akci'],
      ['Esc', 'zavřít paletu']
    ]
  },
  {
    title: 'Kontextové zkratky',
    items: [
      ['Enter', 'odeslat zprávu v AI chatu (Shift+Enter = nový řádek)'],
      ['Enter', 'potvrdit aktivní formulářové pole (hledání, vlastní hod, poznámka…)'],
      ['Esc', 'v poli poznámky nejdřív vymaže text, potom pole opustí']
    ]
  }
]

export function ShortcutsHelp({ onClose }: Props): React.JSX.Element {
  return (
    <div className="palette-backdrop" onClick={onClose}>
      <div className="shortcuts-help" onClick={(e) => e.stopPropagation()}>
        <div className="shortcuts-head">
          <div>
            <h3>Klávesové zkratky</h3>
            <p className="muted small">Na macOS použij ⌘ místo Ctrl.</p>
          </div>
          <button type="button" className="ghost icon-button" onClick={onClose} aria-label="Zavřít nápovědu">✕</button>
        </div>
        <div className="shortcut-groups">
          {SHORTCUT_GROUPS.map((group) => (
            <section className="shortcut-group" key={group.title}>
              <h4>{group.title}</h4>
              {group.items.map(([keys, label]) => (
                <div className="shortcut-row" key={keys}>
                  <kbd>{keys}</kbd>
                  <span>{label}</span>
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
