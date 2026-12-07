const { app, BrowserWindow, dialog } = require('electron');

const origin = 'http://localhost:5173';
const page = origin + '/?desktop=1';

function local(url) {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    title: 'Traductor de voz',
    width: 1280,
    height: 900,
    autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const contents = window.webContents;
  const audioPermissions = new Set(['media', 'speaker-selection']);
  contents.session.setPermissionCheckHandler((sender, permission, requestingOrigin) =>
    sender === contents && audioPermissions.has(permission) && local(requestingOrigin));
  contents.session.setPermissionRequestHandler((sender, permission, callback, details) =>
    callback(sender === contents && audioPermissions.has(permission) && local(details.requestingUrl)));
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => {
    if (!local(event.url)) event.preventDefault();
  });
  contents.on('will-redirect', event => {
    if (!local(event.url)) event.preventDefault();
  });
  await window.loadURL(page);
  window.show();
  console.log('Traductor de voz: interfaz de escritorio cargada.');
}).catch(error => {
  dialog.showErrorBox('Traductor de voz', error.message);
  app.exit(1);
});

app.on('window-all-closed', () => app.quit());
