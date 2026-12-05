'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const store = require('./database/db');
const studentRoutes = require('./routes/student');
const adminRoutes = require('./routes/admin');
const { json } = require('./lib/http');

const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const SECURITY = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer'
};

function serveFile(res, file, cache) {
  fs.readFile(file, (err, buf) => {
    if (err) return json(res, 404, { error: 'NOT FOUND' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Content-Length': buf.length, 'Cache-Control': cache });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    if (p.startsWith('/api/')) {
      if (await adminRoutes(req, res, url)) return;
      if (await studentRoutes(req, res, url)) return;
      return json(res, 404, { error: 'NOT FOUND' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'METHOD NOT ALLOWED' });
    if (p === '/' ) return serveFile(res, path.join(PUBLIC, 'index.html'), 'no-cache');
    if (p === '/profile') {
      const html = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Investigator Profile</title><body style="margin:0;background:#07110c;color:#e9fff1;font:16px Arial,sans-serif;display:grid;min-height:100vh;place-items:center"><main style="max-width:620px;padding:36px;text-align:center;border:1px solid #24583a;border-radius:18px;background:#0d1d14"><p style="color:#55f59a;letter-spacing:3px">PUBLIC PROFILE FOUND</p><h1>Murad Alam</h1><p>Cybersecurity Learner | OSINT & Web Security</p><p>Birthday: 21 January</p><a style="color:#55f59a" href="https://www.linkedin.com/in/muradalamcode" target="_blank" rel="noopener noreferrer">Open LinkedIn Profile</a></main></body></html>';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(html); return;
    }
    if (p === '/secret') {
      const html = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Secret Image</title><body style="margin:0;padding:32px;background:#07110c;color:#e9fff1;font:16px Arial,sans-serif;text-align:center"><p style="color:#55f59a;letter-spacing:4px">RESTRICTED EVIDENCE</p><h1>SECRET IMAGE</h1><p>Evidence image IMG_004</p><img src="/images/image4.jpg" alt="Bridge structure under construction" style="display:block;width:min(100%,1000px);height:auto;margin:24px auto;border:1px solid #24583a;border-radius:12px"></body></html>';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(html); return;
    }
    if (p === '/admin' || p === '/admin/') return serveFile(res, path.join(PUBLIC, 'admin.html'), 'no-store');
    if (p === '/healthz') return json(res, 200, { ok: true });
    // Explicit allow-listed image download endpoint (forces an attachment download).
    const downloadMatch = p.match(/^\/download\/(IMG_00[1-4])$/);
    if (downloadMatch) {
      const files = { IMG_001: 'image1.png', IMG_002: 'image2.png', IMG_003: 'image3.png', IMG_004: 'image4.jpg' };
      const filename = files[downloadMatch[1]];
      const fullPath = path.join(PUBLIC, 'images', filename);
      return fs.readFile(fullPath, (err, buf) => {
        if (err) return json(res, 404, { error: 'IMAGE NOT FOUND' });
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(filename)] || 'application/octet-stream',
          'Content-Length': buf.length,
          'Content-Disposition': `attachment; filename=\"${filename}\"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        });
        res.end(buf);
      });
    }
    const rel = decodeURIComponent(p);
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + path.sep) || rel.includes('\0') || path.basename(file) === 'admin.html' || path.basename(file) === 'index.html')
      return json(res, 404, { error: 'NOT FOUND' });
    return serveFile(res, file, 'public, max-age=3600');
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) json(res, status, { error: status === 500 ? 'SERVER ERROR' : e.message });
  }
});

store.init().then(() => {
  server.listen(config.port, () => {
    console.log(`HUNT THE HIDDEN LOCATION listening on port ${config.port}`);
    if (!config.adminPassword) console.warn('WARNING: ADMIN_PASSWORD not set — admin API is disabled.');
    if (config.sessionSecretIsEphemeral) console.warn('WARNING: SESSION_SECRET not set — admin sessions reset on every restart.');
  });
}).catch((err) => {
  console.error('Database initialization failed:', err);
  process.exit(1);
});
