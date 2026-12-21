let out = {};
try {
  const b = JSON.parse($response.body);
  const key = $request.url.split('?')[0].endsWith('/groupList') ? 'moduleList' : 'tipsList';
  if (b.success === true && b.data && Array.isArray(b.data[key])) {
    b.data[key] = [];
    out.body = JSON.stringify(b);
  }
} catch (_) {}
$done(out);
