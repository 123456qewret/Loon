// 使用官方 Node 后端与本机模拟订阅服务，测试实际 /download 响应。
// node Tests/loon-sub-sync.integration.cjs .tmp/sub-store.bundle.js
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function main() {
  const root = path.resolve(__dirname, '..');
  const bundle = fs.realpathSync(process.argv[2]);
  const script = fs.readFileSync(path.join(root, 'Scripts/loon-sub-sync.js'), 'utf8');
  const tmp = path.join(root, '.tmp'); fs.mkdirSync(tmp, { recursive: true });
  const cwd = fs.mkdtempSync(path.join(tmp, 'backend-'));
  const endpoint = 'edge.example.com';
  const dns = 'https://resolver.example.com:8443/dns-query/test?key=demo';
  const proxy = (name, extra) => ({ name, type: 'trojan', server: endpoint, port: 443, password: 'demo,only', ...extra });
  const config = (name, ns, target) => JSON.stringify({
    dns: { nameserver: ns, 'proxy-server-nameserver': ['udp://127.0.0.1:1053'] },
    hosts: { [endpoint]: target, 'alias.example.com': ['2001:db8::2', '192.0.2.10'],
      'resolver.example.com': '192.0.2.53', '+.unused.example.com': '203.0.113.1' },
    proxies: [proxy(name)],
  });
  let fallbackBody = config('A', [dns + '#RULES', 'udp://192.0.2.53', 'tls://dns.example.com', '127.0.0.1'], 'alias.example.com');
  let fallbackCalls = 0;
  const upstream = http.createServer((req, res) => {
    if (req.url === '/sync.js') return res.end(script);
    res.setHeader('subscription-userinfo', 'upload=1; download=2; total=100');
    if (req.headers['user-agent'] === 'clash.meta') { fallbackCalls++; return res.end(fallbackBody); }
    res.end('A=trojan,edge.example.com,443,"demo,only"');
  });
  const listen = async s => { s.listen(0, '127.0.0.1'); await once(s, 'listening'); return s.address().port; };
  const local = 'http://127.0.0.1:' + await listen(upstream);
  const slot = http.createServer(); const port = await listen(slot); await new Promise(r => slot.close(r));
  const api = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, [bundle], { cwd, env: { ...process.env, SUB_STORE_DATA_BASE_PATH: cwd,
    SUB_STORE_BACKEND_API_HOST: '127.0.0.1', SUB_STORE_BACKEND_API_PORT: String(port), SUB_STORE_FRONTEND_BACKEND_PATH: '/' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; for (const pipe of [child.stdout, child.stderr]) pipe.on('data', s => { logs = (logs + s).slice(-24000); });
  const stopped = once(child, 'exit');
  async function json(method, url, data) {
    const r = await fetch(api + url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    assert.ok(r.ok, method + ' ' + url + ': ' + await r.text());
  }
  const action = (args = '', type = 'Response Transformer') => ({ type, args: { mode: 'link', content: local + '/sync.js' + args } });
  async function get(route, status = 200) {
    const r = await fetch(api + route, { headers: { 'user-agent': 'Loon' } });
    const text = await r.text(); assert.equal(r.status, status, text); return { text, headers: r.headers };
  }
  try {
    for (let i = 0; ; i++) {
      if (child.exitCode != null || i === 120) throw Error('后端未启动：' + logs.slice(-1000));
      try { if ((await fetch(api + '/api/subs')).ok) break; } catch (_) { /* 启动中 */ }
      await delay(100);
    }
    const a = { name: 'source-a', source: 'remote', ua: 'fixture-client', url: local + '/config#noCache', subUserinfo: 'upload=1; download=2; total=100', process: [action()] };
    const b = { name: 'source-b', source: 'local', content: config('B', ['quic://dns.example.com'], '192.0.2.20'), process: [] };
    await json('POST', '/api/subs', a); await json('POST', '/api/subs', b);
    const single = await get('/download/source-a?target=Loon');
    assert.match(single.text, /^\[DNS\]/); assert.ok(single.text.includes('doh-server = ' + dns + '\n'));
    assert.match(single.text, /dns-server = 192\.0\.2\.53/); assert.match(single.text, /edge\.example\.com = alias\.example\.com/);
    assert.match(single.text, /alias\.example\.com = 192\.0\.2\.10/); assert.match(single.text, /resolver\.example\.com = 192\.0\.2\.53/);
    assert.doesNotMatch(single.text, /unused|127\.0\.0\.1|tls:\/\/|#RULES|use-in-proxy/);
    assert.ok(single.headers.get('subscription-userinfo')); assert.equal(fallbackCalls, 1);
    console.log('PASS 单订阅、一次备用 UA 请求、DNS 清洗、别名链、引导 IP 和响应头');
    assert.doesNotMatch((await get('/download/source-a?target=Surge')).text, /\[DNS\]|\[Proxy\]/);
    assert.equal(fallbackCalls, 1); console.log('PASS 显式非 Loon 优先于 UA');
    const original = fallbackBody; fallbackBody = '<html>temporary</html>';
    assert.equal((await get('/download/source-a/Loon')).text, single.text); fallbackBody = original;
    console.log('PASS 配置源异常时复用本站上次的规则');
    await json('POST', '/api/collections', { name: 'mixed', subscriptions: [a.name, b.name], process: [action()] });
    const mixed = (await get('/download/collection/mixed/Loon')).text;
    assert.doesNotMatch(mixed, /\[DNS\]/); assert.match(mixed, /A=trojan,edge\.example\.com,.+server-dns="https:.+,192\.0\.2\.53"/);
    assert.match(mixed, /B=trojan,192\.0\.2\.20,.+(?:sni|tls-name)=edge\.example\.com.*server-dns="quic:\/\/dns\.example\.com"/);
    console.log('PASS 组合按来源写入 DNS、冲突侧地址内联并保留 SNI');
    const ini = '[DNS]\ndoH3-server = h3://resolver.example.com/dns-query\n[Host]\n*.example.com = server:system\nnode.example.com = 192.0.2.8,use-in-proxy=true\n[Proxy]\nC=trojan,node.example.com,443,"sample",server-dns="192.0.2.53"';
    await json('POST', '/api/subs', { name: 'encoded', source: 'local', content: Buffer.from(ini).toString('base64'), process: [action()] });
    const native = (await get('/download/encoded/Loon')).text;
    assert.match(native, /doh3-server = h3:/); assert.match(native, /node\.example\.com = 192\.0\.2\.8,use-in-proxy=true/);
    assert.match(native, /server-dns="192\.0\.2\.53"/); console.log('PASS Base64、原生 Section 和既有节点 DNS');
    await json('PATCH', '/api/sub/source-b', { ...b, process: [action('#hostScope=all&forceLoon=true')] });
    const forced = (await get('/download/source-b?target=JSON')).text;
    assert.match(forced, /\[Proxy\]\nB=trojan,/); assert.match(forced, /\nunused\.example\.com = /);
    assert.match(forced, /\n\*\.unused\.example\.com = /); console.log('PASS 强制 Loon 输出及导出全部 Host');
    await json('PATCH', '/api/sub/source-b', { ...b, process: [action('', 'Script Operator')] });
    const nodeOnly = (await get('/download/source-b/Loon')).text;
    assert.doesNotMatch(nodeOnly, /\[Host\]|\[Proxy\]/); assert.match(nodeOnly, /server-dns="quic:/);
    await json('PATCH', '/api/sub/source-b', b);
    await json('PATCH', '/api/collection/mixed', { name: 'mixed', subscriptions: [a.name, b.name], process: [action('', 'Script Operator'), action()] });
    assert.equal((await get('/download/collection/mixed/Loon')).text, mixed); console.log('PASS 普通脚本入口及两阶段协同');
    const same = { name: 'same', source: 'local', content: [
      'dns:', '  nameserver:', '    - quic://dns.example.com', 'hosts:', '  edge.example.com: 192.0.2.20',
      'proxies:', '  - name: D', '    type: trojan', '    server: edge.example.com', '    port: 443', '    password: demo',
    ].join('\n') };
    await json('POST', '/api/subs', same);
    await json('POST', '/api/collections', { name: 'common', subscriptions: [b.name, same.name], process: [action()] });
    const common = (await get('/download/collection/common/Loon')).text;
    assert.match(common, /^\[DNS\]\ndoq-server = quic:/); assert.doesNotMatch(common, /,server-dns=/);
    console.log('PASS 所有活跃来源的 DNS 相同时共用订阅级配置');
    const clash = JSON.parse(b.content); clash.dns.nameserver = [dns]; clash.hosts['resolver.example.com'] = '192.0.2.99';
    await json('PATCH', '/api/sub/source-b', { ...b, content: JSON.stringify(clash) });
    const conflict = await get('/download/collection/mixed/Loon', 502);
    assert.match(conflict.text, /引导映射冲突/); assert.ok(!conflict.text.includes(dns));
    console.log('PASS 无法内联的引导冲突返回失败，错误正文不含私有地址');
    fallbackBody = JSON.stringify({ dns: { nameserver: [] }, hosts: {}, proxies: [proxy('A')] });
    assert.doesNotMatch((await get('/download/source-a/Loon')).text, /\[DNS\]|\[Host\]/);
    console.log('PASS 上游明确清空配置时移除旧规则');
  } finally {
    child.kill(); await stopped; upstream.closeAllConnections(); await new Promise(r => upstream.close(r));
    fs.rmSync(cwd, { recursive: true, force: true }); // 仅删除本次生成的合成测试目录。
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
