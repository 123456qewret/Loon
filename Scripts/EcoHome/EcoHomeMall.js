let out = {};
try {
  const b = JSON.parse($response.body);
  let changed = false;
  function walk(x, d) {
    if (!x || typeof x !== 'object' || d > 5) return;
    if (Array.isArray(x) && x.length >= 4 && x.length <= 6 && x.every(t => t && typeof t === 'object' && 'iconType' in t)) {
      const names = x.map(t => String(t.iconName || '').trim());
      const hits = x.map((t,i) => names[i] === '商城' || (!names[i] && /\bMALL\b/i.test(t.tabItemActionUrl || '')));
      if (hits.filter(Boolean).length === 1 && ['机器人','服务','我的'].every(s => names.includes(s))) {
        x.splice(hits.indexOf(true),1);
        changed = true;
      }
      return;
    }
    for (const k of Object.keys(x)) walk(x[k],d+1);
  }
  if (b.success !== false) walk(b.data,0);
  if (changed) out.body = JSON.stringify(b);
} catch (_) {}
$done(out);
