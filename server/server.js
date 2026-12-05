'use strict';
// Zoo Phonics server: serves the game and keeps each family's progress, so every device shares it.
// No dependencies. Progress lives in DATA_DIR/progress/<FAMILYCODE>.json (the previous copy in .prev.json).
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 8080;
const PUBLIC = path.join(__dirname, 'public');
const DATA = path.join(process.env.DATA_DIR || '/data', 'progress');
const MAX_BODY = 128 * 1024;
const CODE = /^[A-Z0-9]{8,16}$/;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.mp3': 'audio/mpeg', '.png': 'image/png', '.md': 'text/plain; charset=utf-8',
};
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };

fs.mkdirSync(DATA, { recursive: true });

// Small per-IP limit on the progress API: plenty for a family, slow for anyone guessing codes.
const hits = new Map();
function limited(ip) {
  const now = Date.now(), h = hits.get(ip) || { n: 0, reset: now + 10 * 60e3 };
  if (now > h.reset) { h.n = 0; h.reset = now + 10 * 60e3; }
  h.n++; hits.set(ip, h);
  if (hits.size > 5000) hits.clear();
  return h.n > 300;
}

function send(res, status, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, { 'Content-Length': buf.length, ...headers });
  res.end(res.req.method === 'HEAD' ? undefined : buf);
}
const json = (res, status, obj) => send(res, status, obj, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS });

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }

function progress(req, res, code) {
  if (req.method === 'OPTIONS') return send(res, 204, '', CORS);
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (limited(ip)) return json(res, 429, { error: 'slow down' });
  code = decodeURIComponent(code).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!CODE.test(code)) return json(res, 400, { error: 'bad family code' });
  const file = path.join(DATA, code + '.json');

  if (req.method === 'GET') {
    const saved = readJson(file);
    return saved ? json(res, 200, saved) : json(res, 404, { error: 'no progress yet' });
  }
  if (req.method !== 'PUT') return json(res, 405, { error: 'method not allowed' });

  let size = 0; const chunks = [];
  req.on('data', c => { size += c.length; if (size > MAX_BODY) { json(res, 413, { error: 'too large' }); req.destroy(); } else chunks.push(c); });
  req.on('end', () => {
    if (res.writableEnded) return;
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, { error: 'not JSON' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.sounds !== 'object' || !Number.isFinite(body.updatedAt)) {
      return json(res, 400, { error: 'not Zoo Phonics progress' });
    }
    const current = readJson(file);
    // Last writer wins by the time the progress changed; an older copy from another device is refused,
    // and the newer saved copy is sent back so that device can catch up.
    if (current && Number(current.updatedAt) > body.updatedAt) return json(res, 409, current);
    try {
      if (current) fs.copyFileSync(file, path.join(DATA, code + '.prev.json'));
      const tmp = file + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(body));
      fs.renameSync(tmp, file);
    } catch (e) {
      console.error('save failed', code, e.message);
      return json(res, 500, { error: 'could not save' });
    }
    json(res, 200, { ok: true, updatedAt: body.updatedAt });
  });
}

function serveFile(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed');
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  try { rel = decodeURIComponent(rel); } catch { return send(res, 400, 'bad path'); }
  const file = path.resolve(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, 'not found');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'not found');
    const ext = path.extname(file).toLowerCase();
    // The page and its service worker must always revalidate so updates arrive; the rest can be cached a while.
    const cache = ext === '.html' || rel === 'sw.js' || ext === '.webmanifest' ? 'no-cache' : 'public, max-age=3600';
    fs.readFile(file, (e, buf) => e ? send(res, 500, 'read error')
      : send(res, 200, buf, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' }));
  });
}

http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname === '/healthz') return send(res, 200, 'ok', { 'Content-Type': 'text/plain' });
  const m = pathname.match(/^\/api\/progress\/([^/]+)$/);
  if (m) return progress(req, res, m[1]);
  serveFile(req, res, pathname);
}).listen(PORT, process.env.HOST || undefined, () => console.log(`Zoo Phonics on :${PORT}, progress in ${DATA}`));
