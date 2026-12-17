import { app, shell, BrowserWindow, protocol, net } from 'electron'
import { join, resolve, relative, isAbsolute } from 'path'
import { pathToFileURL } from 'url'
import { mkdirSync } from 'fs'

import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { registerIpc } from './ipc'
import { getSettings } from './settings'
import { getDb } from './db'
import { disposeAssistant } from './assistant/sidecar'
import { registerAssistantWindow } from './assistant/events'
import { disposeCopilot } from './assistant/service'
import { stopLocalRuntime } from './assistant/runtime'

if (process.platform === 'win32' && app.isPackaged) {
  const root = join(app.getPath('exe'), '..')
  mkdirSync(join(root, 'data'), { recursive: true })
  mkdirSync(join(root, 'workspace'), { recursive: true })
  app.setPath('userData', join(root, 'data'))
  process.env.PATH = `${join(process.resourcesPath, 'tools', 'poppler', 'Library', 'bin')};${process.env.PATH ?? ''}`
}

// serve workspace files (images, pdf) to renderer via dfile://local/<abs-path>
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'dfile',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
  }
])

if (!app.isPackaged && process.env.DMAPP_TEST_USER_DATA) app.setPath('userData', process.env.DMAPP_TEST_USER_DATA)

let mainWindow: BrowserWindow | null = null

function createWindow(): BrowserWindow {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 950,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    title: 'DMApp',
    autoHideMenuBar: true,
    backgroundColor: '#14110f',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  registerAssistantWindow(mainWindow)
  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => (mainWindow = null))

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // startup deep-link: DMAPP_OPEN=<relpath> opens a file on load.
  // Delayed — renderer registers its IPC listener only after React mounts.
  mainWindow.webContents.once('did-finish-load', () => {
    const rel = process.env['DMAPP_OPEN']
    if (rel) setTimeout(() => mainWindow?.webContents.send('app:open-file', rel), 800)
  })

  // headless smoke test: DMAPP_SCREENSHOT=/path.png electron .
  // DMAPP_EVAL=/path.js — run arbitrary JS in the renderer instead of the probe
  if (process.env['DMAPP_SCREENSHOT'] || process.env['DMAPP_EVAL']) {
    mainWindow.webContents.on('console-message', (_e, _l, msg) =>
      console.log('[renderer]', msg.slice(0, 400))
    )
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const evalFile = process.env['DMAPP_EVAL']
        const dom = await mainWindow!.webContents
          .executeJavaScript(
            evalFile
              ? (await import('fs')).readFileSync(evalFile, 'utf-8')
              :
            `(async () => {
              const imgs = [...document.querySelectorAll(".doc-scroll img")]
              let probe = 'none'
              if (imgs.length) {
                try { const r = await fetch(imgs[0].src); probe = r.status + '/' + (r.headers.get('content-type') ?? '?') } catch(e) { probe = 'fetch-fail:' + e.message }
                imgs[0].scrollIntoView()
                await new Promise(res => setTimeout(res, 1200))
              }
              const clickRightTab = async (groupIndex, tabId) => {
                document.querySelectorAll('.panel-group')[groupIndex]?.click()
                await new Promise(r=>setTimeout(r,100))
                document.getElementById('right-tab-' + tabId)?.click()
                await new Promise(r=>setTimeout(r,500))
              }
              const doc = {}, lib = {}
              await clickRightTab(1, 'monster')
              doc.mon = [...document.querySelectorAll('.monster-saved .chip')].map(c=>c.textContent)
              await clickRightTab(1, 'npc')
              doc.npc = [...document.querySelectorAll('.npc-row')].map(c=>c.textContent.slice(0,40))
              const first = document.querySelector('.npc-click'); first?.dispatchEvent(new MouseEvent('click', {bubbles:true}))
              await new Promise(r=>setTimeout(r,1200))
              doc.npcDetail = document.querySelector('.npc-detail')?.textContent.slice(0,300)
              doc.loreHits = document.querySelectorAll('.lore-hit').length
              await clickRightTab(3, 'assets')
              doc.assets = [...document.querySelectorAll('.asset-head')].slice(0,50).map(c=>c.textContent.slice(0,45))
              doc.assetCount = document.querySelector('.asset-progress span')?.textContent
              await clickRightTab(0, 'session')
              doc.scenes = [...document.querySelectorAll('.check-row')].slice(0,15).map(r=>r.textContent.slice(0,80))
              doc.pace = document.querySelector('.pace-row')?.textContent
              return JSON.stringify({files:document.querySelectorAll(".file-item").length,camps:document.querySelectorAll(".campaign-name").length,title:document.querySelector(".doc-title")?.textContent,imgs:imgs.slice(0,4).map(i=>i.naturalWidth+"x"+i.naturalHeight),probe,...doc})
            })()`
          )
          .catch((e) => 'eval-fail: ' + (e?.message ?? e))
        console.log('[smoke] dom:', dom)
        if (process.env['DMAPP_SCREENSHOT']) {
          const img = await mainWindow!.webContents.capturePage()
          const { writeFileSync } = await import('fs')
          writeFileSync(process.env['DMAPP_SCREENSHOT'], img.toPNG())
        }
        app.quit()
      }, Number(process.env['DMAPP_SMOKE_MS'] ?? 3500))
    })
  }
  return mainWindow
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.dmapp')

  protocol.handle('dfile', (request) => {
    // dfile://local/<url-encoded-absolute-path>
    const url = new URL(request.url)
    const decoded = decodeURIComponent(url.pathname)
    const abs = process.platform === 'win32' ? decoded.replace(/^\/([A-Za-z]:)/, '$1') : decoded
    const root = getSettings().workspaceRoot
    const rel = relative(resolve(root), resolve(abs))
    if (rel === '..' || rel.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) || isAbsolute(rel)) return new Response('forbidden', { status: 403 })
    return net.fetch(pathToFileURL(abs).toString())
  })

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  getDb() // init schema early
  registerIpc(() => mainWindow, () => mainWindow ?? createWindow())
  createWindow()

  app.on('activate', () => {
    if (!mainWindow) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  // no restarts — the python sidecar must not outlive the app
  disposeCopilot()
  stopLocalRuntime()
  disposeAssistant()
})
