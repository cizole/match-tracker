// node dev/serve.js [snapshot.json]   Try the page at http://localhost:8123/#s=test
// Scores go to an in-memory fake sheet. /down and /up switch the "signal" off and on.
const http = require('http'), fs = require('fs'), path = require('path');
const { load } = require('./fake-sheet');
const root = path.join(__dirname, '..');
const sheet = load(JSON.parse(fs.readFileSync(process.argv[2] || path.join(__dirname, 'sample.json'), 'utf8')));
let up = true;
http.createServer((req, res) => {
  const p = req.url.split('?')[0], send = (c, t, b) => { res.writeHead(c, { 'Content-Type': t, 'Cache-Control': 'no-store' }); res.end(b); };
  if (p === '/down' || p === '/up') { up = p === '/up'; return send(200, 'text/plain', 'signal ' + (up ? 'on' : 'off')); }
  if (p === '/api') {
    if (!up) return req.socket.destroy();
    let b = ''; req.on('data', d => b += d); req.on('end', () => send(200, 'application/json', sheet.doPost(b))); return;
  }
  const f = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'], '/sw.js': ['sw.js', 'text/javascript'], '/icon.png': ['icon.png', 'image/png'] }[p];
  if (!f || !fs.existsSync(path.join(root, f[0]))) return send(404, 'text/plain', 'not found');
  if (!up) return req.socket.destroy();
  send(200, f[1], fs.readFileSync(path.join(root, f[0])));
}).listen(process.env.PORT || 8123, '127.0.0.1', () => console.log('ready'));
