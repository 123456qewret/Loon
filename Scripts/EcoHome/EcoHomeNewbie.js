let out = {};
try {
  const b = JSON.parse($response.body);
  const key = 'list';
  if (b.success === true && b.data && Array.isArray(b.data[key])) {
    b.data.display = false;
    b.data[key] = [];
    out.body = JSON.stringify(b);
  }
} catch (_) {}
$done(out);
