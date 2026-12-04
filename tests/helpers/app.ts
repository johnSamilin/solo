import { _electron as electron, type ElectronApplication, type Page, type TestInfo } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { copyDir, dumpWorkspace, fixturePath, normalizeDump, type WorkspaceDump } from './workspace';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const ELECTRON_APP_DIR = path.join(REPO_ROOT, 'native-clients', 'electron');

function electronExecutable(): string {
  // Resolve the electron binary installed for the native client package.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const requireElectron = require('module').createRequire(path.join(ELECTRON_APP_DIR, 'package.json'));
  const resolved: string = requireElectron('electron');
  return resolved;
}

export interface LaunchOptions {
  /** Fixture workspace name under tests/fixtures/workspaces/, or an absolute dir (e.g. repo plans/). */
  fixture?: string;
  /** Extra env for the Electron process. */
  env?: Record<string, string>;
  /** Reuse dirs from a previous launch (relaunch scenarios, ZEN-02). */
  dirs?: { dataDir: string; userDataDir: string };
}

export interface SoloApp {
  electronApp: ElectronApplication;
  page: Page;
  dataDir: string;
  userDataDir: string;
  seedDump: WorkspaceDump;
  close(): Promise<void>;
  /** Dump the live workspace, normalized against the seed snapshot. */
  dump(): WorkspaceDump;
  /** Unnormalized dump (for identity assertions on moved/renamed files). */
  rawDump(): WorkspaceDump;
}

let tmpRoot: string;

export function makeTmpRoot(): string {
  if (!tmpRoot) tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-e2e-'));
  return tmpRoot;
}

export async function launchSolo(testInfo: TestInfo, options: LaunchOptions = {}): Promise<SoloApp> {
  const runDir = path.join(makeTmpRoot(), `${testInfo.title.replace(/[^\w-]+/g, '_')}-${Date.now()}`);
  const dataDir = options.dirs?.dataDir ?? path.join(runDir, 'data');
  const userDataDir = options.dirs?.userDataDir ?? path.join(runDir, 'userData');
  fs.mkdirSync(userDataDir, { recursive: true });

  let seedDump: WorkspaceDump = {};
  if (options.dirs) {
    // relaunch scenario: reuse the workspace as-is, seed = its current state
    seedDump = dumpWorkspace(dataDir);
  } else if (options.fixture) {
    const src = path.isAbsolute(options.fixture) ? options.fixture : fixturePath(options.fixture);
    fs.mkdirSync(dataDir, { recursive: true });
    copyDir(src, dataDir);
    seedDump = dumpWorkspace(dataDir);
  } else {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const electronApp = await electron.launch({
    executablePath: electronExecutable(),
    args: [ELECTRON_APP_DIR, '--lang=en-US'],
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      SOLO_NO_DEVTOOLS: '1',
      SOLO_DATA_DIR: dataDir,
      SOLO_USER_DATA_DIR: userDataDir,
      ...options.env,
    },
  });

  const page = await electronApp.firstWindow();
  // Force English UI regardless of the host locale (selectors rely on hardcoded
  // English titles/attributes; sidebar dropdown order is stable per flag profile).
  page.setDefaultTimeout(15_000);
  await page.waitForSelector('.sidebar, .empty-state, .editor-body', { timeout: 30_000 });

  const handle: SoloApp = {
    electronApp,
    page,
    dataDir,
    userDataDir,
    seedDump,
    dump: () => normalizeDump(dumpWorkspace(dataDir), seedDump, dataDir),
    rawDump: () => dumpWorkspace(dataDir),
    close: async () => {
      await electronApp.close().catch(() => undefined);
    },
  };

  // On failure, attach the corrupted workspace — the best debugging evidence.
  return handle;
}

/** Attach the workspace dir path + dump to the report (called from afterEach on failure). */
export async function attachWorkspaceOnFailure(app: SoloApp | undefined, testInfo: TestInfo): Promise<void> {
  if (!app || !testInfo.status || testInfo.status === 'passed') return;
  await testInfo.attach('workspace dump', {
    body: JSON.stringify(dumpWorkspace(app.dataDir), null, 2),
    contentType: 'application/json',
  });
  await testInfo.attach('workspace path', { body: app.dataDir, contentType: 'text/plain' });
}
