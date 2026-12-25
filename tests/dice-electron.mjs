import { _electron as electron, expect } from '@playwright/test'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const userData = await mkdtemp(join(tmpdir(), 'dmapp-dice-'))
const workspace = join(userData, 'workspace')
await mkdir(join(workspace, 'test'), { recursive: true })
await writeFile(join(workspace, 'test', 'session.md'), '# Dice test session\n')
await writeFile(join(userData, 'settings.json'), JSON.stringify({ workspaceRoot: workspace }))
const env = { ...process.env, DMAPP_TEST_USER_DATA: userData }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const app = await electron.launch({ args: [resolve('out/main/index.js')], env })
try {
  const page = await app.firstWindow()
  await page.waitForFunction(() => !!window.api)
  page.setDefaultTimeout(10000)
  await page.locator('#right-tab-dice').click()
  await page.getByRole('button', { name: 'd20', exact: true }).click()
  await expect(page.locator('.dice-roll-overlay')).toBeVisible()
  await expect(page.locator('.dice-roll-die')).toHaveCount(1)
  await page.waitForTimeout(1700)
  const transform = await page.locator('.dice-roll-die').evaluate((el) => getComputedStyle(el).transform)
  expect(transform).toBe('matrix(1, 0, 0, 1, 0, 0)')
  await page.getByRole('button', { name: 'Přeskočit', exact: true }).click()
  await expect(page.locator('.dice-roll-overlay')).toHaveCount(0)
  await page.locator('.dice-controls select').selectOption('adv')
  await page.getByRole('button', { name: 'd20', exact: true }).click()
  await expect(page.locator('.dice-roll-die')).toHaveCount(2)
  await page.getByRole('button', { name: 'Přeskočit', exact: true }).click()
  await page.locator('.dice-custom input').fill('3d6+2')
  await page.locator('.dice-custom input').press('Enter')
  await expect(page.locator('.dice-roll-die')).toHaveCount(3)
  const ids = await page.locator('.dice-roll-die linearGradient').evaluateAll((els) => els.map((el) => el.id))
  expect(new Set(ids).size).toBe(3)
  await expect(page.locator('.dice-roll-overlay')).toHaveCount(0, { timeout: 4000 })
  await page.locator('.file-item').filter({ hasText: 'session' }).click()
  await page.locator('#right-tab-combat').click()
  await page.getByPlaceholder('jméno', { exact: true }).fill('Test goblin')
  await page.locator('.combat-panel').getByRole('button', { name: '+', exact: true }).click()
  await page.getByTitle('Otevřít fullscreen battle mode', { exact: true }).click()
  await page.locator('.battle-overlay').getByLabel('Hodit iniciativu: Test goblin', { exact: true }).click()
  await expect(page.locator('.dice-roll-overlay.kind-initiative')).toBeVisible()
  await expect(page.locator('.dice-roll-die')).toHaveCount(1)
  await page.waitForTimeout(1700)
  expect(await page.locator('.dice-roll-die').evaluate((el) => getComputedStyle(el).transform)).toBe('matrix(1, 0, 0, 1, 0, 0)')
  await page.getByRole('button', { name: 'Přeskočit', exact: true }).click()
  await expect(page.locator('.dice-roll-overlay')).toHaveCount(0)
  console.log('Dice tab, advantage, multiple dice, upright landing, unique gradients, completion and battle initiative passed')
} finally {
  await app.close()
}
