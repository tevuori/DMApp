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
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.waitForFunction(() => !!window.api)
  page.setDefaultTimeout(10000)
  await page.locator('#right-tab-dice').click()
  await page.getByRole('button', { name: 'd20', exact: true }).click()
  await expect(page.locator('.dice-roll-overlay')).toBeVisible()
  await expect(page.locator('.dice-roll-die')).toHaveCount(1)
  const canvas = page.locator('.dice-roll-die canvas').first()
  const rolling = await canvas.evaluate((el) => el.toDataURL())
  await expect(canvas).toHaveAttribute('data-settled', 'true')
  expect(await canvas.evaluate((el) => el.toDataURL())).not.toBe(rolling)
  expect(Number(await canvas.getAttribute('data-visible-labels'))).toBeGreaterThan(1)
  const brightPixels = await canvas.evaluate((el) => {
    const pixels = el.getContext('2d').getImageData(0, 0, el.width, el.height).data
    let bright = 0
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 225 && pixels[i + 1] > 210 && pixels[i + 2] > 180 && pixels[i + 3] > 200) bright++
    return bright
  })
  expect(brightPixels).toBeGreaterThan(100)
  await page.screenshot({ path: join(userData, 'd20.png') })
  await page.getByRole('button', { name: 'Přeskočit', exact: true }).click()
  await expect(page.locator('.dice-roll-overlay')).toHaveCount(0)
  await page.locator('.dice-controls select').selectOption('adv')
  await page.getByRole('button', { name: 'd20', exact: true }).click()
  await expect(page.locator('.dice-roll-die')).toHaveCount(2)
  await page.getByRole('button', { name: 'Přeskočit', exact: true }).click()
  await page.locator('.dice-custom input').fill('3d6+2')
  await page.locator('.dice-custom input').press('Enter')
  await expect(page.locator('.dice-roll-die')).toHaveCount(3)
  await expect(page.locator('.dice-roll-die canvas[data-settled="true"]')).toHaveCount(3)
  await expect(page.locator('.dice-roll-overlay')).toHaveCount(0, { timeout: 5000 })
  await page.getByRole('button', { name: 'd100', exact: true }).click()
  await expect(page.locator('.dice-roll-die')).toHaveCount(2)
  await expect(page.locator('.dice-roll-sides')).toHaveText(['desítky', 'jednotky'])
  await expect(page.locator('.dice-roll-die canvas[data-settled="true"]')).toHaveCount(2)
  const digits = await page.locator('.dice-roll-face-result').allTextContents()
  const percentage = (Number(digits[0]) + Number(digits[1])) || 100
  await expect(page.locator('.dice-roll-result strong')).toHaveText(String(percentage))
  await page.screenshot({ path: join(userData, 'd100.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  const bounds = await page.locator('.dice-roll-dice').boundingBox()
  expect(bounds.x).toBeGreaterThanOrEqual(0)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(userData, 'mobile-d100.png') })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.getByRole('button', { name: 'Přeskočit', exact: true }).click()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const sides of [4, 6, 8, 10, 12, 20]) {
    await page.getByRole('button', { name: `d${sides}`, exact: true }).click()
    await expect(page.locator('.dice-roll-die canvas[data-settled="true"]')).toHaveCount(sides === 20 ? 2 : 1)
    await page.screenshot({ path: join(userData, `reduced-d${sides}.png`) })
    await page.getByRole('button', { name: 'Přeskočit', exact: true }).click()
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.locator('.file-item').filter({ hasText: 'session' }).click()
  await page.locator('#right-tab-combat').click()
  await page.getByPlaceholder('jméno', { exact: true }).fill('Test goblin')
  await page.locator('.combat-panel').getByRole('button', { name: '+', exact: true }).click()
  await page.getByTitle('Otevřít fullscreen battle mode', { exact: true }).click()
  await page.locator('.battle-overlay').getByLabel('Hodit iniciativu: Test goblin', { exact: true }).click()
  await expect(page.locator('.dice-roll-overlay.kind-initiative')).toBeVisible()
  await expect(page.locator('.dice-roll-die')).toHaveCount(1)
  await expect(page.locator('.dice-roll-die canvas')).toHaveAttribute('data-settled', 'true')
  await page.getByRole('button', { name: 'Přeskočit', exact: true }).click()
  await expect(page.locator('.dice-roll-overlay')).toHaveCount(0)
  expect(errors).toEqual([])
  console.log(`3D faces, bright labels, animation, percentages, reduced motion, completion and battle initiative passed. Screenshots: ${userData}`)
} finally {
  await app.close()
}
