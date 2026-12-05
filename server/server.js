'use strict';
// Zoo Phonics server: serves the game and keeps the one player's progress, so every device shares it.
// No dependencies. Progress lives in DATA_DIR/progress/progress.json; the copy it replaced is progress.prev.json,
// and an hourly snapshot goes to DATA_DIR/progress/history/ (the newest 72 are kept).
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 8080;
const PUBLIC = path.join(__dirname, 'public');
const DATA = path.join(process.env.DATA_DIR || '/data', 'progress');
const FILE = path.join(DATA, 'progress.json');
const HISTORY = path.join(DATA, 'history');
const KEEP_SNAPSHOTS = 72;
const MAX_BODY = 128 * 1024;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.mp3': 'audio/mpeg', '.png': 'image/png', '.md': 'text/plain; charset=utf-8',
};
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };

const ANSWERS = path.join(DATA, 'answers'); // every tap, one JSON object per line, a file per month
fs.mkdirSync(HISTORY, { recursive: true });
fs.mkdirSync(ANSWERS, { recursive: true });

// Small per-IP limit on the progress API: plenty for the family's devices, slow for anything abusive.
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

// Keep an hourly copy so a bad overwrite can always be rolled back by hand.
function snapshot() {
  try {
    const names = fs.readdirSync(HISTORY).filter(n => n.endsWith('.json')).sort();
    const last = names[names.length - 1];
    if (last && Date.now() - fs.statSync(path.join(HISTORY, last)).mtimeMs < 3600e3) return;
    fs.copyFileSync(FILE, path.join(HISTORY, 'progress-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json'));
    names.slice(0, Math.max(0, names.length + 1 - KEEP_SNAPSHOTS)).forEach(n => fs.unlinkSync(path.join(HISTORY, n)));
  } catch (e) { console.error('snapshot failed', e.message); }
}

function progress(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, '', CORS);
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (limited(ip)) return json(res, 429, { error: 'slow down' });

  if (req.method === 'GET') {
    const saved = readJson(FILE);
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
    const current = readJson(FILE);
    // Newest wins: an older copy (say from a device that was offline) is refused, and the newer saved
    // copy is sent back so that device can catch up.
    if (current && Number(current.updatedAt) > body.updatedAt) return json(res, 409, current);
    try {
      if (current) { fs.copyFileSync(FILE, path.join(DATA, 'progress.prev.json')); snapshot(); }
      const tmp = FILE + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(body));
      fs.renameSync(tmp, FILE);
    } catch (e) {
      console.error('save failed', e.message);
      return json(res, 500, { error: 'could not save' });
    }
    json(res, 200, { ok: true, updatedAt: body.updatedAt });
  });
}

// The answer log: devices send batches of answer events; each is appended with the time it arrived.
function answers(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, '', CORS);
  if (req.method !== 'POST' && req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (limited(ip)) return json(res, 429, { error: 'slow down' });
  // GET: the last 12 months of the log, for the grown-ups' progress report.
  if (req.method === 'GET') {
    try {
      const files = fs.readdirSync(ANSWERS).filter(n => /^\d{4}-\d{2}\.jsonl$/.test(n)).sort().slice(-12);
      const events = [];
      files.forEach(f => fs.readFileSync(path.join(ANSWERS, f), 'utf8').split('\n').forEach(l => { if (l) try { events.push(JSON.parse(l)); } catch {} }));
      return json(res, 200, { events });
    } catch (e) { return json(res, 500, { error: 'could not read' }); }
  }
  let size = 0; const chunks = [];
  req.on('data', c => { size += c.length; if (size > MAX_BODY) { json(res, 413, { error: 'too large' }); req.destroy(); } else chunks.push(c); });
  req.on('end', () => {
    if (res.writableEnded) return;
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, { error: 'not JSON' }); }
    const events = body && Array.isArray(body.events) ? body.events.filter(e => e && typeof e === 'object' && !Array.isArray(e)).slice(0, 1000) : null;
    if (!events) return json(res, 400, { error: 'expected {events: [...]}' });
    const now = new Date(), file = path.join(ANSWERS, now.toISOString().slice(0, 7) + '.jsonl');
    const lines = events.map(e => JSON.stringify({ ...e, rx: now.getTime() })).join('\n') + (events.length ? '\n' : '');
    fs.appendFile(file, lines, err => err ? json(res, 500, { error: 'could not save' }) : json(res, 200, { ok: true, saved: events.length }));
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
  if (pathname === '/api/progress') return progress(req, res);
  if (pathname === '/api/answers') return answers(req, res);
  serveFile(req, res, pathname);
}).listen(PORT, process.env.HOST || undefined, () => console.log(`Zoo Phonics on :${PORT}, progress in ${FILE}`));
