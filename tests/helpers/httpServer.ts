import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { AddressInfo } from 'net';

/**
 * Local HTTP fixture server for read-later cases (plans/Testing.html §2.6).
 * `fetchUrl` runs in the Electron main process, so page.route() cannot intercept it;
 * a real local server keeps the cases deterministic and offline-safe.
 */
export interface FixtureServer {
  baseUrl: string;
  close(): Promise<void>;
}

export async function startFixtureServer(): Promise<FixtureServer> {
  const httpDir = path.resolve(__dirname, '..', 'fixtures', 'http');
  const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    if (url.startsWith('/500')) {
      res.statusCode = 500;
      res.end('boom');
      return;
    }
    if (url.startsWith('/timeout')) {
      // never responds within test timeouts
      return;
    }
    const file = path.join(httpDir, url === '/' ? 'article.html' : url.replace(/^\/+/, ''));
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(fs.readFileSync(file));
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
