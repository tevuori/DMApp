#!/usr/bin/env python3
"""One-off import of the 2026-12-11 character-sheet PDFs into DMApp's live DB."""
from __future__ import annotations

import json
import shutil
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

DB = Path.home() / '.config' / 'dmapp' / 'dmapp.db'
CAMPAIGN = 'c4'
IMPORT_DATE = '2026-12-11'

# Notes on interpretation:
# - The Current HP box is blank in all five PDFs, so hp is kept at full max HP.
# - The user confirmed canonical DB spelling "Elquius Fohrland" although the PDF says "Elquist".
# - Additional Equipment repetitions of rows already present in the main Equipment table
#   are treated as export/display duplication, not as a second copy. Repeated rows inside
#   the main Equipment table are aggregated because the sheet's carried-weight totals
#   confirm that they count separately.

def attack(name, hit, damage, notes=''):
    return {'name': name, 'hit': hit, 'damage': damage, 'notes': notes}

def item(name, note, attuned=False):
    return {'item': name, 'note': note, 'attuned': attuned}

CHARACTERS = [
    {
        'db_name': 'Fenlathas',
        'player': 'Vilém',
        'class_name': 'High Elf Fighter',
        'level': 3,
        'ac': 18,
        'max_hp': 22,
        'hp': 22,
        'perc_bonus': 1,
        'ins_bonus': -1,
        'inv_bonus': 0,
        'languages': 'Common, Elvish, Gnomish',
        'notes': 'Aktualizováno z D&D Beyond PDF 11. 12. 2026. High Elf Fighter (Champion), Soldier; Archery, Second Wind, Action Surge, Improved Critical.',
        'dex_mod': 4,
        'data': {
            'source': {'file': 'Fenlatas.pdf', 'path': '/home/tevuori/Downloads/Fenlatas.pdf', 'importedAt': IMPORT_DATE, 'sheetCharacterName': 'Fenlathas', 'sheetPlayerName': 'Wiliams12', 'currentHpField': 'blank'},
            'species': 'Elf', 'lineage': 'High Elf', 'background': 'Soldier', 'subclass': 'Champion',
            'abilities': {'STR': 15, 'DEX': 19, 'CON': 11, 'INT': 10, 'WIS': 9, 'CHA': 17},
            'proficiencyBonus': 2, 'initiative': 4, 'speed': {'walking': 30}, 'hitDice': '3d10',
            'savingThrows': {'STR': 4, 'DEX': 4, 'CON': 2, 'INT': 0, 'WIS': -1, 'CHA': 3},
            'passive': {'perception': 11, 'insight': 9, 'investigation': 10},
            'senses': ['Darkvision 60 ft.'],
            'defenses': ['Immunity to magical sleep', 'Advantage on saves to avoid/end Charmed'],
            'attacks': [
                attack('Battleaxe', '+4', '1d8+2 Slashing', 'Martial, Versatile, Topple'),
                attack('Dagger', '+6', '1d4+4 Piercing', 'Simple, Finesse, Light, Thrown, Nick, Range (20/60)'),
                attack('Shortbow', '+8', '1d6+4 Piercing', 'Simple, Ammunition, Range, Two-Handed, Vex, Range (80/320)'),
                attack('Shortsword', '+6', '1d6+4 Piercing', 'Martial, Finesse, Light, Vex'),
                attack('Unarmed Strike', '+4', '3 Bludgeoning'),
            ],
            'features': ['Fighting Style: Archery', 'Second Wind', 'Weapon Mastery', 'Action Surge', 'Tactical Mind', 'Improved Critical', 'Savage Attacker', 'Fey Ancestry', 'Keen Senses', 'Trance'],
            'spellcasting': {'ability': 'CHA', 'source': 'High Elf lineage', 'cantrips': ['Elementalism'], 'level1': ['Detect Magic']},
            'currency': {'cp': 0, 'sp': 0, 'ep': 0, 'gp': 26, 'pp': 0},
            'inventoryNote': 'pc_item rows imported from sheet; repeated main-table rows aggregated.'
        },
        'items': [
            item('Mince', '26 gp'),
            item('Shield', '1× · 6 lb'),
            item('Chain Mail', '1× · 55 lb'),
            item('contract for information about a mythical bow - worth 50G', '2× · váha neuvedena'),
            item('Dagger', '1× · 1 lb'),
            item('Shortbow', '7× · 14 lb celkem'),
            item('Battleaxe', '1× · 4 lb'),
            item('Shortsword', '2× · 4 lb celkem'),
            item('Arrows', '78× · 3.9 lb celkem'),
        ],
    },
    {
        'db_name': 'Maka',
        'player': 'Napoleón',
        'class_name': 'Human Druid',
        'level': 3,
        'ac': 15,
        'max_hp': 21,
        'hp': 21,
        'perc_bonus': 3,
        'ins_bonus': 5,
        'inv_bonus': 1,
        'languages': 'Common, Common Sign Language, Druidic, Elvish',
        'notes': 'Aktualizováno z D&D Beyond PDF 11. 12. 2026. Human Druid (Circle of the Land — Arid), Acolyte; Alert, Magic Initiate (Cleric), Wild Shape, Wild Companion.',
        'dex_mod': 2,
        'data': {
            'source': {'file': 'Maka.pdf', 'path': '/home/tevuori/Downloads/Maka.pdf', 'importedAt': IMPORT_DATE, 'sheetCharacterName': 'Maka', 'sheetPlayerName': 'Makaaa', 'currentHpField': 'blank'},
            'species': 'Human', 'background': 'Acolyte', 'subclass': 'Circle of the Land (Arid Land)',
            'abilities': {'STR': 8, 'DEX': 14, 'CON': 13, 'INT': 13, 'WIS': 17, 'CHA': 10},
            'proficiencyBonus': 2, 'initiative': 4, 'speed': {'walking': 30}, 'hitDice': '3d8',
            'savingThrows': {'STR': -1, 'DEX': 2, 'CON': 1, 'INT': 3, 'WIS': 5, 'CHA': 0},
            'passive': {'perception': 13, 'insight': 15, 'investigation': 11},
            'attacks': [
                attack('Staff', '+1', '1d6-1 Bludgeoning', 'Simple, Versatile, Topple'),
                attack('Produce Flame', '+5', '1d8 Fire', 'D: 10m, V/S'),
                attack('Shillelagh', '+5', '1d8+3 Bludgeoning', 'D: 1m, V/S/M'),
                attack('Fire Bolt', '+5', '1d10 Fire', 'V/S'),
                attack('Unarmed Strike', '+1', '0 Bludgeoning'),
            ],
            'features': ['Primal Order: Warden', 'Wild Shape', 'Wild Companion', 'Circle of the Land Spells', 'Land’s Aid', 'Alert', 'Magic Initiate (Cleric)', 'Resourceful', 'Skillful'],
            'spellcasting': {
                'ability': 'WIS', 'saveDC': 13, 'attackBonus': '+5', 'slots': {'1': 4, '2': 2},
                'cantrips': ['Shillelagh', 'Produce Flame', 'Guidance', 'Thaumaturgy', 'Fire Bolt'],
                'alwaysPrepared': ['Speak with Animals'],
                'spellListNote': 'PDF lists the available/printed Druid spell list on spell pages; prepared-state checkboxes are not machine-readable enough to treat as authoritative.'
            },
            'currency': {'cp': 0, 'sp': 0, 'ep': 0, 'gp': 168, 'pp': 0},
            'inventoryNote': 'pc_item rows imported from sheet; repeated main-table rows aggregated.'
        },
        'items': [
            item('Mince', '168 gp'),
            item('Shield', '1× · 6 lb'),
            item('Scimitar', '1× · 3 lb'),
            item('Leather', '1× · 10 lb'),
            item('Oil', '2× · 2 lb celkem'),
            item('Sickle', '1× · 2 lb'),
            item('Rations', '10× · 20 lb celkem'),
            item('Parchment', '10× · váha neuvedena'),
            item('Rope', '1× · 5 lb'),
            item('Backpack', '1× · 5 lb'),
            item('Bedroll', '1× · 7 lb'),
            item("Calligrapher's Supplies", '1× · 5 lb'),
            item('Tinderbox', '1× · 1 lb'),
            item('Robe', '1× · 4 lb'),
            item('Torch', '10× · 10 lb celkem'),
            item('Book', '1× · 5 lb'),
            item('Waterskin', '1× · 5 lb'),
            item('Herbalism Kit', '1× · 3 lb'),
            item('Goblins usi', '16× · váha neuvedena'),
            item('Holy Symbol', '1× · váha neuvedena'),
            item('Staff', '1× · 4 lb'),
            item('Potion of Healing', '1× · 0.5 lb'),
            item('Shortbow', '2× · 4 lb celkem'),
        ],
    },
    {
        'db_name': 'Kade',
        'player': 'Lukáš',
        'class_name': 'Gnome Paladin',
        'level': 3,
        'ac': 20,
        'max_hp': 28,
        'hp': 28,
        'perc_bonus': 0,
        'ins_bonus': 0,
        'inv_bonus': -1,
        'languages': 'Common, Elvish, Gnomish',
        'notes': 'Aktualizováno z D&D Beyond PDF 11. 12. 2026. Gnome Paladin (Oath of Devotion), Soldier; Defense, Lay on Hands 15 HP/LR, Sacred Weapon, Savage Attacker.',
        'dex_mod': -1,
        'data': {
            'source': {'file': 'Kade.pdf', 'path': '/home/tevuori/Downloads/Kade.pdf', 'importedAt': IMPORT_DATE, 'sheetCharacterName': 'Kade', 'sheetPlayerName': 'PytelFucker', 'currentHpField': 'blank'},
            'species': 'Gnome', 'background': 'Soldier', 'subclass': 'Oath of Devotion',
            'abilities': {'STR': 17, 'DEX': 8, 'CON': 15, 'INT': 8, 'WIS': 10, 'CHA': 15},
            'proficiencyBonus': 2, 'initiative': -1, 'speed': {'walking': 30}, 'hitDice': '3d10',
            'savingThrows': {'STR': 3, 'DEX': -1, 'CON': 2, 'INT': -1, 'WIS': 2, 'CHA': 4},
            'passive': {'perception': 10, 'insight': 10, 'investigation': 9},
            'senses': ['Darkvision 60 ft.'],
            'defenses': ['Advantage on INT/WIS/CHA saves (Gnomish Cunning)'],
            'attacks': [
                attack('Longsword', '+5', '1d8+3 Slashing', 'Martial, Versatile, Sap'),
                attack('Unarmed Strike', '+5', '4 Bludgeoning'),
            ],
            'features': ['Lay on Hands: 15 HP/LR', 'Paladin’s Smite', 'Channel Divinity', 'Sacred Weapon', 'Fighting Style: Defense', 'Weapon Mastery', 'Savage Attacker', 'Gnomish Cunning'],
            'spellcasting': {
                'ability': 'CHA', 'saveDC': 12, 'attackBonus': '+4', 'slots': {'1': 3},
                'alwaysPrepared': ['Protection from Evil and Good', 'Shield of Faith', 'Divine Smite'],
                'listedSpells': ['Shield of Faith', 'Cure Wounds', 'Bless', 'Protection from Evil and Good', 'Divine Smite']
            },
            'currency': {'cp': 40, 'sp': 5, 'ep': 5, 'gp': 302, 'pp': 0},
            'inventoryNote': 'pc_item rows imported from sheet; Additional Equipment repetitions deduplicated, repeated main-table rows aggregated.'
        },
        'items': [
            item('Mince', '40 cp · 5 sp · 5 ep · 302 gp'),
            item('Shield, +1', '1× · 6 lb'),
            item('Greatsword', '1× · 6 lb'),
            item('Chain Mail', '1× · 55 lb'),
            item('Oil', '9× · 9 lb celkem'),
            item('Orichalcum', '1× · 1 lb'),
            item('Rations', '7× · 14 lb celkem'),
            item('Longsword', '1× · 3 lb'),
            item('Robe', '1× · 4 lb'),
            item('Backpack', '1× · 5 lb'),
            item('Shovel', '1× · 5 lb'),
            item('Emblem', '1× · váha neuvedena'),
            item('Blanket', '1× · 3 lb'),
            item('Black Lamp', '2× · váha neuvedena'),
            item('Tinderbox', '1× · 2 lb'),
            item('ervená muchomurka', '6× · váha neuvedena'),
            item('Lamp', '1× · 1 lb'),
            item('Playboy kcd edice', '2× · váha neuvedena'),
            item('Holy Water', '1× · 1 lb'),
            item('Cheese quarter of cheese', '3× · váha neuvedena'),
            item('Truth Serum', '0× · váha neuvedena'),
            item('Animal fat', '4× · 4 lb celkem'),
            item('High end pickaxe', '1× · 10 lb'),
            item('Myythril', '1× · 1 lb'),
            item('Dagger', '1× · 1 lb'),
            item('Javelin', '5× · 10 lb celkem'),
        ],
    },
    {
        'db_name': 'Elquius Fohrland',
        'player': 'Marco',
        'class_name': 'Wood Elf Monk',
        'level': 3,
        'ac': 15,
        'max_hp': 24,
        'hp': 24,
        'perc_bonus': 5,
        'ins_bonus': 3,
        'inv_bonus': 0,
        'languages': 'Common, Draconic, Elvish',
        'notes': 'Aktualizováno z D&D Beyond PDF 11. 12. 2026. Wood Elf Monk (Way of the Cobalt Soul), Sage; Extract Aspects, Unarmored Movement, Magic Initiate (Wizard). V PDF je „Elquist Fohrland“.',
        'dex_mod': 2,
        'data': {
            'source': {'file': 'Elquist.pdf', 'path': '/home/tevuori/Downloads/Elquist.pdf', 'importedAt': IMPORT_DATE, 'sheetCharacterName': 'Elquist Fohrland', 'canonicalCharacterName': 'Elquius Fohrland', 'sheetPlayerName': 'HerquisMornon', 'currentHpField': 'blank'},
            'species': 'Elf', 'lineage': 'Wood Elf', 'background': 'Sage', 'subclass': 'Way of the Cobalt Soul',
            'abilities': {'STR': 12, 'DEX': 15, 'CON': 14, 'INT': 10, 'WIS': 16, 'CHA': 8},
            'proficiencyBonus': 2, 'initiative': 2, 'speed': {'walking': 45}, 'hitDice': '3d8',
            'savingThrows': {'STR': 3, 'DEX': 4, 'CON': 2, 'INT': 0, 'WIS': 3, 'CHA': -1},
            'passive': {'perception': 15, 'insight': 13, 'investigation': 10},
            'senses': ['Darkvision 60 ft.'],
            'defenses': ['Immunity to magical sleep', 'Advantage on saves to avoid/end Charmed'],
            'attacks': [
                attack('Crossbow, Heavy', '+2', '1d10+2 Piercing', 'Martial, Ammunition, Heavy, Loading, Range, Two-Handed, Push, Range (100/400)'),
                attack('Crossbow, Light', '+4', '1d8+2 Piercing', 'Simple, Ammunition, Loading, Range, Two-Handed, Slow, Range (80/320)'),
                attack('Dagger', '+4', '1d6+2 Piercing', 'Simple, Finesse, Light, Thrown, Nick, Range (20/60)'),
                attack('Longbow', '+2', '1d8+2 Piercing', 'Martial, Ammunition, Heavy, Range, Two-Handed, Slow, Range (150/600)'),
                attack('Quarterstaff', '+4', '1d6+2 Bludgeoning', 'Simple, Versatile, Topple'),
                attack('Poison Spray', '+5', '1d12 Poison', 'V/S'),
            ],
            'unarmedStrikeNote': 'Monk Martial Arts: unarmed strike uses Dexterity and Martial Arts die; not printed among weapon rows.',
            'features': ['Martial Arts', 'Monk’s Focus: 3 points', 'Unarmored Defense', 'Unarmored Movement', 'Uncanny Metabolism', 'Deflect Attacks', 'Extract Aspects', 'Magic Initiate (Wizard)', 'Fey Ancestry', 'Keen Senses', 'Trance'],
            'spellcasting': {
                'ability': 'WIS', 'saveDC': 13, 'attackBonus': '+5',
                'cantrips': ['Light', 'Poison Spray', 'Druidcraft'],
                'level1': ['Magic Missile', 'Longstrider'],
                'sources': ['Magic Initiate (Wizard)', 'Wood Elf lineage']
            },
            'currency': {'cp': 0, 'sp': 3, 'ep': 0, 'gp': 138, 'pp': 0},
            'inventoryNote': 'pc_item rows imported from sheet; Additional Equipment repetitions deduplicated, repeated main-table rows aggregated.'
        },
        'items': [
            item('Mince', '3 sp · 138 gp'),
            item('Potion of Healing', '1× · 0.5 lb'),
            item('Bagpipes', '1× · 6 lb'),
            item('Mithril', '1× · 1 lb'),
            item('Robe', '1× · 4 lb'),
            item('Dagger', '5× · 5 lb celkem'),
            item('Book', '1× · 5 lb'),
            item('Dluh pripsán korune, vyplati mi koruna', '1× · váha neuvedena'),
            item('Elemental', '1× · 1 lb'),
            item('Quarterstaff', '1× · 4 lb'),
            item('Spear', '1× · 3 lb'),
            item('Crossbow, Light', '1× · 5 lb'),
            item('Shortbow', '2× · 4 lb celkem'),
            item('Scimitar', '1× · 3 lb'),
            item('Crossbow, Heavy', '1× · 18 lb'),
            item('Oil', '2× · 2 lb celkem'),
            item('Longbow', '1× · 2 lb'),
            item('Rations', '10× · 20 lb celkem'),
            item('Parchment', '7× · váha neuvedena'),
            item("Alchemist's Supplies", '1× · 8 lb'),
            item('Backpack', '1× · 5 lb'),
            item("Calligrapher's Supplies", '1× · 5 lb'),
            item('Rope', '1× · 5 lb'),
            item('Bedroll', '1× · 7 lb'),
            item('Tinderbox', '1× · 1 lb'),
            item('Torch', '10× · 10 lb celkem'),
            item('Waterskin', '1× · 5 lb'),
        ],
    },
    {
        'db_name': 'Ikki Peeky',
        'player': 'Štěpán',
        'class_name': 'Fairy Rogue',
        'level': 3,
        'ac': 16,
        'max_hp': 24,
        'hp': 24,
        'perc_bonus': 5,
        'ins_bonus': 1,
        'inv_bonus': 3,
        'languages': 'Thieves’ Cant, Undercommon',
        'notes': 'Aktualizováno z D&D Beyond PDF 11. 12. 2026. Fairy Rogue, Criminal/Spy; Sneak Attack 2d6, Cunning Action, Steady Aim, Mage Hand Legerdemain.',
        'dex_mod': 4,
        'data': {
            'source': {'file': 'Ikky Peeky.pdf', 'path': '/home/tevuori/Downloads/Ikky Peeky.pdf', 'importedAt': IMPORT_DATE, 'sheetCharacterName': 'Ikki Peeky', 'sheetPlayerName': 'KysMys', 'currentHpField': 'blank'},
            'species': 'Fairy', 'background': 'Criminal / Spy', 'subclass': 'Arcane Trickster', 'sheetSubclassLabel': 'Arcane Rouge',
            'abilities': {'STR': 9, 'DEX': 19, 'CON': 14, 'INT': 16, 'WIS': 12, 'CHA': 12},
            'proficiencyBonus': 2, 'initiative': 4, 'speed': {'walking': 30, 'flying': 30}, 'hitDice': '3d8',
            'savingThrows': {'STR': -1, 'DEX': 6, 'CON': 2, 'INT': 5, 'WIS': 1, 'CHA': 1},
            'passive': {'perception': 15, 'insight': 11, 'investigation': 13},
            'attacks': [
                attack('Dagger', '+6', '1d4+4 Piercing', 'Simple, Finesse, Light, Thrown, Nick, Range (20/60)'),
                attack('Rapier', '+6', '1d8+4 Piercing', 'Martial, Finesse, Vex'),
                attack('Shortbow', '+6', '1d6+4 Piercing', 'Simple, Ammunition, Range, Two-Handed, Vex, Range (80/320)'),
                attack('Unarmed Strike', '+1', '0 Bludgeoning'),
            ],
            'features': ['Expertise', 'Sneak Attack 2d6', 'Thieves’ Cant', 'Weapon Mastery', 'Cunning Action', 'Steady Aim', 'Mage Hand Legerdemain', 'Fairy Magic', 'Fairy flight'],
            'spellcasting': {
                'ability': 'INT', 'saveDC': 13, 'attackBonus': '+5', 'slots': {'1': 2},
                'cantrips': ['Mage Hand', 'Booming blade', 'Light'],
                'level1': ['Find Familiar', 'Silent Image', 'Silvery barbs'],
                'alwaysPrepared': ['Faerie Fire']
            },
            'currency': {'cp': 0, 'sp': 5, 'ep': 0, 'gp': 56, 'pp': 0},
            'inventoryNote': 'pc_item rows imported from sheet; Additional Equipment repetitions deduplicated, repeated main-table rows aggregated.'
        },
        'items': [
            item('Mince', '5 sp · 56 gp'),
            item('Studded Leather', '1× · 13 lb'),
            item('Candle', '5× · váha neuvedena'),
            item('Leather', '1× · 10 lb'),
            item('Crowbar', '2× · 10 lb celkem'),
            item('Dagger', '2× · 2 lb celkem'),
            item('Hammer', '1× · 3 lb'),
            item('Lantern, Hooded', '1× · 2 lb'),
            item('Shortbow', '1× · 2 lb'),
            item('Oil (flask)', '2× · 2 lb celkem'),
            item('Arrows', '20× · 1 lb celkem'),
            item('Piton', '10× · 2.5 lb celkem'),
            item('Backpack', '1× · 5 lb'),
            item('Poison, Basic (vial)', '1× · váha neuvedena'),
            item('Clothes, Common', '1× · 3 lb'),
            item('Rations (1 day)', '5× · 10 lb celkem'),
            item('Rope, Hempen (50 feet)', '1× · 10 lb'),
            item("Poisoner's Kit", '0× · váha neuvedena'),
            item('Tinderbox', '1× · 1 lb'),
            item("Thieves' Tools", '1× · 1 lb'),
            item('Waterskin', '1× · 5 lb'),
            item('Potent sleep potion', '1× · váha neuvedena'),
            item('Rapier', '1× · 2 lb'),
            item('Ball Bearings (bag of 1,000)', '1,000× · 2 lb celkem'),
            item('Bell', '1× · váha neuvedena'),
            item('String', '10× · váha neuvedena'),
        ],
    },
]


def backup_database() -> Path:
    backup_dir = DB.parent / 'backups'
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    dest = backup_dir / f'dmapp-before-character-pdf-import-{stamp}.db'
    src = sqlite3.connect(DB)
    dst = sqlite3.connect(dest)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    return dest


def connect():
    con = sqlite3.connect(DB, timeout=15)
    con.row_factory = sqlite3.Row
    return con


def main() -> int:
    apply = '--apply' in sys.argv
    con = connect()
    missing = []
    rows = {}
    for ch in CHARACTERS:
        row = con.execute(
            "SELECT * FROM pc WHERE campaign=? AND name=?", (CAMPAIGN, ch['db_name'])
        ).fetchone()
        if row is None:
            missing.append(ch['db_name'])
        else:
            rows[ch['db_name']] = row
    if missing:
        print('ERROR: missing pc rows:', ', '.join(missing))
        return 2

    print(f'Dry-run: {not apply}')
    for ch in CHARACTERS:
        row = rows[ch['db_name']]
        print(f"\n{ch['db_name']} (id {row['id']})")
        for key, col in [
            ('player','player'), ('class_name','class_name'), ('level','level'), ('ac','ac'),
            ('max_hp','max_hp'), ('hp','hp'), ('perc_bonus','perc_bonus'), ('ins_bonus','ins_bonus'),
            ('inv_bonus','inv_bonus'), ('languages','languages'), ('dex_mod','dex_mod')
        ]:
            old = row[col] if col in row.keys() else '<missing>'
            new = ch[key]
            marker = '=' if old == new else '→'
            print(f'  {col}: {old!r} {marker} {new!r}')
        print(f"  items to insert: {len(ch['items'])}")
    if not apply:
        print('\nRun with --apply to write these changes.')
        return 0

    backup = backup_database()
    print(f'\nBackup written: {backup}')

    with con:
        total_deleted = 0
        for ch in CHARACTERS:
            pc_id = rows[ch['db_name']]['id']
            data_json = json.dumps(ch['data'], ensure_ascii=False, separators=(',', ':'))
            con.execute(
                '''UPDATE pc SET player=?, class_name=?, level=?, ac=?, max_hp=?, hp=?,
                   perc_bonus=?, ins_bonus=?, inv_bonus=?, languages=?, conditions='[]',
                   notes=?, dex_mod=?, data_json=?
                   WHERE id=?''',
                (
                    ch['player'], ch['class_name'], ch['level'], ch['ac'], ch['max_hp'], ch['hp'],
                    ch['perc_bonus'], ch['ins_bonus'], ch['inv_bonus'], ch['languages'],
                    ch['notes'], ch['dex_mod'], data_json, pc_id,
                ),
            )
            cur = con.execute('DELETE FROM pc_item WHERE pc_id=?', (pc_id,))
            total_deleted += cur.rowcount if cur.rowcount != -1 else 0
            con.executemany(
                'INSERT INTO pc_item (pc_id, item, attuned, note) VALUES (?, ?, ?, ?)',
                [(pc_id, it['item'], 1 if it['attuned'] else 0, it['note']) for it in ch['items']],
            )
        print(f'Updated {len(CHARACTERS)} pcs; deleted {total_deleted} old item rows; inserted {sum(len(c["items"]) for c in CHARACTERS)} item rows.')
    return 0

if __name__ == '__main__':
    raise SystemExit(main())
