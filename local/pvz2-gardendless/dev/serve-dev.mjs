#!/usr/bin/env node
// Dev static server for the PvZ2 Gardendless co-op prototype.
// Same as ../serve.mjs (serves site/), plus:
//   * `/` / `/index.html` gets `<script type="module" src="/__coop__/coop.js"></script>`
//     injected right before `</body>`.
//   * `/__coop__/*` is mapped to <repo>/adapters/pvz2-gardendless/web/* (coop.js lives there).
// Usage: node local/pvz2-gardendless/dev/serve-dev.mjs [port] [--host 127.0.0.1] [--verbose]
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SITE = path.join(HERE, '..', 'site');
const ADAPTER_WEB = path.join(REPO_ROOT, 'adapters', 'pvz2-gardendless', 'web');
const args = process.argv.slice(2);
const port = Number(args.find(a => /^\d+$/.test(a)) || process.env.PORT || 8125);
const hostIdx = args.indexOf('--host');
const host = hostIdx >= 0 ? args[hostIdx + 1] : '127.0.0.1';
const verbose = args.includes('--verbose');
const INJECT = '<script type="module" src="/__coop__/coop.js"></script>\n';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.cjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.wasm': 'application/wasm', '.bin': 'application/octet-stream', '.cconb': 'application/octet-stream',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.astc': 'application/octet-stream', '.pkm': 'application/octet-stream', '.pvr': 'application/octet-stream',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.flac': 'audio/flac',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.xml': 'application/xml', '.webmanifest': 'application/manifest+json'
};

function notFound(res, rel) {
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end('404 Not Found: ' + rel + '\n');
}

function respondInjectedIndex(req, res) {
  let html;
  try { html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8'); }
  catch { return notFound(res, '/index.html'); }
  if (!html.includes('/__coop__/coop.js')) {
    html = html.includes('</body>') ? html.replace('</body>', INJECT + '</body>') : html + INJECT;
  }
  const buf = Buffer.from(html, 'utf8');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': buf.length, 'cache-control': 'no-store' });
  if (req.method === 'HEAD') return res.end();
  res.end(buf);
}

const server = http.createServer((req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    let rel = decodeURIComponent(u.pathname);
    // co-op adapter assets (coop.js and anything else under adapters/pvz2-gardendless/web)
    if (rel === '/__coop__' || rel.startsWith('/__coop__/')) {
      let sub = rel.slice('/__coop__'.length);
      if (!sub || sub === '/') sub = '/coop.js';
      const file = path.normalize(path.join(ADAPTER_WEB, sub));
      if (!file.startsWith(ADAPTER_WEB)) { res.writeHead(403); return res.end('forbidden'); }
      let st; try { st = fs.statSync(file); } catch { st = null; }
      if (!st || !st.isFile()) { if (verbose) console.log('404', req.method, rel); return notFound(res, rel); }
      const buf = fs.readFileSync(file);
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'content-length': buf.length, 'cache-control': 'no-store' });
      if (req.method === 'HEAD') return res.end();
      return res.end(buf);
    }
    if (rel === '/favicon.ico') { res.writeHead(204, { 'cache-control': 'no-store' }); return res.end(); }
    // Round-3 data files: package-root levels.json / levels-catalog.json (platform writes them
    // into adapters/pvz2-gardendless/web; dev falls back to dev/levels-catalog.json).
    if (rel === '/levels.json' || rel === '/levels-catalog.json') {
      const cands = [path.join(ADAPTER_WEB, rel.slice(1))];
      if (rel === '/levels-catalog.json') cands.push(path.join(HERE, 'levels-catalog.json'));
      for (const f of cands) {
        let st; try { st = fs.statSync(f); } catch { st = null; }
        if (st && st.isFile()) {
          const buf = fs.readFileSync(f);
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': buf.length, 'cache-control': 'no-store' });
          if (req.method === 'HEAD') return res.end();
          return res.end(buf);
        }
      }
      return notFound(res, rel);
    }
    if (rel.endsWith('/')) rel += 'index.html';
    if (rel === '/index.html') return respondInjectedIndex(req, res);
    let file = path.normalize(path.join(SITE, rel));
    if (!file.startsWith(SITE)) { res.writeHead(403); return res.end('forbidden'); }
    let st; try { st = fs.statSync(file); } catch { st = null; }
    if (st && st.isDirectory()) { file = path.join(file, 'index.html'); try { st = fs.statSync(file); } catch { st = null; } }
    if (!st || !st.isFile()) {
      if (verbose) console.log('404', req.method, rel);
      return notFound(res, rel);
    }
    const ext = path.extname(file).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-cache' };
    const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (range && (range[1] !== '' || range[2] !== '')) {
      let start = range[1] === '' ? Math.max(0, st.size - Number(range[2])) : Number(range[1]);
      let end = range[1] !== '' && range[2] !== '' ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
      if (range[1] === '' && range[2] !== '') end = st.size - 1;
      if (start > end || start >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
      headers['content-range'] = `bytes ${start}-${end}/${st.size}`;
      headers['content-length'] = end - start + 1;
      if (verbose) console.log('206', req.method, rel, headers['content-range']);
      res.writeHead(206, headers);
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    headers['content-length'] = st.size;
    if (verbose) console.log('200', req.method, rel, st.size);
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (verbose) console.log('ERR', e.message);
    res.writeHead(500); res.end('500 ' + e.message);
  }
});
server.listen(port, host, () => {
  console.log(`PvZ2 dev server (coop injected): http://${host}:${port}/`);
  console.log(`site: ${SITE}`);
  console.log(`coop.js: ${path.join(ADAPTER_WEB, 'coop.js')}`);
});
