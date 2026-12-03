// node Tests/substore-mihomo-dns.integration.cjs .tmp/sub-store.bundle.js
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function main() {
  const bundle = fs.realpathSync(process.argv[2]);
  const root = path.resolve(__dirname, '..');
  const script = fs.readFileSync(path.join(root, 'Scripts/substore-mihomo-dns.js'), 'utf8');
  const template = 'dns:\n  nameserver: [192.0.2.1]\n  enhanced-mode: fake-ip\nrules: ["MATCH,DIRECT"]\nproxies: []';
  const bodies = new Map([
    ['/script.js', script], ['/base?x=1&y=2', template],
    ['/a', JSON.stringify({ dns: { nameserver: ['192.0.2.2'] }, hosts: { 'a.example': 'alias.example' }, proxies: [{ server: 'a.example' }] })],
    ['/b', JSON.stringify({ dns: { nameserver: ['192.0.2.3'] }, proxies: [{ server: 'b.example' }] })],
    ['/c', JSON.stringify({ dns: { nameserver: ['192.0.2.4'] }, proxies: [{ server: 'c.example' }] })],
  ]);
  const upstream = http.createServer((req, res) => {
    if (!bodies.has(req.url)) res.writeHead(404);
    res.end(bodies.get(req.url));
  });
  const base = 'http://127.0.0.1:' + await listen(upstream);
  const slot = http.createServer();
  const port = await listen(slot);
  await new Promise(resolve => slot.close(resolve));
  const tmp = path.join(root, '.tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const cwd = fs.mkdtempSync(path.join(tmp, 'mihomo-backend-'));
  const child = spawn(process.execPath, [bundle], { cwd, stdio: 'ignore', env: { ...process.env,
    SUB_STORE_DATA_BASE_PATH: cwd, SUB_STORE_BACKEND_API_HOST: '127.0.0.1', SUB_STORE_BACKEND_API_PORT: String(port), SUB_STORE_FRONTEND_BACKEND_PATH: '/',
  } });
  const stopped = once(child, 'exit');
  const api = 'http://127.0.0.1:' + port + '/api';
  async function create(def) {
    const res = await fetch(api + '/files', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(def) });
    assert.ok(res.ok, await res.text());
  }
  async function run(id, name, file, urls = ['/a', '/b']) {
    const args = new URLSearchParams({ name, file }).toString().replace(/\+/g, '%20');
    await create({ name: id, source: 'remote', url: urls.map(url => base + url).join('\n'),
      process: [{ type: 'Script Operator', args: { mode: 'link', content: base + '/script.js#' + args } }] });
    return fetch(api + '/file/' + id);
  }
  try {
    for (let i = 0; ; i++) {
      if (child.exitCode !== null || i === 150) throw Error('后端未启动');
      try { if ((await fetch(api + '/files')).ok) break; } catch (_) { /* 启动中 */ }
      await delay(100);
    }
    await create({ name: '本地 模板', source: 'local', content: template });
    await create({ name: 'config', type: 'mihomoConfig', sourceType: 'local', content: template });
    await create({ name: 'remote-base', source: 'remote', url: base + '/base?x=1&y=2' });
    const names = '["来源 A","来源 B"]';
    let reference;
    for (const [id, file] of [['local', '本地 模板'], ['remote', 'remote-base'], ['url', base + '/base?x=1&y=2']]) {
      const res = await run(id, names, file);
      const text = await res.text();
      assert.ok(res.ok, text);
      assert.match(text, /alias\.example:\s*- 192\.0\.2\.2/);
      assert.match(text, /b\.example:\s*- 192\.0\.2\.3/);
      assert.match(text, /a\.example: alias\.example/);
      assert.match(text, /fake-ip-filter:[\s\S]*?- alias\.example/);
      assert.match(text, /proxies: \[\]/);
      assert.match(text, /rules:\s*- ['"]?MATCH,DIRECT/);
      if (reference !== undefined) assert.equal(text, reference);
      reference = text;
    }
    const single = await run('one', '来源 A', '本地 模板', ['/a']);
    assert.ok(single.ok);
    assert.doesNotMatch(await single.text(), /b\.example/);
    const urls = ['/a', '/b', '/c'];
    const csv = await run('from-config', 'A, B,C', 'config', urls);
    const content = await csv.text();
    assert.ok(csv.ok, content);
    assert.match(content, /c\.example:\s*- 192\.0\.2\.4/);
    const legacy = await run('from-array', '["A","B","C"]', '本地 模板', urls);
    assert.ok(legacy.ok);
    assert.equal(content, await legacy.text());
    for (const [id, name, file] of [['count', 'A', 'remote-base'], ['duplicate', '["A","A"]', 'remote-base'],
      ['empty-name', 'A,', 'config'], ['repeated-name', 'A, A', 'config'],
      ['self', names, 'self'], ['missing', names, 'no-such-file'], ['unavailable', names, base + '/not-found']]) {
      const res = await run(id, name, file);
      assert.equal(res.ok, false, id + ' 应停止生成');
    }
    console.log('PASS 本地模板、具名远程模板、直接 URL、单/多来源、模板保留和错误输入');
  } finally {
    child.kill(); await stopped;
    upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve));
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
