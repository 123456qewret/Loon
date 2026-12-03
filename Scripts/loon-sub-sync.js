// Sub-Store：在最终订阅上添加「修改响应 → 链接」。使用方法见 README。
// 正常模式只记录数量；原始订阅、节点凭据不写入缓存或日志。
const syncTag = '[LoonSubSync]';
// 同一下载请求内的两个入口可共享数据。Symbol 不会被 URL 的 JSON 参数伪造。
const snapshotKey = Symbol.for('loon-sub-sync.snapshot.v1');
const dnsKeys = ['dns-server', 'doh-server', 'doq-server', 'doh3-server'];
const opt = () => typeof $arguments === 'object' && $arguments || {};
const yes = v => v === true || v === 'true';
const norm = s => String(s || '').trim().replace(/^\[([^\]]+)\]$/, '$1').replace(/\.$/, '').toLowerCase();
const ip = s => !!ProxyUtils.isIP(s);
const domain = s => /^[a-z0-9_](?:[a-z0-9_.-]*[a-z0-9_])?$/i.test(s) && !s.includes('..');
const loop = s => /^(?:localhost|(?:\w+\.)+localhost|(?:\:\:ffff:)?127(?:\.\d+){3}|0\.0\.0\.0|::|(?:0{0,4}:){2,7}0{0,3}[01])$/i.test(s);
const hostKey = s => /^ssid:/i.test(s) ? 'ssid:' + s.slice(5) : norm(s);
const blank = () => ({ dns: [], hosts: [] });
const uniq = a => [...new Set(a)];
const list = v => Array.isArray(v) ? v : v == null ? [] : [v];
const fail = message => { throw new Error(syncTag + ' ' + message); };

// DNS URL 保留端口、路径、查询串及大小写；# 之后是源客户端的路由参数。
function dnsValue(raw) {
  if (typeof raw !== 'string') return;
  const s = raw.trim().split('#')[0].replace(/^udp:\/\//i, '');
  if (s === 'system') return { key: dnsKeys[0], value: s };
  if (!s || /[\s,"'\\\x00-\x1f\x7f]/.test(s)) return;
  const uri = /^(https|quic|h3):\/\/([^/?#]+)(?:[/?].*)?$/i.exec(s);
  const authority = uri ? uri[2] : s;
  const parts = /^\[([^\]]+)\](?::(\d+))?$/.exec(authority) ||
    (!ip(authority) && /^([^:]+)(?::(\d+))?$/.exec(authority));
  const host = norm(parts ? parts[1] : authority);
  if (loop(host) || !(ip(host) || (uri && domain(host))) ||
      (parts && parts[2] && !(+parts[2] >= 1 && +parts[2] <= 65535))) return;
  const key = uri ? ({ https: dnsKeys[1], quic: dnsKeys[2], h3: dnsKeys[3] })[uri[1].toLowerCase()] : dnsKeys[0];
  return { key, value: s, host };
}

function hostRow(key, value, ini) {
  if (typeof key !== 'string' || /[=,"\x00-\x1f\x7f\u2028\u2029]/.test(key)) return;
  key = hostKey(key.trim());
  const ssid = key.startsWith('ssid:');
  if (!key || (ssid ? !key.slice(5) : !(ip(key) || /^[a-z0-9_.*?+-]+$/i.test(key))) ||
      ['localhost', '*.local'].includes(key)) return;
  let use, candidates;
  if (ini) {
    const [first, ...options] = String(value).split(',').map(v => v.trim());
    if (options.some(o => !/^use-in-proxy=(?:true|false)$/i.test(o))) return;
    use = options[0]?.toLowerCase();
    candidates = [first];
  } else candidates = list(value);
  if (!candidates.length || candidates.some(v => typeof v !== 'string' || /[\r\n\x00]/.test(v))) return;
  candidates = uniq(candidates.map(v => v.trim().replace(/^\[([^\]]+)\]$/, '$1')));
  let to = candidates[0];
  if (candidates.length > 1) {
    if (!candidates.every(ip)) return;
    candidates = candidates.filter(v => !loop(v));
    to = candidates.find(v => !v.includes(':')) || candidates[0];
  }
  if (!to || loop(norm(to))) return;
  if (/^server:/i.test(to) && ini) {
    const dns = dnsValue(to.slice(7));
    if (!dns) return;
    to = 'server:' + dns.value;
  } else if (ssid) return;
  else if (ini && /^ip-mode:(?:v4-only|dual|prefer-v4|prefer-v6|v6-only)$/i.test(to)) to = to.toLowerCase();
  else {
    to = norm(to);
    if (to === 'system' || (!ip(to) && !domain(to))) return;
  }
  return { key, to, use, other: candidates.length > 1 ? candidates.filter(v => v !== to) : [] };
}

// 区分「明确给出了空段」（清除旧记录）和「只有节点」（可尝试其他 UA）。
function parseProfile(raw, stats, decoded = false) {
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/^\uFEFF/, '').trim();
  if (!text || /^</.test(text)) return null;
  if (!decoded && /^[\w+/=\s-]+$/.test(text) && text.replace(/\s/g, '').length >= 8) {
    try { return parseProfile(ProxyUtils.Base64.decode(text), stats, true); } catch (_) { return null; }
  }
  const p = blank();
  const addDns = v => { const d = dnsValue(v); if (d) p.dns.push(d.value); else stats.skipped++; };
  const addHost = (k, v, ini) => {
    const r = hostRow(k, v, ini);
    if (!r) { stats.skipped++; return; }
    if (!ini && /^(?:\+\.|\.)/.test(r.key)) {
      const suffix = r.key.replace(/^(?:\+\.|\.)/, '');
      if (!domain(suffix)) { stats.skipped++; return; }
      if (r.key[0] === '+') p.hosts.push({ ...r, key: suffix });
      p.hosts.push({ ...r, key: '*.' + suffix });
    } else if (!r.key.includes('+')) p.hosts.push(!ini && r.key.includes('*') ? { ...r, labelGlob: true } : r);
  };
  if (/^\s*\[(?:general|dns|proxy|host)\]\s*(?:[#;].*)?$/im.test(text)) {
    let section, explicit = false, seen = false;
    const general = [], dns = [];
    for (const line of text.split(/\r?\n/)) {
      const s = line.trim().replace(/\s+(?:#|;|\/\/).*$/, '');
      if (!s || /^(?:#|;|\/\/)/.test(s)) continue;
      const head = /^\[([^\]]+)\]$/.exec(s);
      if (head) {
        section = head[1].toLowerCase();
        if (section === 'dns') explicit = true;
        if (explicit || section === 'host') seen = true;
        continue;
      }
      const i = s.indexOf('='); if (i < 1) continue;
      const k = s.slice(0, i).trim(), v = s.slice(i + 1).trim();
      if (section === 'host') addHost(k, v, true);
      else if (['general', 'dns'].includes(section) && [...dnsKeys, 'encrypted-dns-server'].includes(k.toLowerCase())) {
        seen = true; (section === 'dns' ? dns : general).push(...v.replace(/^"(.*)"$/, '$1').split(',').filter(Boolean));
      }
    }
    if (!seen) return null;
    (explicit ? dns : general).forEach(addDns);
  } else {
    if (!/^(?:\s*(?:dns|hosts)\s*:|\s*\{)/m.test(text)) return null;
    let cfg;
    try { cfg = ProxyUtils.yaml.safeLoad(text); } catch (_) { return null; }
    if (!cfg || !('dns' in Object(cfg) || 'hosts' in Object(cfg))) return null;
    if ([cfg.dns, cfg.hosts].some(x => x != null && (typeof x !== 'object' || Array.isArray(x)))) return null;
    list(cfg.dns?.nameserver).forEach(addDns);
    Object.entries(cfg.hosts || {}).forEach(([k, v]) => addHost(k, v, false));
  }
  p.dns = uniq(p.dns);
  return p;
}

function readSubs() {
  const data = $substore.read('subs');
  return Array.isArray(data) ? data : [];
}
function sourceKey(meta, ua) {
  return '#loon-sub-sync-v1:' + ProxyUtils.hex_md5(JSON.stringify([meta.name, meta.source, meta.url, meta.ua, ua]));
}
async function profile(raw, meta, stats) {
  const ua = String(opt().ua || 'clash.meta');
  if (/[\r\n]/.test(ua)) fail('备用 UA 不能含换行。');
  const key = sourceKey(meta, ua);
  const parts = list(raw).filter(x => typeof x === 'string' && x.trim());
  const profiles = parts.map(t => parseProfile(t, stats));
  // 同一单订阅内的多 URL 没有逐节点来源标记，不能当作同一家强行合并。
  if (profiles.length > 1 && new Set(profiles.map(x => JSON.stringify(x))).size > 1)
    fail('单条订阅的多份原文使用不同配置；请分别建立单条订阅，再组合。');
  let p = profiles[0];
  const urls = String(meta.url || '').trim().split(/\s*\r?\n\s*/);
  if (!p && meta.source !== 'local' && urls.length === 1 && /^https?:\/\//i.test(urls[0]) &&
      opt().fallbackFetch !== false && opt().fallbackFetch !== 'false' && !/(?:clash|mihomo|surge)/i.test(meta.ua || '')) {
    try {
      // 使用后端下载器以保留订阅自己的代理、URL 参数和解密设置。
      const body = await ProxyUtils.download(urls[0], ua, 8000, meta.proxy, undefined, undefined, undefined, false, { noFlow: true });
      p = parseProfile(body, stats);
    } catch (_) { /* 不输出可能含订阅链接的异常对象。 */ }
  }
  if (p) {
    try { $substore.write(JSON.stringify(p), key); } catch (_) { /* 缓存不影响当前结果。 */ }
  } else {
    try {
      const stored = $substore.read(key);
      const cached = typeof stored === 'string' ? JSON.parse(stored) : stored;
      if (Array.isArray(cached?.dns) && Array.isArray(cached.hosts)) { p = cached; stats.cached++; }
    } catch (_) { /* 首次使用或缓存不可用。 */ }
    if (!p) stats.missing++;
  }
  return p || blank();
}

function requestIsLoon(target, options, force = yes(opt().forceLoon)) {
  if (force) return true;
  const req = options?._req || {};
  const platform = target || req.query?.platform || req.query?.target || req.params?.target;
  if (platform) return /^loon$/i.test(platform);
  return /loon/i.test(req.headers?.['user-agent'] || req.headers?.['User-Agent'] || '');
}

// 节点操作可单独使用；该入口没有响应正文，所以仅填充节点级 DNS。
async function operator(nodes, target, context) {
  const options = typeof $options === 'object' && $options;
  const q = options?._req?.query || {};
  if (!Array.isArray(nodes) || !requestIsLoon(target, options) || q.url || q.content || q.fakeSub) return nodes;
  const stats = { cached: 0, missing: 0, skipped: 0 };
  const single = Array.isArray(context.raw) || typeof context.raw === 'string';
  const defs = new Map(readSubs().map(m => [m.name, m]));
  const first = Object.values(context.source || {}).find(m => m && ('url' in Object(m) || 'content' in Object(m)));
  const profiles = new Map();
  for (const n of nodes) {
    const k = n._subName || (single && first?.name);
    if (!k || n['server-dns']?.length) continue;
    if (!profiles.has(k)) profiles.set(k, await profile(single ? context.raw : context.raw?.[k],
      context.source?.[k] || defs.get(k) || { name: k }, stats));
    const dns = profiles.get(k).dns;
    if (dns.length) n['server-dns'] = [...dns];
  }
  if (options) {
    options[snapshotKey] = { name: single ? first?.name : context.source?._collection?.name,
      result: nodes, raw: context.raw, profiles };
  }
  return nodes;
}

// 只修改最终 Loon 行中必要的字段，不重新序列化密码、传输层 Host 或 SNI。
function tokens(line) {
  let quote = false, depth = 0, start = 0;
  const fields = [];
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quote = !quote;
    else if (!quote && '[{'.includes(c)) depth++;
    else if (!quote && ']}'.includes(c)) depth--;
    else if (!quote && !depth && c === ',') { fields.push(line.slice(start, i)); start = i + 1; }
  }
  fields.push(line.slice(start)); return fields;
}
function nodeLine(s) {
  const eq = s.indexOf('='); if (eq < 1) return null;
  const prefix = s.slice(0, eq + 1), f = tokens(s.slice(eq + 1));
  const type = f[0].trim().toLowerCase(), endpoints = [];
  if (!/^(?:shadowsocksr?|trojan|vmess|vless|anytls|hysteria2|https?|socks5|wireguard|tailscale|snell|mieru|custom)$/.test(type)) return null;
  const bare = v => String(v || '').trim().replace(/^"(.*)"$/, '$1');
  function addr(value, set, kind = 'main') {
    const host = norm(bare(value));
    if (host && (ip(host) || domain(host))) endpoints.push({ host, set, kind });
  }
  if (type === 'wireguard') {
    const i = f.findIndex(x => /^\s*peers\s*=/i.test(x));
    if (i >= 0) {
      const re = /(\bendpoint\s*=\s*"?)(\[[^\]]+\]|[\w.-]+)(:\d+)/gi;
      for (const m of f[i].matchAll(re)) addr(m[2], v => {
        f[i] = f[i].replace(re, (whole, pre, h, port) => norm(h) === norm(m[2]) ? pre + (v.includes(':') ? '[' + v + ']' : v) + port : whole);
      }, 'peer');
    }
  } else if (type !== 'tailscale') {
    if (!/^\d+$/.test((f[2] || '').trim())) return null;
    addr(f[1], v => { f[1] = v; });
  }
  for (let i = 1; i < f.length; i++) {
    if (/^\s*xhttp-download-server\s*=/i.test(f[i])) addr(f[i].slice(f[i].indexOf('=') + 1), v => { f[i] = 'xhttp-download-server=' + v; }, 'down');
  }
  const has = key => f.some(x => new RegExp('^\\s*(?:' + key + ')\\s*=', 'i').test(x));
  const nodeDns = f.find(x => /^\s*server-dns\s*=/i.test(x));
  const dnsHosts = nodeDns ? bare(nodeDns.slice(nodeDns.indexOf('=') + 1)).split(',').map(x => dnsValue(x)?.host).filter(Boolean) : [];
  return { type, endpoints, has, dnsHosts,
    tls: /^(trojan|anytls|hysteria2|https)$/.test(type) || f.some(x => /^\s*over-tls=true$/i.test(x)),
    setParam(k, v) { if (!has(k)) f.push(k + '=' + v); }, text: () => prefix + f.join(',') };
}

function matcher(rows, output = false) {
  const exact = new Map(), wild = [];
  for (const r of rows) {
    if (!/[?*]/.test(r.key)) exact.set(r.key, r);
    else {
      const pattern = r.key.replace(/[.\\^$+(){}|[\]]/g, '\\$&').replace(/\*/g, r.labelGlob && !output ? '[^.]+' : '.*').replace(/\?/g, '.');
      wild.push([new RegExp('^' + pattern + '$', 'i'), r]);
    }
  }
  wild.sort((a, b) => b[1].key.length - a[1].key.length);
  return host => exact.get(host) || wild.find(([re]) => re.test(host))?.[1];
}
function chain(start, lookup, visit) {
  const seen = new Set(); let at = start;
  for (;;) {
    const r = lookup(at); if (!r) return { at };
    if (seen.has(at) || seen.size >= 64) fail('Host 别名循环或过长。');
    seen.add(at); if (visit) visit(at, r);
    if (/^(?:server:|ip-mode:)/.test(r.to)) return { at, policy: r.to };
    at = r.to;
  }
}
function render(groups, nodes, stats) {
  const all = opt().hostScope === 'all', merged = new Map();
  for (const g of groups.values()) {
    g.lookup = matcher(g.p.hosts);
    const keep = r => { if (!merged.has(r.key)) merged.set(r.key, r); };
    if (all) for (const r of g.p.hosts) {
      if (r.key.startsWith('ssid:') && merged.has(r.key) && merged.get(r.key).to !== r.to)
        fail('组合来源的 SSID 策略冲突，请拆分订阅。');
      keep(r);
    }
    g.bootstrap = new Set(g.p.dns.map(x => dnsValue(x)?.host).filter(Boolean));
    for (const n of g.nodes) {
      for (const d of n.dnsHosts || []) g.bootstrap.add(d);
    }
    const visit = (at, r) => {
      // related 模式只导出通配规则命中的具体域名，避免影响普通请求。
      if (!all) keep({ ...r, key: at });
      if (r.to.startsWith('server:')) {
        const h = dnsValue(r.to.slice(7))?.host; if (h) g.bootstrap.add(h);
      }
    };
    for (const n of g.nodes) for (const e of n.endpoints) chain(e.host, g.lookup, visit);
    for (const h of g.bootstrap) chain(h, g.lookup, visit);
  }
  const shared = matcher([...merged.values()], true);
  const equal = (a, b) => a.at === b.at && a.policy === b.policy;
  for (const g of groups.values()) {
    for (const h of g.bootstrap) if (!equal(chain(h, g.lookup), chain(h, shared)))
      fail('组合来源的 DNS 引导映射冲突，请拆分订阅。');
    for (const n of g.nodes) for (const e of n.endpoints) {
      const own = chain(e.host, g.lookup);
      if (equal(own, chain(e.host, shared))) continue;
      // 只有替换后的端点在共享 Host Map 下仍保持原意时才允许内联。
      if (own.at === e.host || !equal(own, chain(own.at, shared)))
        fail('Host 策略冲突且无法等价内联，请拆分订阅。');
      if (e.kind === 'main' && n.tls && !ip(e.host) && !n.has('sni|tls-name')) n.setParam('sni', e.host);
      if (e.kind === 'down' && !ip(e.host) && !n.has('xhttp-download-sni|sni|tls-name')) n.setParam('xhttp-download-sni', e.host);
      e.set(own.at); stats.inlined++;
    }
  }
  const signatures = new Set([...groups.values()].map(g => JSON.stringify([...g.p.dns].sort())));
  const common = signatures.size === 1 ? [...groups.values()][0].p.dns : [];
  if (!common.length) for (const g of groups.values()) if (g.p.dns.length)
    for (const n of g.nodes) n.setParam('server-dns', '"' + g.p.dns.join(',') + '"');
  const out = [];
  if (common.length) {
    out.push('[DNS]');
    for (const k of dnsKeys) {
      const values = common.filter(v => dnsValue(v)?.key === k);
      if (values.length) out.push(k + ' = ' + values.join(','));
    }
  }
  if (merged.size) {
    if (out.length) out.push(''); out.push('[Host]');
    for (const r of merged.values()) {
      if (r.other?.length) out.push('# 其他候选 IP：' + r.other.join(', '));
      out.push(r.key + ' = ' + r.to + (r.use ? ',' + r.use : ''));
    }
  }
  if (out.length) out.push(''); out.push('[Proxy]');
  for (const n of nodes) out.push(n.text());
  return out.join('\n') + '\n';
}

function report(stats, error) {
  const msg = error || `节点 ${stats.nodes}，来源 ${stats.sources}，缓存回退 ${stats.cached}，无配置 ${stats.missing}，忽略不支持项 ${stats.skipped}，内联映射 ${stats.inlined}。`;
  console.log(syncTag + ' ' + msg);
  if (yes(opt().notify) || (opt().notify === 'error' && (error || stats.missing || stats.cached))) {
    try { $substore.notify('Loon 订阅更新', '', msg); } catch (_) { /* 通知可选。 */ }
  }
}

async function transformFunction(res, context) {
  const options = typeof $options === 'object' && $options || {};
  if (!requestIsLoon(null, options) || res.status >= 300 || typeof res.body !== 'string' || !res.body.trim()) return res;
  const q = options._req?.query || {};
  if (q.produceType && q.produceType !== 'external') return res;
  const stats = { nodes: 0, sources: 0, cached: 0, missing: 0, skipped: 0, inlined: 0 };
  try {
    if (q.url || q.content || q.fakeSub || q._fakeNode || q.mergeSources)
      fail('请使用已保存的订阅，不要通过下载链接覆盖来源。');
    let body = res.body;
    if (yes(opt().forceLoon) && !requestIsLoon(null, options, false) && !/^\s*\[(?:DNS|Host|Proxy)\]/i.test(body)) {
      // 未识别的 UA 默认收到 JSON。显式强制时先生成真正的 Loon 节点行。
      let objects;
      try { objects = JSON.parse(body); } catch (_) { /* 其他导出格式 */ }
      if (!Array.isArray(objects)) objects = ProxyUtils.parse(body);
      body = ProxyUtils.produce(objects, 'Loon');
      if (!body) fail('无法将当前响应转换成 Loon 节点，请指定 target=Loon。');
    }
    if (/^\s*\[Proxy\]\s*$/im.test(body)) return res;
    const lines = body.split(/\r?\n/).filter(s => s.trim() && !s.trim().startsWith('#'));
    const nodes = lines.map(nodeLine);
    if (!nodes.length || nodes.includes(null)) fail('响应中没有可识别的 Loon 节点行，请检查输出目标及其他修改响应操作。');
    const col = context.source?._collection;
    const meta = Object.entries(context.source || {}).find(([k, m]) => k !== '_collection' && m?.name)?.[1];
    if (!col && !meta) return res;
    const defs = new Map(readSubs().map(m => [m.name, m]));
    let rawByName, prepared;
    const byNode = new Map();
    if (col) {
      // JSON/internal 保留 _subName；Loon/internal 返回字符串行而不是节点对象。
      const capture = options[snapshotKey];
      const snapshot = capture?.name === col.name ? capture : await produceArtifact({ type: 'collection', name: col.name, platform: 'JSON', produceType: 'internal',
        includeRaw: true, noFlow: true, ua: options._req?.headers?.['user-agent'] || options._req?.headers?.['User-Agent'],
        $options: options, ignoreFailedRemoteSub: q.ignoreFailedRemoteSub });
      if (!Array.isArray(snapshot?.result) || !snapshot.raw) fail('需要支持 includeRaw 的 Sub-Store 后端。');
      rawByName = snapshot.raw;
      prepared = snapshot.profiles;
      // 以实际下发的节点行为准。只拿第二次生成的结果核对归属，不按数组下标或显示名猜测。
      for (const proxy of snapshot.result) {
        if (!proxy._subName) continue;
        const text = ProxyUtils.produce([{ ...proxy }], 'Loon', undefined, { 'include-unsupported-proxy': !!q.includeUnsupportedProxy });
        if (!text) continue;
        const owners = byNode.get(text) || new Set(); owners.add(proxy._subName); byNode.set(text, owners);
      }
    } else {
      // raw 路径不执行节点处理链；复用原请求的源和后端下载缓存。
      const ua = meta.passThroughUA ? options._req?.headers?.['user-agent'] || options._req?.headers?.['User-Agent'] : q.ua;
      const capture = options[snapshotKey];
      let snapshot = capture?.name === meta.name ? capture : null;
      if (!snapshot) try { snapshot = await produceArtifact({ type: 'subscription', name: meta.name, produceType: 'raw', includeRaw: true,
        ua, noFlow: true }); } catch (_) { /* 允许使用元数据缓存 */ }
      if (snapshot != null && !Array.isArray(snapshot.raw)) fail('需要支持 includeRaw 的 Sub-Store 后端。');
      rawByName = { [meta.name]: snapshot?.raw };
      prepared = snapshot?.profiles;
      defs.set(meta.name, ua ? { ...meta, ua } : meta);
    }
    const members = new Map();
    nodes.forEach((n, i) => {
      const owners = col && byNode.get(lines[i]);
      if (col && owners?.size !== 1) fail('无法唯一核对节点来源；请检查组合的重名节点或按平台改写节点的操作。');
      const name = col ? [...owners][0] : meta.name;
      if (!members.has(name)) members.set(name, []);
      members.get(name).push(n);
    });
    // 合并冲突按组合订阅的来源顺序裁决，而非节点排序或异步请求完成顺序。
    const order = uniq([...(col?.subscriptions || []), ...defs.keys(), ...members.keys()]).filter(k => members.has(k));
    const groups = new Map(await Promise.all(order.map(async name => {
      let source = defs.get(name) || { name };
      if (col && source.passThroughUA) source = { ...source, ua: options._req?.headers?.['user-agent'] || options._req?.headers?.['User-Agent'] };
      const p = prepared?.get(name) || await profile(rawByName[name], source, stats);
      if (yes(opt().debug)) console.log(syncTag + ' debug: ' + JSON.stringify(p));
      return [name, { nodes: members.get(name), p }];
    })));
    stats.nodes = nodes.length; stats.sources = groups.size;
    res.body = render(groups, nodes, stats);
    report(stats); return res;
  } catch (err) {
    // 返回非成功状态，使后端的快捷脚本重试不吞掉错误，也不发布不完整的订阅。
    const msg = String(err?.message || '').startsWith(syncTag) ? err.message.slice(syncTag.length).trim() : '无法读取或核对订阅原文。';
    report(stats, msg); res.status = 502; res.body = '# ' + msg; return res;
  }
}
