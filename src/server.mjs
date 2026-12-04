import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.mjs';
import { withLock, requireThat, safeRelative } from './io.mjs';
import { createRun, bind, executeRun, review } from './runtime.mjs';
import { builtinWorkflow, importSamples, seedDemo, state, inspectNode } from './service.mjs';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web');
const mime = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.tsv':'text/plain; charset=utf-8', '.mtx':'text/plain; charset=utf-8' };
function json(res, status, data) { res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); }
async function body(req) {
  requireThat(req.headers['content-type']?.startsWith('application/json'), 'JSON request required');
  let value = ''; for await (const chunk of req) { value += chunk; requireThat(Buffer.byteLength(value) <= 1024 * 1024, 'Request too large'); }
  return JSON.parse(value);
}
export function createServer(workspace) {
  const store = new Store(workspace);
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
    try {
      const port = server.address()?.port;
      const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      requireThat(hosts.includes(req.headers.host), 'Localhost Host required');
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method === 'POST') {
        const origin = req.headers.origin;
        requireThat(origin === `http://${req.headers.host}`, 'Same-origin request required');
        const data = await body(req);
        const result = await withLock(store.root, async () => {
          if (url.pathname === '/api/demo') return seedDemo(store);
          if (url.pathname === '/api/import') return importSamples(store, data);
          if (url.pathname === '/api/create') {
            const def = await builtinWorkflow(data.template);
            const run = await createRun(store, def, data.params ?? {});
            if (data.artifact_id) await bind(store, run.id, data.template === 'qc' ? 'raw_counts' : 'filtered_counts', data.artifact_id);
            return store.run(run.id);
          }
          if (url.pathname === '/api/bind') return bind(store, data.run_id, data.slot, data.artifact_id);
          if (url.pathname === '/api/run') return executeRun(store, data.run_id);
          if (url.pathname === '/api/review') return review(store, data.run_id, data.step_id ?? 'review_qc', data);
          throw new Error('Unknown action');
        });
        return json(res, 200, result);
      }
      requireThat(req.method === 'GET', 'Method not allowed');
      if (url.pathname === '/api/state') return json(res, 200, await state(store));
      if (url.pathname === '/api/node') return json(res, 200, await inspectNode(store, url.searchParams.get('run'), url.searchParams.get('kind'), url.searchParams.get('id')));
      if (url.pathname === '/api/file') {
        const artifactId = url.searchParams.get('artifact');
        const artifact = await store.verify(artifactId);
        const relative = url.searchParams.get('path');
        requireThat(Object.hasOwn(artifact.files, relative), 'Unknown artifact file');
        const file = safeRelative(store.data(artifactId), relative);
        const stat = await fs.stat(file);
        requireThat(stat.size <= 2 * 1024 * 1024, 'File too large for browser preview (2 MiB limit); inspect it locally');
        requireThat(['.html','.json','.tsv','.mtx','.txt'].includes(path.extname(file)), 'Binary preview unsupported');
        res.writeHead(200, { 'Content-Type': mime[path.extname(file)] ?? 'text/plain; charset=utf-8' });
        return res.end(await fs.readFile(file));
      }
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      requireThat(['index.html','app.js','demo-api.js','style.css'].includes(name), 'Not found');
      res.writeHead(200, { 'Content-Type': mime[path.extname(name)] }); res.end(await fs.readFile(path.join(webRoot, name)));
    } catch (error) {
      if (!res.headersSent) json(res, error.code === 'ENOENT' ? 404 : 400, { error: error.message });
      else res.end();
    }
  });
  return server;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), options = {};
  while (args.length) { const key = args.shift(); requireThat(['--workspace','--port'].includes(key) && args.length, 'Use --workspace DIR --port NUMBER'); options[key.slice(2)] = args.shift(); }
  const port = Number(options.port ?? 4318);
  requireThat(Number.isSafeInteger(port) && port >= 1024 && port <= 65535, 'Port must be 1024–65535');
  const server = createServer(options.workspace ?? '.labflow');
  server.on('error', error => { console.error(error.message); process.exitCode = 1; });
  server.listen(port, '127.0.0.1', () => console.log(`Labflow: http://127.0.0.1:${port}\nWorkspace: ${path.resolve(options.workspace ?? '.labflow')}\nLocal single-user prototype; Ctrl+C to stop.`));
}
