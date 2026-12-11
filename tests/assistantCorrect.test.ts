import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildEntityIndex,
  correctTranscriptText,
  editDistance,
  isEchoDuplicate,
  looksLikeNonCzechGarbage
} from '../src/main/assistant/correct.js'

function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim()
}

const entities = buildEntityIndex(
  [
    { name: 'Kapitán Mirek', aliases: ['Mirek'] },
    { name: 'Bělosedlo', aliases: [] },
    { name: 'Kael', aliases: ['Kaelen'] }
  ],
  fold
)

function correct(text: string, map: { mishearingFold: string; canonical: string }[] = []) {
  return correctTranscriptText(text, entities, map, fold)
}

test('editDistance basics', () => {
  assert.equal(editDistance('marek', 'mirek'), 1)
  assert.equal(editDistance('belosedlo', 'belosedlo'), 0)
  assert.equal(editDistance('abc', 'xyz'), 3)
})

test('corrects the classic mishearing "Pan Marek" → "Pan Mirek"', () => {
  const r = correct('Pan Marek nám slíbil 50 zlatých.')
  assert.equal(r.text, 'Pan Mirek nám slíbil 50 zlatých.')
  assert.equal(r.hits.length, 1)
  assert.equal(r.hits[0].entity, 'Kapitán Mirek')
  assert.equal(r.hits[0].fromMap, false)
})

test('lowercase nominative mishearing is corrected, lowercase preserved', () => {
  const r = correct('mluvil jsem s marek včera')
  assert.equal(r.text, 'mluvil jsem s mirek včera')
  assert.equal(r.hits.length, 1)
})

test('does not correct exact variants (already correct)', () => {
  const r = correct('Kapitán Mirek přišel do Bělosedla.')
  assert.equal(r.text, 'Kapitán Mirek přišel do Bělosedla.')
  assert.equal(r.hits.length, 0)
})

test('does not mangle common czech words', () => {
  // "moře", "hráči" etc. must survive — nothing close to entity parts
  const r = correct('Hráči vstoupili do temné místnosti a uviděli goblina.')
  assert.equal(r.hits.length, 0)
  assert.equal(r.text, 'Hráči vstoupili do temné místnosti a uviděli goblina.')
})

test('short tokens (<4 folded chars) are never fuzzy-corrected', () => {
  // "paj" mishearing of "Kael" is too radical for fuzzy — needs the user map
  const r = correct('Paj zaútočil mečem.')
  assert.equal(r.hits.length, 0)
})

test('manual map corrects even radical mishearings', () => {
  const r = correct('Paj zaútočil mečem.', [{ mishearingFold: 'paj', canonical: 'Kael' }])
  assert.equal(r.text, 'Kael zaútočil mečem.')
  assert.equal(r.hits[0].fromMap, true)
})

test('map correction respects lowercase original', () => {
  const r = correct('viděl jsem paj u dveří', [{ mishearingFold: 'paj', canonical: 'Kael' }])
  assert.equal(r.text, 'viděl jsem kael u dveří')
})

test('lowercase token with dist > 1 is left alone', () => {
  // "belsedlu" vs "belosedlo" is dist 2 — too far for a lowercase token
  const r = correct('byli jsme v belsedlu')
  assert.equal(r.hits.length, 0)
})

test('inflected correct forms are NOT rewritten to nominative', () => {
  // "Bělosedla" is a correct czech case form of "Bělosedlo" — the correction
  // layer must leave valid inflections alone (tail-only difference)
  const r = correct('přišel do Bělosedla.')
  assert.equal(r.text, 'přišel do Bělosedla.')
  assert.equal(r.hits.length, 0)
})

test('middle-differing capitalized mishearing of place IS corrected', () => {
  // "Blošedlo" differs in the middle — an ASR mishearing, not an inflection
  const r = correct('Vyrazili do Blošedlo')
  assert.equal(r.hits.length, 1)
  assert.equal(r.text, 'Vyrazili do Bělosedlo')
})

test('alias tokens are matchable', () => {
  const r = correct('Kaalen se přidal k družině')
  // "kaalen" vs "kaelen" dist 1, capitalized → corrected to alias original form "Kaelen"
  assert.equal(r.text, 'Kaelen se přidal k družině')
  assert.equal(r.hits[0].entity, 'Kael')
})

test('echo dedup: acoustic mic copy of sys speech is detected', () => {
  const sys = ['Hráči vstoupili do temné místnosti a uviděli goblina.']
  const mic = 'Hráči vstoupili do té temné místnosti a uviděli goblina'
  assert.equal(isEchoDuplicate(mic, sys, fold), true)
})

test('echo dedup: unrelated speech is kept', () => {
  const sys = ['Hráči vstoupili do temné místnosti.']
  const mic = 'Hodím si na iniciativu a čekám co udělá ostatní party'
  assert.equal(isEchoDuplicate(mic, sys, fold), false)
})

test('echo dedup: very short segments are never dropped', () => {
  assert.equal(isEchoDuplicate('jo jo', ['jo jo přesně tak'], fold), false)
})

test('garbage filter: cyrillic is dropped', () => {
  assert.equal(looksLikeNonCzechGarbage('Нужно и выступить, но профиль не выставили'), true)
})

test('garbage filter: polish is dropped', () => {
  assert.equal(looksLikeNonCzechGarbage('Demokracja w Czesku umiera'), true) // standalone 'w' + no czech 'v'
  assert.equal(looksLikeNonCzechGarbage('Zażółć gęślą jaźń'), true)
  assert.equal(looksLikeNonCzechGarbage('Democracy w nie sprawy'), true)
})

test('garbage filter: czech passes', () => {
  assert.equal(looksLikeNonCzechGarbage('Hráči vstoupili do temné místnosti'), false)
  assert.equal(looksLikeNonCzechGarbage('Kapitán Mirek čeká u brány'), false)
})

test('garbage filter: english passes (code-switching is legit)', () => {
  assert.equal(looksLikeNonCzechGarbage('I want to attack the goblin'), false)
  assert.equal(looksLikeNonCzechGarbage('saving throw na dexterinu'), false)
})

test('garbage filter honest limit: markerless foreign-sounding text passes', () => {
  // without cyrillic/polish chars/grammar markers there is no reliable signal —
  // better to keep a rare false negative than risk dropping real czech speech
  assert.equal(looksLikeNonCzechGarbage('Umiera sprawa postupna'), false)
})
