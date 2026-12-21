let out = {};
try {
  const b = JSON.parse($response.body);
  const key = 'activityList';
  if (b.success === true && b.data && Array.isArray(b.data[key])) {
    b.data[key] = [];
    out.body = JSON.stringify(b);
  }
} catch (_) {}
$done(out);
