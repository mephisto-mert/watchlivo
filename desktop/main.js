// VORTEX Desktop Shell (Rave Electron parity): persistent DRM partition + <webview> support for Netflix/Disney+/Prime/Max/Crunchyroll/Tubi.
const { app, BrowserWindow, session, ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const SERVER_URL = process.env.VORTEX_URL || 'https://watchlivo.online';
let oauthServer = null;
let oauthStateNonce = '';
let oauthTimeoutTimer = null;

function stopDesktopOAuthServer() {
  if (oauthTimeoutTimer) {
    clearTimeout(oauthTimeoutTimer);
    oauthTimeoutTimer = null;
  }
  oauthStateNonce = '';
  if (oauthServer) {
    try { oauthServer.close(); } catch (_) {}
    oauthServer = null;
  }
}

function startDesktopOAuthFlow(loginHint = '') {
  stopDesktopOAuthServer();
  const state = crypto.randomBytes(16).toString('hex');
  oauthStateNonce = state;
  const appOrigin = (() => {
    try { return new URL(SERVER_URL).origin; } catch (_) { return 'https://watchlivo.online'; }
  })();

  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      const reqOrigin = String(req.headers.origin || '');
      const allowOrigin = (reqOrigin === appOrigin || reqOrigin === 'https://watchlivo.online' || reqOrigin === 'https://www.watchlivo.online')
        ? reqOrigin
        : appOrigin;
      res.setHeader('Access-Control-Allow-Origin', allowOrigin);
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method === 'POST' && req.url === '/callback') {
        let raw = '';
        req.on('data', (chunk) => {
          raw += chunk;
          if (raw.length > 65536) req.destroy();
        });
        req.on('end', () => {
          try {
            const payload = JSON.parse(raw || '{}');
            if (!payload || typeof payload !== 'object' || !oauthStateNonce || payload.state !== oauthStateNonce) {
              res.writeHead(403, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: 'Geçersiz oturum state parametresi' }));
              return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
            if (mainWindow && !mainWindow.isDestroyed()) {
              if (mainWindow.isMinimized()) mainWindow.restore();
              mainWindow.focus();
              mainWindow.webContents.send('vortex:oauth-result', {
                user: payload.user || null,
                authToken: String(payload.authToken || ''),
              });
            }
            setTimeout(stopDesktopOAuthServer, 500);
          } catch (_) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Geçersiz JSON' }));
          }
        });
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Not Found' }));
    });
    srv.on('error', (err) => {
      stopDesktopOAuthServer();
      reject(err);
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const boundPort = (addr && typeof addr === 'object' && addr.port) ? addr.port : 0;
      if (!boundPort) {
        stopDesktopOAuthServer();
        reject(new Error('OAuth loopback portu ayrilamadi'));
        return;
      }
      oauthServer = srv;
      oauthTimeoutTimer = setTimeout(stopDesktopOAuthServer, 5 * 60 * 1000);
      const q = new URLSearchParams({ port: String(boundPort), state });
      if (loginHint) q.set('login_hint', String(loginHint).trim());
      const authUrl = `${appOrigin}/static/desktop-auth.html?${q.toString()}`;
      shell.openExternal(authUrl).catch(() => {});
      resolve({ ok: true, port: boundPort, state });
    });
  });
}

function buildDesktopUserAgent() {
  if (process.platform === 'darwin') {
    return 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  }
  if (process.platform === 'linux') {
    return 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  }
  return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
}

const CHROME_UA = buildDesktopUserAgent();

function isSafeExternalHttpUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch (_) {
    return false;
  }
}

function escHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
let mainWindow = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function createWindow() {
  const drmSession = session.fromPartition('persist:vortex-drm');
  drmSession.setUserAgent(CHROME_UA);

  const appIconPath = path.join(__dirname, '..', 'static', 'watchlivo-icon-512.png');
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 480,
    minHeight: 520,
    backgroundColor: '#07080D',
    icon: fs.existsSync(appIconPath) ? appIconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      partition: 'persist:vortex-app',
    },
  });
  mainWindow = win;
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.webContents.setUserAgent(CHROME_UA);
  const isAllowedAuthPopupUrl = (raw) => {
    try {
      const u = new URL(String(raw || ''));
      if (u.protocol !== 'https:') return false;
      const h = u.hostname.toLowerCase();
      return (
        h === 'accounts.google.com' ||
        h === 'appleid.apple.com' ||
        h === 'github.com' ||
        h === 'discord.com' ||
        h === 'watchlivo-38ab6.firebaseapp.com' ||
        h === 'watchlivo-38ab6.web.app' ||
        h === 'watchlivo.online'
      );
    } catch (_) {
      return false;
    }
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedAuthPopupUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 680,
          autoHideMenuBar: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            partition: 'persist:vortex-app',
          },
        },
      };
    }
    if (isSafeExternalHttpUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    delete webPreferences.preloadURL;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.partition = 'persist:vortex-drm';
    if (!/^https:\/\//i.test(String(params?.src || ''))) {
      event.preventDefault();
    }
  });
  win.webContents.on('will-navigate', (event, navUrl) => {
    try {
      const targetOrig = new URL(navUrl).origin;
      const appOrig = new URL(SERVER_URL).origin;
      if (targetOrig !== appOrig) {
        event.preventDefault();
      }
    } catch (_) {
      event.preventDefault();
    }
  });
  win.webContents.on('did-fail-load', (_ev, errorCode, _errorDesc, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    const safeFailedUrl = escHtml(validatedURL || SERVER_URL);
    const safeServerHref = isSafeExternalHttpUrl(SERVER_URL) ? escHtml(SERVER_URL) : 'https://watchlivo.online';
    const retryHtml = `data:text/html;charset=utf-8,${encodeURIComponent(
      `<!doctype html><html lang="tr"><body style="margin:0;height:100vh;display:grid;place-items:center;background:#0b0a12;color:#f8fafc;font-family:system-ui,sans-serif;text-align:center"><div><h2 style="margin:0 0 10px">Watchlivo Sunucusuna Bağlanılamadı</h2><p style="color:#94a3b8;margin:0 0 18px">${safeFailedUrl}</p><a href="${safeServerHref}" style="display:inline-block;text-decoration:none;padding:12px 22px;border-radius:10px;background:#27dcc8;color:#041014;font-weight:800;cursor:pointer">Yeniden Dene</a></div></body></html>`
    )}`;
    win.loadURL(retryHtml).catch(() => {});
  });
  win.loadURL(SERVER_URL);
}

ipcMain.handle('vortex:open-external', (_ev, url) => {
  if (isSafeExternalHttpUrl(url)) return shell.openExternal(url);
  return false;
});

let isMiniWindow = false;
let normalBounds = null;

ipcMain.handle('vortex:toggle-always-on-top', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, alwaysOnTop: false };
  const next = !mainWindow.isAlwaysOnTop();
  mainWindow.setAlwaysOnTop(next);
  return { ok: true, alwaysOnTop: next };
});

ipcMain.handle('vortex:toggle-mini-window', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, mini: false };
  if (!isMiniWindow) {
    normalBounds = mainWindow.getBounds();
    mainWindow.setMinimumSize(360, 220);
    mainWindow.setSize(480, 300);
    mainWindow.setAlwaysOnTop(true);
    isMiniWindow = true;
  } else {
    mainWindow.setAlwaysOnTop(false);
    mainWindow.setMinimumSize(480, 520);
    if (normalBounds) {
      mainWindow.setBounds(normalBounds);
    } else {
      mainWindow.setSize(1280, 820);
    }
    isMiniWindow = false;
  }
  return { ok: true, mini: isMiniWindow };
});

ipcMain.handle('vortex:start-oauth', async (_ev, loginHint = '') => {
  try {
    return await startDesktopOAuthFlow(loginHint);
  } catch (err) {
    return { ok: false, error: String(err?.message || 'OAuth başlatılamadı') };
  }
});

if (gotLock) {
  app.whenReady().then(() => {
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}
app.on('before-quit', () => {
  stopDesktopOAuthServer();
});
app.on('window-all-closed', () => {
  stopDesktopOAuthServer();
  if (process.platform !== 'darwin') app.quit();
});
