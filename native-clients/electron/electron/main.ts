import { app, BrowserWindow, ipcMain, dialog, protocol, net, shell, Menu, ipcRenderer, MenuItem } from 'electron';
import * as path from 'path';
import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import { spawn } from 'child_process';
import Database from 'better-sqlite3';
import { logger } from './logger';
import { updateManager } from './autoUpdater';

let mainWindow: BrowserWindow | null = null;
let dataFolder: string | null = null;

// E2E test hook: run against an isolated userData dir (settings.json, logs)
// so Playwright suites never touch the developer's real profile.
if (process.env.SOLO_USER_DATA_DIR) {
  app.setPath('userData', process.env.SOLO_USER_DATA_DIR);
}

const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');

// ── On-device transcription (Vosk via koffi FFI) ──
const VOSK_MODEL_DIR = 'vosk-model-small-ru-0.22';
const LIBVOSK_FILE =
  process.platform === 'darwin' ? 'libvosk.dylib' :
  process.platform === 'win32' ? 'vosk.dll' : 'libvosk.so';

let voskBindings: any = null;
let voskModelPtr: any = null;

function findLibvoskPath(): string | null {
  const candidates = [
    // Packaged app: forge extraResource copies ./libvosk into resources/libvosk.
    // This must be checked first — the asar-internal path (candidate below)
    // would also "exist" but `dlopen` cannot load a dylib from inside app.asar.
    path.join(process.resourcesPath, 'libvosk', LIBVOSK_FILE),
    // `electron .` (unpackaged): the shared library is placed in ./libvosk by
    // the fetch script, next to the compiled main.js (electron/dist).
    path.join(__dirname, '../../libvosk', LIBVOSK_FILE),
  ];
  return candidates.find((candidate) => existsSync(candidate)) || null;
}

function getVoskBindings(): any | null {
  if (voskBindings) return voskBindings;
  const libPath = findLibvoskPath();
  if (!libPath) return null;
  // koffi is a pure-JS FFI (N-API), so it works with Electron without a native
  // rebuild — unlike the old `vosk` npm package (ffi-napi/ref-napi).
  const koffi = require('koffi');
  const lib = koffi.load(libPath);
  voskBindings = {
    setLogLevel: lib.func('vosk_set_log_level', 'void', ['int']),
    modelNew: lib.func('vosk_model_new', 'void *', ['str']),
    modelFree: lib.func('vosk_model_free', 'void', ['void *']),
    recognizerNew: lib.func('vosk_recognizer_new', 'void *', ['void *', 'float']),
    setWords: lib.func('vosk_recognizer_set_words', 'void', ['void *', 'bool']),
    acceptWaveform: lib.func('vosk_recognizer_accept_waveform', 'int', ['void *', 'void *', 'int']),
    finalResult: lib.func('vosk_recognizer_final_result', 'str', ['void *']),
    recognizerFree: lib.func('vosk_recognizer_free', 'void', ['void *']),
  };
  voskBindings.setLogLevel(-1);
  return voskBindings;
}

function findModelDir(): string | null {
  const candidates = [
    // Packaged app: forge extraResource copies ./models into resources/models.
    path.join(process.resourcesPath, 'models', VOSK_MODEL_DIR),
    // `electron .` (unpackaged): the model is unpacked into ./models by the
    // fetch script, next to the compiled main.js (electron/dist).
    path.join(__dirname, '../../models', VOSK_MODEL_DIR),
  ];
  return candidates.find((candidate) => existsSync(path.join(candidate, 'am'))) || null;
}

function getVoskModelPtr(): any | null {
  if (voskModelPtr) return voskModelPtr;
  const bindings = getVoskBindings();
  if (!bindings) return null;
  const modelDir = findModelDir();
  if (!modelDir) return null;
  voskModelPtr = bindings.modelNew(modelDir);
  return voskModelPtr;
}

function parseWav(buffer: Buffer): { pcm: Buffer; sampleRate: number } {
  if (buffer.length < 44) throw new Error('Invalid WAV file');
  if (
    buffer.toString('ascii', 0, 4) !== 'RIFF' ||
    buffer.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new Error('Invalid WAV file');
  }

  let sampleRate = 0;
  let dataOffset = -1;
  let dataLength = 0;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const chunkData = offset + 8;
    if (id === 'fmt ') {
      sampleRate = buffer.readUInt32LE(chunkData + 4);
    } else if (id === 'data') {
      dataOffset = chunkData;
      dataLength = size;
    }
    offset = chunkData + size + (size % 2);
  }

  if (dataOffset === -1 || sampleRate <= 0) {
    throw new Error('WAV data chunk not found');
  }

  const pcm = buffer.subarray(dataOffset, dataOffset + dataLength);
  return { pcm, sampleRate };
}

async function readWavPcm(
  fileName: string,
): Promise<{ pcm: Buffer; sampleRate: number } | null> {
  if (!dataFolder) return null;
  const wavPath = path.join(dataFolder, 'assets', 'voice', fileName);
  if (!existsSync(wavPath)) return null;
  const buffer = await fs.readFile(wavPath);
  return parseWav(buffer);
}

// ── Prosody (pitch + energy) for punctuation restoration ──

/** RMS energy of a float sample window, normalized to ~0..1. */
function computeRms(samples: Float64Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.sqrt(sum / samples.length);
}

/** Autocorrelation pitch estimate in Hz; 0 if unvoiced/too short. */
function estimateF0(samples: Float64Array, sampleRate: number): number {
  const minF0 = 60;
  const maxF0 = 400;
  const minLag = Math.max(1, Math.floor(sampleRate / maxF0));
  const maxLag = Math.min(samples.length - 1, Math.floor(sampleRate / minF0));
  if (samples.length < maxLag * 2) return 0;

  let mean = 0;
  for (const s of samples) mean += s;
  mean /= samples.length;

  let energy = 0;
  for (const s of samples) {
    const x = s - mean;
    energy += x * x;
  }
  if (energy === 0) return 0;

  let bestLag = 0;
  let bestNorm = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    for (let i = lag; i < samples.length; i++) {
      corr += (samples[i] - mean) * (samples[i - lag] - mean);
    }
    const norm = corr / energy;
    if (norm > bestNorm) {
      bestNorm = norm;
      bestLag = lag;
    }
  }

  if (bestNorm < 0.3) return 0;
  return sampleRate / bestLag;
}

/**
 * Computes per-word pitch + energy from 16-bit PCM and word timings. Each word
 * uses its last ~40 ms of audio.
 */
function computeProsody(
  pcm: Buffer,
  sampleRate: number,
  words: Array<{ start: number; end: number }>,
): Array<{ f0: number; energy: number }> {
  const result: Array<{ f0: number; energy: number }> = [];
  const windowLen = Math.floor(sampleRate * 0.04);

  for (const w of words) {
    const endSample = Math.min(Math.floor(w.end * sampleRate), Math.floor(pcm.length / 2));
    const startSample = Math.max(0, endSample - windowLen);
    const n = endSample - startSample;

    const samples = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      samples[i] = pcm.readInt16LE((startSample + i) * 2) / 32768.0;
    }

    result.push({ f0: estimateF0(samples, sampleRate), energy: computeRms(samples) });
  }

  return result;
}

/**
 * Resolve the path to the bundled `solo-search` binary.
 * Order of preference:
 *  1. SOLO_SEARCH_BIN env override (absolute path, useful in dev);
 *  2. an `instruments`-style binary shipped next to the app resources;
 *  3. plain `solo-search` looked up on PATH.
 */
const resolveSearchBinary = (): string => {
  if (process.env.SOLO_SEARCH_BIN && existsSync(process.env.SOLO_SEARCH_BIN)) {
    return process.env.SOLO_SEARCH_BIN;
  }
  const exeName = process.platform === 'win32' ? 'solo-search.exe' : 'solo-search';
  const candidates = [
    path.join(process.resourcesPath, 'dist/instruments/semantic-search', exeName),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  // Fall back to PATH lookup.
  return exeName;
};

/**
 * Resolve the directory containing the embedding model files. When unset the
 * binary falls back to its own default (./models next to the executable), so
 * returning null simply means "don't pass --model-dir".
 */
const resolveModelDir = (): string | null => {
  if (process.env.SOLO_SEARCH_MODEL_DIR && existsSync(process.env.SOLO_SEARCH_MODEL_DIR)) {
    return process.env.SOLO_SEARCH_MODEL_DIR;
  }
  const candidate = path.join(process.resourcesPath, 'dist/instruments/semantic-search/models');
  return existsSync(candidate) ? candidate : null;
};

/** The Go CLI loads ONNX dynamically; use the packaged library on every OS. */
const searchRuntimeEnv = (): NodeJS.ProcessEnv => {
  const library = process.platform === 'darwin' ? 'libonnxruntime.dylib'
    : process.platform === 'win32' ? 'onnxruntime.dll' : 'libonnxruntime.so';
  const candidate = path.join(process.resourcesPath, 'dist/instruments/semantic-search/onnx-runtime/lib', library);
  return existsSync(candidate) ? { ...process.env, SOLO_SEARCH_ONNXRUNTIME_LIB: candidate } : process.env;
};

/**
 * Validates that a path is safe to access, accounting for symlinks.
 * Returns true if the path is within dataFolder or is a symlink target that originates from within dataFolder.
 */
const isPathSafe = async (fullPath: string, basePath: string): Promise<boolean> => {
  try {
    // Check direct path first
    if (fullPath.startsWith(basePath)) {
      return true;
    }

    // Resolve the real path (follows symlinks)
    const realPath = await fs.realpath(fullPath);

    // Check if the resolved path is within the base path
    if (realPath.startsWith(basePath)) {
      return true;
    }

    // Check if any parent directory is a symlink that originates from within dataFolder
    let currentPath = fullPath;
    while (currentPath !== basePath && currentPath !== path.dirname(currentPath)) {
      try {
        const stats = await fs.lstat(currentPath);
        if (stats.isSymbolicLink()) {
          const linkTarget = await fs.readlink(currentPath);
          const resolvedLink = path.resolve(path.dirname(currentPath), linkTarget);

          // Check if this symlink is within the base path
          if (currentPath.startsWith(basePath)) {
            return true;
          }
        }
      } catch {
        // Continue checking parent directories
      }
      currentPath = path.dirname(currentPath);
    }

    return false;
  } catch {
    // If we can't resolve the path, fall back to basic check
    return fullPath.startsWith(basePath);
  }
};

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'image',
    privileges: {
      secure: true,
      supportFetchAPI: true,
      bypassCSP: false,
      corsEnabled: false,
      standard: true,
    }
  },
  {
    scheme: 'audio',
    privileges: {
      secure: true,
      supportFetchAPI: true,
      bypassCSP: false,
      corsEnabled: false,
      standard: true,
    }
  },
  {
    scheme: 'voice',
    privileges: {
      secure: true,
      supportFetchAPI: true,
      bypassCSP: false,
      corsEnabled: false,
      standard: true,
    }
  },
  {
    scheme: 'video',
    privileges: {
      secure: true,
      supportFetchAPI: true,
      bypassCSP: false,
      corsEnabled: true,
      standard: true,
    }
  }
]);

const loadSettings = async () => {
  try {
    // E2E test hook: pre-seeded fixture workspace, skips the native folder dialog.
    if (process.env.SOLO_DATA_DIR) {
      dataFolder = process.env.SOLO_DATA_DIR;
      return;
    }
    if (existsSync(SETTINGS_FILE)) {
      const data = await fs.readFile(SETTINGS_FILE, 'utf-8');
      const settings = JSON.parse(data);
      dataFolder = settings.dataFolder || null;
    }
  } catch (error) {
    console.error('Failed to load settings:', error);
  }
};

const saveSettings = async () => {
  try {
    const settings = { dataFolder };
    await fs.writeFile(SETTINGS_FILE, JSON.stringify(settings, null, 2), 'utf-8');
  } catch (error) {
    console.error('Failed to save settings:', error);
  }
};

const createWindow = () => {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    icon: path.join(process.resourcesPath, 'dist/assets/assets/icons/png', '64x64.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
    },
  });

  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:5173');
    // E2E test hook: DevTools steal focus and break screenshots/assertions.
    if (!process.env.SOLO_NO_DEVTOOLS) {
      mainWindow.webContents.openDevTools();
    }
  } else {
    const indexPath = path.join(process.resourcesPath, 'dist', 'index.html');
    mainWindow.loadFile(indexPath);
  }

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url); // Open URL in user's browser.
    return { action: "deny" }; // Prevent the app from opening the URL.
  });

  updateManager.setMainWindow(mainWindow);

  createMenu();
};

const createMenu = () => {
  const currentMenu = Menu.getApplicationMenu();
  const menuTemplate = currentMenu ? currentMenu.items.filter(item => {
    if (!['windowmenu', 'viewmenu'].includes(item.role ?? '')) {
      return item;
    }
  }) : [];
  const helpMenu = menuTemplate.find(item => item.role === 'help');
  helpMenu?.submenu?.append(new MenuItem({
    label: 'Check for Updates...',
    click: async () => {
      try {
        await updateManager.manualCheckForUpdates();
      } catch (error) {
        console.error('Failed to check for updates:', error);
      }
    },
  }));
  helpMenu?.submenu?.append(new MenuItem({
    label: 'Open Logs',
    click: async () => {
      try {
        await openLogFile();
      } catch (error) {
        console.error('Failed to open logs:', error);
      }
    },
  }));
  helpMenu?.submenu?.append(new MenuItem({
    label: 'Open DevTools',
    click: () => {
      mainWindow?.webContents.openDevTools();
    },
  }));


  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);
};

async function getFile(filePath: string) {
  const result = {
    success: false,
    response: new Response(),
  };

  if (!dataFolder) {
    result.response = new Response('No data folder', { status: 404 });
    return result;
  }

  const assetsPath = path.join(dataFolder, 'assets', filePath);

  if (!assetsPath.startsWith(path.join(dataFolder, 'assets'))) {
    result.response = new Response('Forbidden', { status: 403 });
    return result;
  }

  if (!existsSync(assetsPath)) {
    result.response = new Response('Not found', { status: 404 });
    return result;
  }

  result.success = true;
  result.response = await net.fetch('file://' + assetsPath);

  return result;
}

async function getVoiceFile(filePath: string) {
  const result = {
    success: false,
    response: new Response(),
  };

  if (!dataFolder) {
    result.response = new Response('No data folder', { status: 404 });
    return result;
  }

  const assetsPath = path.join(dataFolder, 'assets', 'voice', filePath);

  if (!assetsPath.startsWith(path.join(dataFolder, 'assets', 'voice'))) {
    result.response = new Response('Forbidden', { status: 403 });
    return result;
  }

  if (!existsSync(assetsPath)) {
    result.response = new Response('Not found', { status: 404 });
    return result;
  }

  // Read the file directly rather than `net.fetch('file://…')`, which can return
  // an empty body for audio (and mis-handles unencoded paths).
  const buffer = await fs.readFile(assetsPath);
  result.success = true;
  result.response = new Response(buffer, {
    status: 200,
    headers: {
      'Content-Type': 'audio/wav',
      'Content-Length': String(buffer.length),
      'Accept-Ranges': 'none',
    },
  });

  return result;
}

async function getVideoFile(filePath: string, rangeHeader: string | null) {
  const result = {
    success: false,
    response: new Response(),
  };

  if (!dataFolder) {
    result.response = new Response('No data folder', { status: 404 });
    return result;
  }

  const assetsPath = path.join(dataFolder, 'assets', 'video', filePath);

  if (!assetsPath.startsWith(path.join(dataFolder, 'assets', 'video'))) {
    result.response = new Response('Forbidden', { status: 403 });
    return result;
  }

  if (!existsSync(assetsPath)) {
    result.response = new Response('Not found', { status: 404 });
    return result;
  }

  const buffer = await fs.readFile(assetsPath);
  const mime = filePath.endsWith('.webm') ? 'video/webm' : 'video/mp4';

  // WebM stores its seek index (Cues) at the END of the file; the <video>
  // element must be able to issue Range requests to read it, otherwise playback
  // stalls / doesn't finish. Serve partial content for Range requests.
  if (rangeHeader) {
    const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
    if (match) {
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(parseInt(match[2], 10), buffer.length - 1) : buffer.length - 1;
      const chunk = buffer.subarray(start, end + 1);
      result.success = true;
      result.response = new Response(chunk, {
        status: 206,
        headers: {
          'Content-Type': mime,
          'Content-Length': String(chunk.length),
          'Content-Range': `bytes ${start}-${end}/${buffer.length}`,
          'Accept-Ranges': 'bytes',
          'Access-Control-Allow-Origin': '*',
        },
      });
      return result;
    }
  }

  result.success = true;
  result.response = new Response(buffer, {
    status: 200,
    headers: {
      'Content-Type': mime,
      'Content-Length': String(buffer.length),
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
    },
  });

  return result;
}

app.whenReady().then(async () => {
  await logger.init();

  const originalLog = console.log;
  const originalError = console.error;
  const originalWarn = console.warn;
  const originalInfo = console.info;

  console.log = (...args: any[]) => {
    originalLog(...args);
    logger.log(...args);
  };

  console.error = (...args: any[]) => {
    originalError(...args);
    logger.error(...args);
  };

  console.warn = (...args: any[]) => {
    originalWarn(...args);
    logger.warn(...args);
  };

  console.info = (...args: any[]) => {
    originalInfo(...args);
    logger.info(...args);
  };

  await loadSettings();

  protocol.handle('image', async (request) => {
    const url = new URL(request.url);
    const filePath = process.platform === 'darwin' ? url.hostname : url.pathname;
    const hostnameFile = await getFile(url.hostname);
    if (hostnameFile.success) {
      return hostnameFile.response;
    } else {
      const pathnameFile = await getFile(url.pathname);
      if (pathnameFile.success) {
        return pathnameFile.response;
      }
    }

    return Promise.reject();
  });

  protocol.handle('audio', (request) => {
    const url = new URL(request.url);
    const filePath = url.hostname;

    let audioPath: string;
    let basePath: string;

    if (process.env.NODE_ENV === 'development') {
      basePath = path.join(__dirname, '../../../public');
      audioPath = path.join(basePath, filePath);
    } else {
      basePath = path.join(process.resourcesPath, 'dist');
      audioPath = path.join(basePath, filePath);
    }

    if (!audioPath.startsWith(basePath)) {
      return new Response('Forbidden', { status: 403 });
    }

    if (!existsSync(audioPath)) {
      return new Response('Not found', { status: 404 });
    }

    return net.fetch('file://' + audioPath);
  });

  protocol.handle('voice', async (request) => {
    const url = new URL(request.url);
    const filePath = process.platform === 'darwin' ? url.hostname : url.pathname;
    const hostnameFile = await getVoiceFile(url.hostname);
    if (hostnameFile.success) {
      return hostnameFile.response;
    } else {
      const pathnameFile = await getVoiceFile(url.pathname);
      if (pathnameFile.success) {
        return pathnameFile.response;
      }
    }

    return Promise.reject();
  });

  protocol.handle('video', async (request) => {
    const url = new URL(request.url);
    const rangeHeader = request.headers.get('range');
    const hostnameFile = await getVideoFile(url.hostname, rangeHeader);
    if (hostnameFile.success) {
      return hostnameFile.response;
    } else {
      const pathnameFile = await getVideoFile(url.pathname, rangeHeader);
      if (pathnameFile.success) {
        return pathnameFile.response;
      }
    }

    return Promise.reject();
  });

  createWindow();

  if (process.env.NODE_ENV !== 'development') {
    updateManager.startPeriodicChecks();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

type ExportFileRequest = {
  format: 'pdf' | 'epub';
  suggestedFileName: string;
  outputPath?: string;
  html?: string;
  epubBase64?: string;
  pageSize: 'A4' | 'Letter';
  pageNumberPosition: 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right';
  showPageNumbers: boolean;
};

const safeExportFileName = (fileName: string, extension: string) => {
  const baseName = path.basename(fileName).replace(/[^a-zA-Z0-9._ -]/g, '_');
  return baseName.toLowerCase().endsWith(`.${extension}`) ? baseName : `${baseName}.${extension}`;
};

const writeExportFile = async (targetPath: string, content: Buffer) => {
  const temporaryPath = `${targetPath}.${Date.now()}.tmp`;
  await fs.writeFile(temporaryPath, content);
  await fs.rename(temporaryPath, targetPath);
};

ipcMain.handle('select-export-cover-image', async () => {
  if (!mainWindow) return { success: false, error: 'No window available' };
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
  });
  if (result.canceled || result.filePaths.length === 0) return { success: false, error: 'Image selection cancelled' };

  const extension = path.extname(result.filePaths[0]).toLowerCase();
  const mediaType = extension === '.png' ? 'image/png' : extension === '.webp' ? 'image/webp' : 'image/jpeg';
  const bytes = await fs.readFile(result.filePaths[0]);
  if (bytes.byteLength > 10 * 1024 * 1024) return { success: false, error: 'Cover image must be smaller than 10 MB' };
  return { success: true, data: bytes.toString('base64'), mediaType };
});

const mediaTypeForExtension = (extension: string): string => {
  switch (extension.toLowerCase()) {
    case '.png': return 'image/png';
    case '.webp': return 'image/webp';
    case '.gif': return 'image/gif';
    case '.bmp': return 'image/bmp';
    case '.svg': return 'image/svg+xml';
    case '.avif': return 'image/avif';
    default: return 'image/jpeg';
  }
};

ipcMain.handle('read-image', async (_event, url: string) => {
  try {
    if (typeof url !== 'string' || url.length === 0) {
      return { success: false, error: 'Image URL is missing' };
    }

    let filePath: string;
    if (url.startsWith('image://')) {
      const fileName = url.slice('image://'.length);
      if (!dataFolder) return { success: false, error: 'No data folder selected' };
      filePath = path.join(dataFolder, 'assets', fileName);
      if (!filePath.startsWith(path.join(dataFolder, 'assets'))) {
        return { success: false, error: 'Invalid image path' };
      }
    } else if (url.startsWith('file://')) {
      const parsed = new URL(url);
      filePath = decodeURIComponent(parsed.pathname);
      if (process.platform === 'win32' && filePath.startsWith('/')) {
        filePath = filePath.slice(1);
      }
    } else {
      return { success: false, error: 'Unsupported image URL' };
    }

    if (!existsSync(filePath)) {
      return { success: false, error: 'Image file does not exist' };
    }

    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      return { success: false, error: 'Image path is not a regular file' };
    }

    const buffer = await fs.readFile(filePath);
    return { success: true, data: buffer.toString('base64'), mediaType: mediaTypeForExtension(path.extname(filePath)) };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('fetch-url', async (_event, url: string) => {
  try {
    if (typeof url !== 'string' || url.length === 0) {
      return { success: false, error: 'URL is missing' };
    }

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { success: false, error: 'Invalid URL' };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { success: false, error: 'Only http(s) URLs are allowed' };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);

    try {
      const response = await net.fetch(parsed.toString(), {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
      });

      const contentType = response.headers.get('content-type') ?? undefined;
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > 5 * 1024 * 1024) {
        return { success: false, error: 'Response is too large' };
      }

      return {
        success: response.ok,
        content: buffer.toString('utf-8'),
        finalUrl: response.url,
        contentType,
        error: response.ok ? undefined : `Request failed with status ${response.status}`,
      };
    } finally {
      clearTimeout(timeout);
    }
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('export-file', async (_event, request: ExportFileRequest) => {
  try {
    if (!request || (request.format !== 'pdf' && request.format !== 'epub')) {
      return { success: false, error: 'Unsupported export format' };
    }

    const extension = request.format;
    const defaultPath = safeExportFileName(request.suggestedFileName || 'solo-export', extension);
    const result = request.outputPath ? { filePath: request.outputPath } : await dialog.showSaveDialog(mainWindow ?? undefined, {
      defaultPath,
      filters: [{ name: request.format.toUpperCase(), extensions: [extension] }],
    });
    const targetPath = result.filePath;

    if (!targetPath || path.extname(targetPath).toLowerCase() !== `.${extension}`) {
      return { success: false, error: 'Export cancelled or has an invalid file extension' };
    }

    if (request.format === 'epub') {
      if (!request.epubBase64) return { success: false, error: 'EPUB content is missing' };
      await writeExportFile(targetPath, Buffer.from(request.epubBase64, 'base64'));
      return { success: true, outputPath: targetPath };
    }

    if (!request.html) return { success: false, error: 'PDF content is missing' };
    const exportWindow = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const temporaryHtmlPath = path.join(app.getPath('temp'), `solo-export-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
    try {
      await fs.writeFile(temporaryHtmlPath, request.html);
      await exportWindow.loadFile(temporaryHtmlPath);
      await exportWindow.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
      const [vertical, horizontal] = request.pageNumberPosition.split('-');
      const pageTemplate = `<div style="width:100%;font-size:9px;color:#666;text-align:${horizontal};padding:0 12mm"><span class="pageNumber"></span></div>`;
      const pdf = await exportWindow.webContents.printToPDF({
        pageSize: request.pageSize,
        printBackground: true,
        displayHeaderFooter: request.showPageNumbers,
        headerTemplate: request.showPageNumbers && vertical === 'top' ? pageTemplate : '<span></span>',
        footerTemplate: request.showPageNumbers && vertical === 'bottom' ? pageTemplate : '<span></span>',
        margins: { top: vertical === 'top' ? 0.8 : 0.4, bottom: vertical === 'bottom' ? 0.8 : 0.4, left: 0.4, right: 0.4 },
      });
      await writeExportFile(targetPath, pdf);
      return { success: true, outputPath: targetPath };
    } finally {
      exportWindow.destroy();
      await fs.unlink(temporaryHtmlPath).catch(() => undefined);
    }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Failed to export file' };
  }
});

interface FileMetadata {
  id: string;
  tags: string[];
  createdAt: string;
  paragraphTags?: string[];
}

interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'folder';
  children?: FileNode[];
  metadata?: FileMetadata;
  cssPath?: string;
}

ipcMain.handle('select-folder', async () => {
  if (!mainWindow) return { success: false, error: 'No window available' };

  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    title: 'Select Data Folder',
  });

  if (result.canceled || result.filePaths.length === 0) {
    return { success: false, error: 'Folder selection cancelled' };
  }

  dataFolder = result.filePaths[0];
  await saveSettings();
  return { success: true, path: dataFolder };
});

ipcMain.handle('get-data-folder', async () => {
  return { success: true, path: dataFolder };
});

ipcMain.handle('select-file', async (_, filters?: { name: string; extensions: string[] }[]) => {
  if (!mainWindow) return { success: false, error: 'No window available' };

  // E2E test hook: native open-dialogs are not automatable; return a pre-set path.
  if (process.env.SOLO_E2E_PICK_FILE) {
    return { success: true, path: process.env.SOLO_E2E_PICK_FILE };
  }

  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: filters || [],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return { success: false, error: 'File selection cancelled' };
  }

  return { success: true, path: result.filePaths[0] };
});

ipcMain.handle('select-parent-folder', async () => {
  if (!mainWindow) return { success: false, error: 'No window available' };
  if (!dataFolder) return { success: false, error: 'No data folder selected' };

  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: 'Select Parent Folder',
    defaultPath: dataFolder,
  });

  if (result.canceled || result.filePaths.length === 0) {
    return { success: false, error: 'Folder selection cancelled' };
  }

  const selectedPath = result.filePaths[0];

  if (!selectedPath.startsWith(dataFolder)) {
    return { success: false, error: 'Selected folder must be within data folder' };
  }

  const relativePath = path.relative(dataFolder, selectedPath);
  return { success: true, path: relativePath || '.' };
});

ipcMain.handle('open-file', async (_, relativePath: string) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const fullPath = path.join(dataFolder, relativePath);

    if (!(await isPathSafe(fullPath, dataFolder))) {
      return { success: false, error: 'Invalid path: path traversal detected' };
    }

    if (!existsSync(fullPath)) {
      return { success: false, error: 'File does not exist' };
    }

    const content = await fs.readFile(fullPath, 'utf-8');
    return { success: true, content };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('open-pdf-file', async (_, relativePath: string) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const fullPath = path.join(dataFolder, relativePath);

    if (!(await isPathSafe(fullPath, dataFolder))) {
      return { success: false, error: 'Invalid path: path traversal detected' };
    }

    if (!existsSync(fullPath)) {
      return { success: false, error: 'File does not exist' };
    }

    const buffer = await fs.readFile(fullPath);
    return { success: true, data: buffer.toString('base64') };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('update-file', async (_, relativePath: string, content: string) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const fullPath = path.join(dataFolder, relativePath);

    if (!(await isPathSafe(fullPath, dataFolder))) {
      return { success: false, error: 'Invalid path: path traversal detected' };
    }

    const dir = path.dirname(fullPath);
    await fs.mkdir(dir, { recursive: true });

    await fs.writeFile(fullPath, content, 'utf-8');
    return { success: true };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('update-metadata', async (_, relativePath: string, metadata: FileMetadata) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const parsedPath = path.parse(relativePath);
    const metadataPath = path.join(parsedPath.dir, `${parsedPath.name}.json`);
    const fullPath = path.join(dataFolder, metadataPath);

    if (!(await isPathSafe(fullPath, dataFolder))) {
      return { success: false, error: 'Invalid path: path traversal detected' };
    }

    const dir = path.dirname(fullPath);
    await fs.mkdir(dir, { recursive: true });

    await fs.writeFile(fullPath, JSON.stringify(metadata, null, 2), 'utf-8');
    return { success: true, path: metadataPath };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('read-structure', async () => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const readDirectory = async (dirPath: string, basePath: string): Promise<FileNode[]> => {
      const entries = await fs.readdir(dirPath, { withFileTypes: true });
      const nodes: FileNode[] = [];
      const processedMetadata = new Set<string>();

      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        const relativePath = path.relative(basePath, fullPath);

        let isDirectory = entry.isDirectory();
        let isFile = entry.isFile();

        if (entry.isSymbolicLink()) {
          try {
            const stats = await fs.stat(fullPath);
            isDirectory = stats.isDirectory();
            isFile = stats.isFile();
          } catch (error) {
            console.error(`Failed to resolve symlink ${entry.name}:`, error);
            continue;
          }
        }

        if (isDirectory) {
          const children = await readDirectory(fullPath, basePath);
          nodes.push({
            name: entry.name,
            path: relativePath,
            type: 'folder',
            children,
          });
        } else if (isFile && (entry.name.endsWith('.html') || entry.name.endsWith('.pdf'))) {
          const ext = path.extname(entry.name);
          const metadataPath = fullPath.replace(new RegExp(`\\${ext}$`), '.json');
          const cssPath = fullPath.replace(new RegExp(`\\${ext}$`), '.css');
          let metadata: FileMetadata | undefined;
          let cssRelativePath: string | undefined;

          if (existsSync(metadataPath)) {
            try {
              const metadataContent = await fs.readFile(metadataPath, 'utf-8');
              metadata = JSON.parse(metadataContent);
              // migration
              metadata!.tags = metadata?.tags.map((tag) => {
                if (typeof tag === 'object') {
                  // @ts-ignore
                  return tag.path;
                } else {
                  return tag;
                }
              }) ?? [];
              processedMetadata.add(path.basename(metadataPath));
            } catch (error) {
              console.error(`Failed to read metadata for ${entry.name}:`, error);
            }
          }

          if (ext === '.html' && existsSync(cssPath)) {
            cssRelativePath = path.relative(basePath, cssPath);
          }

          nodes.push({
            name: entry.name,
            path: relativePath,
            type: 'file',
            metadata,
            cssPath: cssRelativePath,
          });
        } else if (!entry.name.endsWith('.json') && !entry.name.endsWith('.css')) {
          nodes.push({
            name: entry.name,
            path: relativePath,
            type: 'file',
          });
        }
      }

      return nodes.sort((a, b) => {
        if (a.type === b.type && a.type === 'file') {
          return (a.metadata?.createdAt ?? 0) > (b.metadata?.createdAt ?? 0) ? 1 : -1;
        }
        if (a.type === 'folder') {
          return -1;
        }

        return 0;
      });
    };

    const structure = await readDirectory(dataFolder, dataFolder);
    return { success: true, structure };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('scan-all-tags', async () => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const tags = new Set<string>();

    const scanDirectory = async (dirPath: string): Promise<void> => {
      const entries = await fs.readdir(dirPath, { withFileTypes: true });

      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);

        let isDirectory = entry.isDirectory();
        let isFile = entry.isFile();

        // Handle symlinks by resolving their actual type
        if (entry.isSymbolicLink()) {
          try {
            const stats = await fs.stat(fullPath);
            isDirectory = stats.isDirectory();
            isFile = stats.isFile();
          } catch (error) {
            console.error(`Failed to resolve symlink ${entry.name}:`, error);
            continue;
          }
        }

        if (isDirectory) {
          await scanDirectory(fullPath);
        } else if (isFile && entry.name.endsWith('.json')) {
          try {
            const content = await fs.readFile(fullPath, 'utf-8');
            const metadata: FileMetadata = JSON.parse(content);

            if (metadata.tags && Array.isArray(metadata.tags)) {
              metadata.tags.forEach(tag => {
                // migration
                if (typeof tag === 'object') {
                  // @ts-ignore
                  tags.add(tag.path);
                } else {
                  tags.add(tag);
                }
              });
            }
            if (metadata.paragraphTags && Array.isArray(metadata.paragraphTags)) {
              metadata.paragraphTags.forEach(tag => tags.add(tag));
            }
          } catch (error) {
            continue;
          }
        }
      }
    };

    await scanDirectory(dataFolder);
    return { success: true, tags: Array.from(tags).sort() };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('toggle-zen-mode', async (_, enable: boolean) => {
  try {
    if (!mainWindow) {
      return { success: false, error: 'No window available' };
    }

    mainWindow.setFullScreen(enable);
    return { success: true, isZenMode: enable };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('get-zen-mode', async () => {
  try {
    if (!mainWindow) {
      return { success: false, error: 'No window available' };
    }

    const isZenMode = mainWindow.isFullScreen();
    return { success: true, isZenMode };
  } catch (error) {

    return { success: false, error: (error as Error).message };
  }
});

interface SearchResult {
  path: string;
  type: 'filename' | 'content' | 'metadata';
  matches: string[];
  metadata?: FileMetadata;
}

ipcMain.handle('search', async (_, searchString?: string, tags?: string[]) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const results: SearchResult[] = [];
    const hasSearchString = searchString && searchString.trim().length > 0;
    const hasTags = tags && tags.length > 0;

    if (!hasSearchString && !hasTags) {
      return { success: true, results: [] };
    }

    const searchLower = searchString?.toLowerCase() || '';

    const searchDirectory = async (dirPath: string, basePath: string): Promise<void> => {
      const entries = await fs.readdir(dirPath, { withFileTypes: true });

      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        const relativePath = path.relative(basePath, fullPath);

        let isDirectory = entry.isDirectory();
        let isFile = entry.isFile();

        // Handle symlinks by resolving their actual type
        if (entry.isSymbolicLink()) {
          try {
            const stats = await fs.stat(fullPath);
            isDirectory = stats.isDirectory();
            isFile = stats.isFile();
          } catch (error) {
            console.error(`Failed to resolve symlink ${entry.name}:`, error);
            continue;
          }
        }

        if (isDirectory) {
          await searchDirectory(fullPath, basePath);
        } else if (isFile) {
          const matches: string[] = [];
          let metadata: FileMetadata | undefined;

          if (entry.name.endsWith('.json')) {
            try {
              const content = await fs.readFile(fullPath, 'utf-8');
              const parsedMetadata: FileMetadata = JSON.parse(content);
              metadata = parsedMetadata;

              if (hasTags && parsedMetadata.tags) {
                const hasMatchingTag = tags.some(tag =>
                  parsedMetadata.tags.some(metaTag =>
                    metaTag.toLowerCase().includes(tag.toLowerCase())
                  )
                );

                if (hasMatchingTag) {
                  matches.push('metadata:tags');
                }
              }

              if (hasSearchString) {
                if (parsedMetadata.id?.toLowerCase().includes(searchLower)) {
                  matches.push('metadata:id');
                }
                if (parsedMetadata.tags?.some(tag => tag.toLowerCase().includes(searchLower))) {
                  matches.push('metadata:tags');
                }
              }

              if (matches.length > 0) {
                results.push({
                  path: relativePath,
                  type: 'metadata',
                  matches: [...new Set(matches)],
                  metadata: parsedMetadata,
                });
              }
            } catch (error) {
              continue;
            }
          } else if (entry.name.endsWith('.html') || entry.name.endsWith('.pdf')) {
            if (hasSearchString) {
              if (entry.name.toLowerCase().includes(searchLower)) {
                matches.push('filename');
              }

              if (entry.name.endsWith('.html')) {
                try {
                  const content = await fs.readFile(fullPath, 'utf-8');
                  if (content.toLowerCase().includes(searchLower)) {
                    matches.push('content');
                  }
                } catch (error) {
                  // skip content search on read error
                }
              }
            }

            const ext = path.extname(fullPath);
            const metadataPath = fullPath.replace(new RegExp(`\\${ext}$`), '.json');
            if (existsSync(metadataPath)) {
              try {
                const metadataContent = await fs.readFile(metadataPath, 'utf-8');
                const parsedFileMetadata: FileMetadata = JSON.parse(metadataContent);
                metadata = parsedFileMetadata;

                if (hasTags && parsedFileMetadata.tags) {
                  const hasMatchingTag = tags.some(tag =>
                    parsedFileMetadata.tags.some(metaTag =>
                      metaTag.toLowerCase().includes(tag.toLowerCase())
                    )
                  );

                  if (hasMatchingTag) {
                    matches.push('metadata:tags');
                  }
                }
              } catch (error) {
                // skip metadata on parse error
              }
            }

            if (matches.length > 0) {
              results.push({
                path: relativePath,
                type: matches.includes('content') ? 'content' : 'filename',
                matches: [...new Set(matches)],
                metadata,
              });
            }
          } else if (hasSearchString) {
            if (entry.name.toLowerCase().includes(searchLower)) {
              results.push({
                path: relativePath,
                type: 'filename',
                matches: ['filename'],
              });
            }
          }
        }
      }
    };

    await searchDirectory(dataFolder, dataFolder);
    return { success: true, results };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('create-notebook', async (_, parentPath: string, name: string) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    if (!name || name.trim().length === 0) {
      return { success: false, error: 'Notebook name is required' };
    }

    const sanitizedName = name.replace(/[/\\?%*:|"<>]/g, '-');
    const fullParentPath = path.join(dataFolder, parentPath);

    if (!(await isPathSafe(fullParentPath, dataFolder))) {
      return { success: false, error: 'Invalid path: path traversal detected' };
    }

    const notebookPath = path.join(fullParentPath, sanitizedName);

    if (existsSync(notebookPath)) {
      return { success: false, error: 'Notebook folder already exists' };
    }

    await fs.mkdir(notebookPath, { recursive: true });

    const relativePath = path.relative(dataFolder, notebookPath);
    return { success: true, path: relativePath };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('create-note', async (_, parentPath: string, name: string) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    if (!name || name.trim().length === 0) {
      return { success: false, error: 'Note name is required' };
    }

    const sanitizedName = name.replace(/[/\\?%*:|"<>]/g, '-');
    const fullParentPath = path.join(dataFolder, parentPath);

    if (!(await isPathSafe(fullParentPath, dataFolder))) {
      return { success: false, error: 'Invalid path: path traversal detected' };
    }

    await fs.mkdir(fullParentPath, { recursive: true });

    const htmlPath = path.join(fullParentPath, `${sanitizedName}.html`);
    const jsonPath = path.join(fullParentPath, `${sanitizedName}.json`);

    if (existsSync(htmlPath)) {
      return { success: false, error: 'Note already exists' };
    }

    const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${sanitizedName}</title>
</head>
<body>
  <h1>${sanitizedName}</h1>
  <p>Start writing your note here...</p>
</body>
</html>`;

    const metadata: FileMetadata = {
      id: Date.now().toString(),
      tags: [],
      createdAt: new Date().toISOString().split('T')[0],
    };

    await fs.writeFile(htmlPath, htmlContent, 'utf-8');
    await fs.writeFile(jsonPath, JSON.stringify(metadata, null, 2), 'utf-8');

    const relativeHtmlPath = path.relative(dataFolder, htmlPath);
    const relativeJsonPath = path.relative(dataFolder, jsonPath);

    return {
      success: true,
      htmlPath: relativeHtmlPath,
      id: metadata.id,
      jsonPath: relativeJsonPath,
    };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('delete-note', async (_, relativePath: string) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const fullPath = path.join(dataFolder, relativePath);
    if (!(await isPathSafe(fullPath, dataFolder))) {
      return { success: false, error: 'Invalid path: path traversal detected' };
    }

    if (!existsSync(fullPath)) {
      return { success: false, error: 'Note file does not exist' };
    }

    const ext = path.extname(fullPath);
    const jsonPath = fullPath.replace(new RegExp(`\\${ext}$`), '.json');
    const cssPath = fullPath.replace(new RegExp(`\\${ext}$`), '.css');

    await fs.unlink(fullPath);
    if (existsSync(jsonPath)) {
      await fs.unlink(jsonPath);
    }
    if (ext === '.html' && existsSync(cssPath)) {
      await fs.unlink(cssPath);
    }

    return { success: true };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('delete-notebook', async (_, relativePath: string) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const fullPath = path.join(dataFolder, relativePath);

    if (!(await isPathSafe(fullPath, dataFolder))) {
      return { success: false, error: 'Invalid path: path traversal detected' };
    }

    if (!existsSync(fullPath)) {
      return { success: false, error: 'Notebook folder does not exist' };
    }

    await fs.rm(fullPath, { recursive: true, force: true });

    return { success: true };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('rename-note', async (_, relativePath: string, newName: string) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const sanitizedNewName = newName.replace(/[/\\?%*:|"<>]/g, '-');
    const fullPath = path.join(dataFolder, relativePath);

    if (!(await isPathSafe(fullPath, dataFolder))) {
      return { success: false, error: 'Invalid path: path traversal detected' };
    }

    if (!existsSync(fullPath)) {
      return { success: false, error: 'Note file does not exist' };
    }

    const ext = path.extname(fullPath);
    const dirPath = path.dirname(fullPath);
    const newFilePath = path.join(dirPath, `${sanitizedNewName}${ext}`);
    const newJsonPath = path.join(dirPath, `${sanitizedNewName}.json`);
    const oldJsonPath = fullPath.replace(new RegExp(`\\${ext}$`), '.json');

    if (existsSync(newFilePath)) {
      return { success: false, error: 'A note with this name already exists' };
    }

    await fs.rename(fullPath, newFilePath);
    if (existsSync(oldJsonPath)) {
      await fs.rename(oldJsonPath, newJsonPath);
    }

    if (ext === '.html') {
      const newCssPath = path.join(dirPath, `${sanitizedNewName}.css`);
      const oldCssPath = fullPath.replace(/\.html$/, '.css');
      if (existsSync(oldCssPath)) {
        await fs.rename(oldCssPath, newCssPath);
      }
    }

    const relativeNewPath = path.relative(dataFolder, newFilePath);
    return { success: true, newPath: relativeNewPath };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('move-note', async (_, relativePath: string, targetNotebookPath: string) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const fullPath = path.join(dataFolder, relativePath);
    const targetDir = path.join(dataFolder, targetNotebookPath || '');

    if (!(await isPathSafe(fullPath, dataFolder)) || !(await isPathSafe(targetDir, dataFolder))) {
      return { success: false, error: 'Invalid path: path traversal detected' };
    }

    if (!existsSync(fullPath)) {
      return { success: false, error: 'Note file does not exist' };
    }

    await fs.mkdir(targetDir, { recursive: true });

    const ext = path.extname(fullPath);
    const baseName = path.basename(fullPath, ext);
    const newFilePath = path.join(targetDir, `${baseName}${ext}`);

    if (existsSync(newFilePath)) {
      return { success: false, error: 'A note with this name already exists in the target notebook' };
    }

    const oldJsonPath = fullPath.replace(new RegExp(`\\${ext}$`), '.json');
    const newJsonPath = path.join(targetDir, `${baseName}.json`);

    await fs.rename(fullPath, newFilePath);
    if (existsSync(oldJsonPath)) {
      await fs.rename(oldJsonPath, newJsonPath);
    }

    if (ext === '.html') {
      const oldCssPath = fullPath.replace(/\.html$/, '.css');
      if (existsSync(oldCssPath)) {
        await fs.rename(oldCssPath, path.join(targetDir, `${baseName}.css`));
      }
    }

    const relativeNewPath = path.relative(dataFolder, newFilePath);
    return { success: true, newPath: relativeNewPath };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('rename-notebook', async (_, relativePath: string, newName: string) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const sanitizedNewName = newName.replace(/[/\\?%*:|"<>]/g, '-');
    const fullPath = path.join(dataFolder, relativePath);

    if (!(await isPathSafe(fullPath, dataFolder))) {
      return { success: false, error: 'Invalid path: path traversal detected' };
    }

    if (!existsSync(fullPath)) {
      return { success: false, error: 'Notebook folder does not exist' };
    }

    const parentPath = path.dirname(fullPath);
    const newPath = path.join(parentPath, sanitizedNewName);

    if (existsSync(newPath)) {
      return { success: false, error: 'A notebook with this name already exists' };
    }

    await fs.rename(fullPath, newPath);

    const relativeNewPath = path.relative(dataFolder, newPath);
    return { success: true, newPath: relativeNewPath };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('upload-image', async (_event, imageData: string, fileName: string) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const assetsDir = path.join(dataFolder, 'assets');

    if (!existsSync(assetsDir)) {
      await fs.mkdir(assetsDir, { recursive: true });
    }

    const timestamp = Date.now();
    const sanitizedFileName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const uniqueFileName = `${timestamp}-${sanitizedFileName}`.toLowerCase();
    const filePath = path.join(assetsDir, uniqueFileName);

    const base64Data = imageData.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');

    await fs.writeFile(filePath, buffer);

    return {
      success: true,
      fileName: uniqueFileName,
      url: `image://${uniqueFileName}`,
    };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('upload-audio', async (_event, audioData: string, fileName: string) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const voiceDir = path.join(dataFolder, 'assets', 'voice');
    if (!existsSync(voiceDir)) {
      await fs.mkdir(voiceDir, { recursive: true });
    }

    const sanitizedFileName = (fileName || 'memo.wav').replace(/[^a-zA-Z0-9._-]/g, '_');
    const ext = path.extname(sanitizedFileName);
    const base = sanitizedFileName.slice(0, sanitizedFileName.length - ext.length);

    let uniqueName = sanitizedFileName;
    let counter = 1;
    while (existsSync(path.join(voiceDir, uniqueName))) {
      uniqueName = `${base}-${counter}${ext}`;
      counter++;
    }

    const base64Data = audioData.replace(/^data:audio\/\w+;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');
    await fs.writeFile(path.join(voiceDir, uniqueName), buffer);

    return {
      success: true,
      fileName: uniqueName,
      url: `voice://${uniqueName}`,
    };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('upload-video', async (_event, videoData: string, fileName: string) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    const videoDir = path.join(dataFolder, 'assets', 'video');
    if (!existsSync(videoDir)) {
      await fs.mkdir(videoDir, { recursive: true });
    }

    const sanitizedFileName = (fileName || 'video.mp4').replace(/[^a-zA-Z0-9._-]/g, '_');
    const ext = path.extname(sanitizedFileName);
    const base = sanitizedFileName.slice(0, sanitizedFileName.length - ext.length);

    let uniqueName = sanitizedFileName;
    let counter = 1;
    while (existsSync(path.join(videoDir, uniqueName))) {
      uniqueName = `${base}-${counter}${ext}`;
      counter++;
    }

    const base64Data = videoData.replace(/^data:video\/\w+;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');
    await fs.writeFile(path.join(videoDir, uniqueName), buffer);

    return {
      success: true,
      fileName: uniqueName,
      url: `video://${uniqueName}`,
    };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('delete-asset', async (_event, url: string) => {
  try {
    if (!dataFolder) {
      return { success: false, error: 'No data folder selected' };
    }

    let filePath: string | null = null;
    if (typeof url === 'string' && url.startsWith('voice://')) {
      const name = url.slice('voice://'.length).replace(/^\/+/, '');
      const candidate = path.join(dataFolder, 'assets', 'voice', name);
      if (candidate.startsWith(path.join(dataFolder, 'assets', 'voice'))) filePath = candidate;
    } else if (typeof url === 'string' && url.startsWith('video://')) {
      const name = url.slice('video://'.length).replace(/^\/+/, '');
      const candidate = path.join(dataFolder, 'assets', 'video', name);
      if (candidate.startsWith(path.join(dataFolder, 'assets', 'video'))) filePath = candidate;
    }

    if (!filePath) {
      return { success: false, error: 'Unsupported asset URL' };
    }
    if (!existsSync(filePath)) {
      return { success: true }; // already gone
    }
    await fs.unlink(filePath);
    return { success: true };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('transcribe-audio', async (_event, fileName: string) => {
  try {
    if (typeof fileName !== 'string' || fileName.length === 0) {
      return { success: false, error: 'File name is missing' };
    }

    const bindings = getVoskBindings();
    if (!bindings) {
      return { success: false, error: 'libvosk not found (run scripts/fetch-vosk-models.sh)' };
    }

    const modelPtr = getVoskModelPtr();
    if (!modelPtr) {
      return { success: false, error: 'Speech model not found (run scripts/fetch-vosk-models.sh)' };
    }

    const pcm = await readWavPcm(fileName);
    if (!pcm) {
      return { success: false, error: 'Voice memo not found' };
    }

    const recognizerPtr = bindings.recognizerNew(modelPtr, pcm.sampleRate);
    bindings.setWords(recognizerPtr, true);

    const CHUNK = 32000;
    let offset = 0;
    while (offset < pcm.pcm.length) {
      const end = Math.min(offset + CHUNK, pcm.pcm.length);
      bindings.acceptWaveform(recognizerPtr, pcm.pcm.subarray(offset, end), end - offset);
      offset = end;
    }

    const result = JSON.parse(bindings.finalResult(recognizerPtr));
    bindings.recognizerFree(recognizerPtr);

    const text = (result?.text || '').trim();
    if (!text) {
      return { success: false, error: 'Transcription returned no text' };
    }

    // Word timings + prosody for punctuation restoration.
    const words = (result?.result || [])
      .map((w: any) => ({ word: w?.word || '', start: Number(w?.start) || 0, end: Number(w?.end) || 0 }))
      .filter((w: any) => w.word);
    const prosody = computeProsody(pcm.pcm, pcm.sampleRate, words);

    return { success: true, text, words, prosody };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('get-digikam-tags', async (_event, dbPath: string) => {
  let db: Database.Database | null = null;

  try {
    if (!existsSync(dbPath)) {
      return { success: false, error: 'Database file not found' };
    }

    db = new Database(dbPath, { readonly: true, fileMustExist: true });

    const query = `
      SELECT id, pid as parentId, name
      FROM Tags
      ORDER BY pid, name
    `;
    const stmt = db.prepare(query);
    const tags = stmt.all();

    return { success: true, tags };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  } finally {
    if (db) {
      try {
        db.close();
      } catch (closeError) {
        console.error('Error closing database:', closeError);
      }
    }
  }
});

ipcMain.handle('get-digikam-images-by-tag', async (_event, dbPath: string, tagId: number, limit: number = 10) => {
  let db: Database.Database | null = null;

  try {
    if (!existsSync(dbPath)) {
      return { success: false, error: 'Database file not found' };
    }

    db = new Database(dbPath, { readonly: true, fileMustExist: true });

    const query = `
      SELECT DISTINCT
        i.id,
        i.name,
        al.relativePath,
        ar.specificPath,
        it.tagid
      FROM Images i
      INNER JOIN ImageTags it ON i.id = it.imageid
      INNER JOIN Albums al ON i.album = al.id
      INNER JOIN AlbumRoots ar ON ar.id = 1
      WHERE it.tagid=?
      ORDER BY i.modificationDate ASC
      LIMIT ?
    `;

    const stmt = db.prepare(query);
    const images = stmt.all(tagId, limit);

    return { success: true, images };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  } finally {
    if (db) {
      try {
        db.close();
      } catch (closeError) {
        console.error('Error closing database:', closeError);
      }
    }
  }
});

ipcMain.handle('attach-images', async (_event, dbPath: string, absolutePaths: string[]) => {
  let db: Database.Database | null = null;
  try {
    const roots: string[] = [];
    if (dbPath && existsSync(dbPath)) {
      db = new Database(dbPath, { readonly: true, fileMustExist: true });
      const rows = db.prepare('SELECT DISTINCT specificPath FROM AlbumRoots').all() as Array<{ specificPath: string }>;
      roots.push(...rows.map((row) => path.resolve(row.specificPath)).filter(Boolean));
    }

    const assetsDir = path.join(dataFolder, 'assets');
    if (!existsSync(assetsDir)) {
      await fs.mkdir(assetsDir, { recursive: true });
    }

    let copyIndex = 0;
    const images = await Promise.all(
      absolutePaths.map(async (absolutePath) => {
        const resolved = path.resolve(absolutePath);
        const root = roots.find((candidate) => resolved === candidate || resolved.startsWith(candidate + path.sep));
        if (root) {
          return { linked: true, url: `file://${resolved}` };
        }
        const fileName = path.basename(resolved);
        const sanitized = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
        const unique = `${Date.now()}-${copyIndex++}-${sanitized}`.toLowerCase();
        await fs.copyFile(resolved, path.join(assetsDir, unique));
        return { linked: false, url: `image://${unique}` };
      }),
    );

    return { success: true, images };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // already closed
      }
    }
  }
});

const openLogFile = async () => {
  try {
    const logFile = logger.getLogFile();
    await shell.openPath(logFile);
    return { success: true };
  } catch (error) {
    console.error('Failed to open log file:', error);
    return { success: false, error: (error as Error).message };
  }
};
ipcMain.handle('open-log-file', openLogFile);

interface ReindexResult {
  FilesScanned?: number;
  FilesIndexed?: number;
  FilesSkipped?: number;
  FilesRemoved?: number;
  ParagraphsNew?: number;
}

/**
 * Spawn the `solo-search index` binary and stream its stdout. Progress lines
 * "[X/Y]" are forwarded to the renderer via the `reindex-progress` channel so
 * the Search page can drive a progress bar. The trailing JSON line is parsed
 * as the run summary and returned to the caller.
 */
const runReindex = (extraArgs: string[]): Promise<{ success: boolean; result?: ReindexResult; error?: string }> => {
  return new Promise((resolve) => {
    if (!dataFolder) {
      resolve({ success: false, error: 'No data folder selected' });
      return;
    }

    const bin = resolveSearchBinary();
    const modelDir = resolveModelDir();
    const args = ['index', '--root', dataFolder, '--progress-stdout', ...extraArgs];
    if (modelDir) {
      args.push('--model-dir', modelDir);
    }

    let child;
    try {
      child = spawn(bin, args, { windowsHide: true, env: searchRuntimeEnv() });
    } catch (error) {
      resolve({ success: false, error: (error as Error).message });
      return;
    }

    let stdoutBuffer = '';
    let stderrBuffer = '';
    let lastJsonLine: string | null = null;

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString();
      let newlineIndex: number;
      while ((newlineIndex = stdoutBuffer.indexOf('\n')) !== -1) {
        const line = stdoutBuffer.slice(0, newlineIndex).trim();
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        if (!line) continue;

        const progressMatch = line.match(/^\[(\d+)\/(\d+)\]/);
        if (progressMatch) {
          const processed = Number(progressMatch[1]);
          const total = Number(progressMatch[2]);
          mainWindow?.webContents.send('reindex-progress', { processed, total });
        } else {
          // Non-progress stdout lines are candidate JSON (the final summary).
          lastJsonLine = line;
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrBuffer += chunk.toString();
    });

    child.on('error', (error) => {
      resolve({ success: false, error: error.message });
    });

    child.on('close', (code) => {
      // Flush any trailing JSON that arrived without a final newline.
      const remaining = stdoutBuffer.trim();
      if (remaining && !remaining.startsWith('[')) {
        lastJsonLine = remaining;
      }

      if (code !== 0) {
        resolve({
          success: false,
          error: stderrBuffer.trim() || `solo-search exited with code ${code}`,
        });
        return;
      }

      let result: ReindexResult | undefined;
      if (lastJsonLine) {
        try {
          result = JSON.parse(lastJsonLine);
        } catch {
          // Non-fatal: indexing succeeded but summary was unparseable.
        }
      }
      resolve({ success: true, result });
    });
  });
};

// Full re-index of every note under the data folder, with progress events.
ipcMain.handle('reindex-all', async () => {
  return runReindex([]);
});

// Incremental re-index (or removal) of a single note. `relativePath` points at
// the note file relative to the data folder; if it no longer exists the binary
// drops its index entry.
ipcMain.handle('reindex-note', async (_, relativePath: string) => {
  if (!dataFolder) {
    return { success: false, error: 'No data folder selected' };
  }
  const fullPath = path.join(dataFolder, relativePath);
  return runReindex(['--file', fullPath, '--quiet']);
});

interface SemanticSearchResult {
  filePath: string;
  paragraphIndex: number;
  tag: string;
  text: string;
  paragraphTags: string[];
  fileTags: string[];
  noteId: string;
  fileCreatedAt: string;
  score?: number;
  semanticScore?: number;
  lexicalScore?: number;
  tagMatched?: boolean;
}

interface SemanticSearchResponse {
  mode: string;
  query?: string;
  tagExpr?: string;
  count: number;
  results: SemanticSearchResult[];
}

/**
 * Spawn the `solo-search query` binary and capture its JSON output.
 */
const runSemanticSearch = async (queryText?: string, tagsExpr?: string): Promise<{ success: boolean; result?: SemanticSearchResponse; error?: string }> => {
  if (!dataFolder) {
    return { success: false, error: 'No data folder selected' };
  }

  const bin = resolveSearchBinary();
  const modelDir = resolveModelDir();
  
  // Build arguments for solo-search query
  const args = ['query', '--root', dataFolder];
  if (modelDir) {
    args.push('--model-dir', modelDir);
  }
  if (queryText && queryText.trim()) {
    args.push('--query', queryText.trim());
  }
  if (tagsExpr && tagsExpr.trim()) {
    args.push('--tags', tagsExpr.trim());
  }
  
  // Set a reasonable limit for results
  // args.push('--limit', '100');

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, { windowsHide: true, env: searchRuntimeEnv() });
    } catch (error) {
      resolve({ success: false, error: (error as Error).message });
      return;
    }

    let stdoutBuffer = '';
    let stderrBuffer = '';

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString();
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrBuffer += chunk.toString();
    });

    child.on('error', (error) => {
      resolve({ success: false, error: error.message });
    });

    child.on('close', (code) => {
      if (code !== 0) {
        resolve({
          success: false,
          error: stderrBuffer.trim() || `solo-search exited with code ${code}`,
        });
        return;
      }

      try {
        const result: SemanticSearchResponse = JSON.parse(stdoutBuffer.trim());
        resolve({ success: true, result });
      } catch (parseError) {
        resolve({
          success: false,
          error: `Failed to parse search results: ${parseError instanceof Error ? parseError.message : String(parseError)}`
        });
      }
    });
  });
};

// Handle semantic search requests
ipcMain.handle('search-semantic', async (_, queryText?: string, tagsExpr?: string) => {
  return runSemanticSearch(queryText, tagsExpr);
});
ipcMain.handle('check-for-updates', async () => {
  try {
    await updateManager.manualCheckForUpdates();
    return { success: true };
  } catch (error) {
    console.error('Failed to check for updates:', error);
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('download-update', async () => {
  try {
    updateManager.downloadUpdate();
    return { success: true };
  } catch (error) {
    console.error('Failed to download update:', error);
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('install-update', async () => {
  try {
    updateManager.quitAndInstall();
    return { success: true };
  } catch (error) {
    console.error('Failed to install update:', error);
    return { success: false, error: (error as Error).message };
  }
});
