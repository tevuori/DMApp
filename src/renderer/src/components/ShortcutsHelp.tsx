interface Props {
  onClose: () => void
}

const SHORTCUTS: [string, string][] = [
  ['Ctrl+K', 'Command palette — soubory, scény, NPC, monstra, akce a hody'],
  ['Ctrl+Shift+K', 'Rychlý hod 1d20'],
  ['Ctrl+Shift+N', 'Přejít na další scénu v dokumentu'],
  ['Ctrl+Shift+J', 'Zaměřit pole poznámky live session logu'],
  ['Ctrl+Shift+P', 'Zapnout/vypnout zvýraznění read-aloud'],
  ['Ctrl+Shift+S', 'Skrýt/zobrazit spoilery a DM-only sekce'],
  ['/', 'Zaměřit poznámku (v session tabu)'],
  ['Ctrl+/ nebo F1', 'Tato nápověda']
]

export function ShortcutsHelp({ onClose }: Props): React.JSX.Element {
  return (
    <div className="palette-backdrop" onClick={onClose}>
      <div className="shortcuts-help" onClick={(e) => e.stopPropagation()}>
        <div className="shortcuts-head">
          <h3>Klávesové zkratky pro stůl</h3>
          <button className="ghost" onClick={onClose}>✕</button>
        </div>
        {SHORTCUTS.map(([keys, label]) => (
          <div className="shortcut-row" key={keys}>
            <kbd>{keys}</kbd>
            <span>{label}</span>
          </div>
        ))}
        <p className="muted small">Zkratky fungují globálně v appce, i když pravý panel zrovna není vidět.</p>
      </div>
    </div>
  )
}
