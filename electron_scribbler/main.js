const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');

// On Windows (especially inside OneDrive-managed folders), Chromium's disk/GPU caches can
// fail to create/move due to permissions. Force caches/userData into writable dirs.
try {
  const userDataDir = path.join(app.getPath('appData'), 'FloorplanScribbler');
  const cacheDir = path.join(app.getPath('temp'), 'FloorplanScribblerCache');

  app.setPath('userData', userDataDir);
  app.setPath('cache', cacheDir);

  // Extra hardening: tell Chromium exactly where to place caches.
  app.commandLine.appendSwitch('disk-cache-dir', cacheDir);
  app.commandLine.appendSwitch('gpu-disk-cache-dir', cacheDir);
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
} catch {}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 900,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  // Forward renderer console logs to the terminal (helps diagnose "UI is dead" issues).
  win.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    try {
      const prefix = level === 2 ? 'WARN' : level >= 3 ? 'ERR' : 'LOG';
      console.log(`[renderer ${prefix}] ${message} (${sourceId}:${line})`);
    } catch {}
  });

  win.loadFile(path.join(__dirname, 'src', 'index.html'));
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('open-image', async () => {
  const res = await dialog.showOpenDialog({
    title: 'Open floorplan image',
    properties: ['openFile'],
    filters: [
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });

  if (res.canceled || !res.filePaths?.length) return null;
  const imagePath = res.filePaths[0];
  return { imagePath };
});

ipcMain.on('renderer-ready', (_evt, info) => {
  try {
    console.log('[renderer-ready]', info || 'ok');
  } catch {}
});

ipcMain.handle('open-json', async () => {
  const res = await dialog.showOpenDialog({
    title: 'Open 3D JSON project',
    properties: ['openFile'],
    filters: [
      { name: 'JSON', extensions: ['json'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (res.canceled || !res.filePaths?.length) return null;
  const jsonPath = res.filePaths[0];
  const raw = fs.readFileSync(jsonPath, { encoding: 'utf8' });
  return { jsonPath, jsonText: raw };
});

ipcMain.handle('save-png', async (_evt, { dataUrl, defaultName, extraFiles }) => {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) {
    throw new Error('Expected PNG data URL');
  }

  const res = await dialog.showSaveDialog({
    title: 'Save scribble mask',
    defaultPath: defaultName || 'scribble_mask.png',
    filters: [{ name: 'PNG', extensions: ['png'] }],
  });

  if (res.canceled || !res.filePath) return null;

  const base64 = dataUrl.replace('data:image/png;base64,', '');
  const buf = Buffer.from(base64, 'base64');
  fs.writeFileSync(res.filePath, buf);

  const savedDir = path.dirname(res.filePath);
  const extrasOut = [];

  if (Array.isArray(extraFiles)) {
    for (const f of extraFiles) {
      if (!f || typeof f !== 'object') continue;
      const fileName = typeof f.fileName === 'string' ? f.fileName : '';
      const content = typeof f.content === 'string' ? f.content : '';

      // Only allow simple filenames written next to the chosen PNG.
      const safeName = path.basename(fileName);
      if (!safeName || safeName.length > 200) continue;

      const outPath = path.join(savedDir, safeName);
      if (content.startsWith('data:image/png;base64,')) {
        const b64 = content.replace('data:image/png;base64,', '');
        const b = Buffer.from(b64, 'base64');
        fs.writeFileSync(outPath, b);
      } else {
        fs.writeFileSync(outPath, content, { encoding: 'utf8' });
      }
      extrasOut.push(outPath);
    }
  }

  return { savedPath: res.filePath, extras: extrasOut };
});

function _tryReadJson(p) {
  try {
    if (!p || !fs.existsSync(p)) return null;
    const raw = fs.readFileSync(p, { encoding: 'utf8' });
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function _loadRunFromDir(runDir) {
  const paths = {
    runDir,
    report: path.join(runDir, 'engine', 'report.json'),
    walls: path.join(runDir, 'engine', 'walls.geojson'),
    centerlines: path.join(runDir, 'engine', 'centerlines.geojson'),
    overlayPng: path.join(runDir, 'engine', 'overlay.png'),
    finalWallsMaskPng: path.join(runDir, 'engine', 'final_walls_mask.png'),
    cubicasaWallsMaskPng: path.join(runDir, 'wallgen', 'cubicasa_walls_mask.png'),
    openings: path.join(runDir, 'openings', 'predict', 'openings_filtered.json'),
  };

  return {
    paths,
    report: _tryReadJson(paths.report),
    walls: _tryReadJson(paths.walls),
    centerlines: _tryReadJson(paths.centerlines),
    openings: _tryReadJson(paths.openings),
  };
}

function _runPowerShellFile({ scriptPath, args, cwd }) {
  return new Promise((resolve, reject) => {
    const psExe = 'powershell.exe';
    const psArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, ...(args || [])];
    const proc = childProcess.spawn(psExe, psArgs, {
      cwd: cwd || undefined,
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => {
      stdout += String(d);
    });
    proc.stderr.on('data', (d) => {
      stderr += String(d);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr, code });
      else {
        const err = new Error(`PowerShell exited with code ${code}`);
        err.stdout = stdout;
        err.stderr = stderr;
        err.code = code;
        reject(err);
      }
    });
  });
}

ipcMain.handle('open-run', async () => {
  const res = await dialog.showOpenDialog({
    title: 'Select run folder (artifacts_runs/run_...)',
    properties: ['openDirectory'],
  });
  if (res.canceled || !res.filePaths?.length) return null;

  const runDir = res.filePaths[0];
  return _loadRunFromDir(runDir);
});

ipcMain.handle('read-run', async (_evt, { runDir }) => {
  if (typeof runDir !== 'string' || !runDir) throw new Error('Expected runDir string');
  if (!fs.existsSync(runDir)) return null;
  return _loadRunFromDir(runDir);
});

ipcMain.handle('run-mvp', async (_evt, { imagePath, outRoot, wallgenDevice, alignSearch, runVlmReport }) => {
  if (typeof imagePath !== 'string' || !imagePath) throw new Error('Expected imagePath string');

  const repoRoot = path.join(__dirname, '..');
  const scriptPath = path.join(repoRoot, 'run_mvp.ps1');
  if (!fs.existsSync(scriptPath)) throw new Error('run_mvp.ps1 not found');

  const args = [
    '-ImagePath',
    imagePath,
    '-NoScribble',
    '-OutRoot',
    typeof outRoot === 'string' && outRoot ? outRoot : 'artifacts_runs',
    '-WallgenDevice',
    typeof wallgenDevice === 'string' && wallgenDevice ? wallgenDevice : 'cpu',
    '-AlignSearch',
    String(Number.isFinite(Number(alignSearch)) ? Number(alignSearch) : 8),
  ];

  if (runVlmReport) {
    args.push('-RunVlmReport');
  }

  const { stdout } = await _runPowerShellFile({ scriptPath, args, cwd: repoRoot });
  const m = stdout.match(/\brunDir:\s*(.+)\s*$/im);
  const runDir = m && m[1] ? String(m[1]).trim() : null;
  if (!runDir || !fs.existsSync(runDir)) {
    const err = new Error('AI pipeline ran but runDir was not found in output');
    err.stdout = stdout;
    throw err;
  }

  return {
    runDir,
    stdout,
    data: _loadRunFromDir(runDir),
  };
});

ipcMain.handle('save-json', async (_evt, { jsonText, defaultName, defaultDir }) => {
  if (typeof jsonText !== 'string') throw new Error('Expected jsonText string');
  const name = typeof defaultName === 'string' && defaultName ? defaultName : 'openings_edited.json';
  const baseDir = typeof defaultDir === 'string' && defaultDir ? defaultDir : app.getPath('documents');
  const defaultPath = path.join(baseDir, name);

  const res = await dialog.showSaveDialog({
    title: 'Save JSON',
    defaultPath,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (res.canceled || !res.filePath) return null;
  fs.writeFileSync(res.filePath, jsonText, { encoding: 'utf8' });
  return { savedPath: res.filePath };
});

ipcMain.handle('save-bytes', async (_evt, { bytesBase64, defaultName, filters }) => {
  if (typeof bytesBase64 !== 'string') throw new Error('Expected bytesBase64 string');
  const name = typeof defaultName === 'string' && defaultName ? defaultName : 'model.glb';

  const res = await dialog.showSaveDialog({
    title: 'Save file',
    defaultPath: name,
    filters: Array.isArray(filters) && filters.length ? filters : [{ name: 'All Files', extensions: ['*'] }],
  });
  if (res.canceled || !res.filePath) return null;

  const buf = Buffer.from(bytesBase64, 'base64');
  fs.writeFileSync(res.filePath, buf);
  return { savedPath: res.filePath };
});
