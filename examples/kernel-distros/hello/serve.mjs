// SPDX-License-Identifier: Apache-2.0
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function serve(port = 0, tests = false) {
  const base = fileURLToPath(new URL('./dist', import.meta.url));
  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const file = resolve(base, '.' + (pathname === '/' ? '/index.html' : pathname));
      if (!file.startsWith(base + sep)) throw new Error('Outside example');
      const bytes = tests && pathname === '/tests/scenarios.js'
        ? await readFile(new URL('./tests/scenarios.js', import.meta.url)) : await readFile(file);
      res.setHeader('Content-Type', file.endsWith('.html') ? 'text/html' : 'text/javascript');
      res.end(bytes);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', ok); });
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = await serve(Number(process.env.PORT || 4173));
  console.log('Hello Notes at http://127.0.0.1:' + server.address().port);
}
