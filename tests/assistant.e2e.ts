import { test, expect } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('http://127.0.0.1:5179/tests/assistant-ui.html')
  await expect(page.locator('.assistant-seg')).toHaveCount(30)
})

test('newest first, sustained transcript and repeated hints', async ({ page }) => {
  await expect(page.locator('.assistant-seg').first()).toContainText('Věta číslo 30')
  for (let id = 31; id <= 75; id++) {
    await page.evaluate((id) => (window as any).emitSegment(id), id)
  }
  await expect(page.locator('.assistant-seg')).toHaveCount(75)
  await expect(page.locator('.assistant-seg').first()).toContainText('Věta číslo 75')
  const advice = page.getByRole('button', { name: /Porad mi/ })
  await advice.click()
  await expect(advice).toBeEnabled()
  await advice.click()
  await expect(page.locator('.assistant-hint')).toHaveCount(2)
  await expect(advice).toBeEnabled()
})

test('clear is confirmed and listening continues', async ({ page }) => {
  page.once('dialog', (dialog) => dialog.dismiss())
  await page.getByRole('button', { name: 'Vymazat přepis' }).click()
  await expect(page.locator('.assistant-seg')).toHaveCount(30)
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Vymazat přepis' }).click()
  await expect(page.locator('.assistant-seg')).toHaveCount(0)
  await page.evaluate(() => (window as any).emitSegment(31))
  await expect(page.locator('.assistant-seg')).toHaveCount(1)
  await expect(page.locator('.assistant-seg').first()).toContainText('Věta číslo 31')
})

test('newest stays visible after the 600 segment cap', async ({ page }) => {
  await page.evaluate(() => {
    for (let id = 31; id <= 640; id++) (window as any).emitSegment(id)
  })
  await expect(page.locator('.assistant-seg')).toHaveCount(600)
  await expect(page.locator('.assistant-seg').first()).toContainText('Věta číslo 640')
  await expect.poll(() => page.locator('.assistant-feed').evaluate((el) => el.scrollTop)).toBe(0)
})

test('source filter and search follow newest-first rows', async ({ page }) => {
  await page.getByRole('textbox', { name: 'Hledat v transcriptu' }).fill('číslo 30')
  await expect(page.locator('.search-hit')).toHaveCount(1)
  await page.getByRole('button', { name: 'hráči', exact: false }).click()
  await expect(page.locator('.assistant-seg')).toHaveCount(0)
  await page.getByRole('button', { name: 'Vše', exact: true }).click()
  await expect(page.locator('.assistant-seg').first()).toContainText('Věta číslo 30')
})
