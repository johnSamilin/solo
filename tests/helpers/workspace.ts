import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

/**
 * Workspace snapshot harness (plans/Testing.html §3).
 *
 * A workspace dump is a canonical JSON view of a real directory:
 *   { [relativePath]: { type, children? | html? | metadata? | sha256+size } }
 *
 * Normalization (applied when comparing against a seed snapshot):
 *  - files that did NOT exist in the seed get createdAt/updatedAt -> "<TS>" and id -> "<ID>"
 *    (seeded files keep their fixed timestamps, so accidental rewrites are still caught);
 *  - absolute temp-dir prefixes are replaced with "<DATA>";
 *  - keys and directory children are sorted.
 */

export type DumpNode =
  | { type: 'folder'; children: string[] }
  | { type: 'html'; html: string; metadata?: Record<string, unknown> }
  | { type: 'json'; json: unknown }
  | { type: 'binary'; sha256: string; size: number };

export type WorkspaceDump = Record<string, DumpNode>;

export function copyDir(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
    else if (entry.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to);
  }
}

export function dumpWorkspace(dir: string, base = dir): WorkspaceDump {
  const dump: WorkspaceDump = {};
  const walk = (current: string) => {
    const names = fs.readdirSync(current).sort();
    const rel = path.relative(base, current);
    if (rel) dump[normalizeKey(rel)] = { type: 'folder', children: names };
    for (const name of names) {
      const full = path.join(current, name);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) {
        walk(full);
        continue;
      }
      const key = normalizeKey(path.relative(base, full));
      if (name.endsWith('.html')) {
        const html = fs.readFileSync(full, 'utf-8').replace(/\r\n/g, '\n');
        const metaPath = full.replace(/\.html$/, '.json');
        dump[key] = {
          type: 'html',
          html,
          metadata: fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf-8')) : undefined,
        };
      } else if (name.endsWith('.json')) {
        // sidecars are reported inside their .html entry; skip orphans only
        const htmlPath = full.replace(/\.json$/, '.html');
        if (!fs.existsSync(htmlPath)) dump[key] = { type: 'json', json: JSON.parse(fs.readFileSync(full, 'utf-8')) };
      } else {
        const buf = fs.readFileSync(full);
        dump[key] = { type: 'binary', sha256: crypto.createHash('sha256').update(buf).digest('hex'), size: buf.length };
      }
    }
  };
  walk(dir);
  return dump;
}

function normalizeKey(rel: string): string {
  return rel.split(path.sep).join('/');
}

/**
 * Normalize volatile metadata against the seed snapshot:
 *  - files present in the seed keep their seeded createdAt/id (forced), so any
 *    rewrite of identity is still caught;
 *  - files created during the run get createdAt "<TS>" / id "<ID>";
 *  - updatedAt is always dropped (it changes on every save and carries no signal);
 *  - absolute temp-dir prefixes inside html become "<DATA>".
 * Applied identically to actual and expected dumps, so golden dirs may omit
 * updatedAt and use placeholders for created/moved files.
 */
export function normalizeDump(dump: WorkspaceDump, seed: WorkspaceDump, dataDir?: string): WorkspaceDump {
  const out: WorkspaceDump = {};
  for (const key of Object.keys(dump).sort()) {
    let node = dump[key];
    if (node.type === 'html' && node.metadata) {
      const meta = { ...(node.metadata as Record<string, unknown>) };
      const seeded = seed[key]?.type === 'html' ? (seed[key] as { metadata?: Record<string, unknown> }).metadata : undefined;
      delete meta.updatedAt;
      if (seeded) {
        if ('createdAt' in meta) meta.createdAt = seeded.createdAt ?? '<TS>';
        if ('id' in meta) meta.id = seeded.id ?? '<ID>';
      } else {
        if ('createdAt' in meta) meta.createdAt = '<TS>';
        if ('id' in meta) meta.id = '<ID>';
      }
      node = { ...node, metadata: meta };
    }
    if (node.type === 'html' && dataDir) {
      node = { ...node, html: node.html.split(dataDir).join('<DATA>') };
    }
    out[key] = node;
  }
  return out;
}

/**
 * Assert two dumps are equal, returning a readable diff fragment on mismatch.
 * Used as: expect(normalizeDump(actual, seed)).toEqual(normalizeDump(expected, seed))
 */
export function diffDumps(actual: WorkspaceDump, expected: WorkspaceDump): string | null {
  const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
  const problems: string[] = [];
  for (const key of [...keys].sort()) {
    const a = actual[key];
    const e = expected[key];
    if (!a) { problems.push(`missing in actual: ${key}`); continue; }
    if (!e) { problems.push(`unexpected in actual: ${key}`); continue; }
    const as = JSON.stringify(a);
    const es = JSON.stringify(e);
    if (as !== es) problems.push(`differs: ${key}\n  actual:   ${as.slice(0, 300)}\n  expected: ${es.slice(0, 300)}`);
  }
  return problems.length ? problems.join('\n') : null;
}

export const FIXTURES_DIR = path.resolve(__dirname, '..', 'fixtures');

export function fixturePath(name: string): string {
  return path.join(FIXTURES_DIR, 'workspaces', name);
}

/** Normalized dump of a golden expected workspace dir (same seed/normalization as actual). */
export function expectedDump(seed: WorkspaceDump, fixtureName: string, dataDir?: string): WorkspaceDump {
  return normalizeDump(dumpWorkspace(fixturePath(fixtureName)), seed, dataDir);
}
