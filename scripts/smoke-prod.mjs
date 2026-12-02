// Production verification is read-only. The mutation suite belongs in local
// disposable storage; its fixture IDs and resets cannot identify live data.
for (const path of ['/', '/catalogue', '/shipments', '/basket', '/admin/login']) {
  const response = await fetch(`https://assubkibooks.co.uk${path}`, { redirect: 'manual', signal: AbortSignal.timeout(30000) });
  await response.arrayBuffer();
  // Once Cloudflare Access guards the portal, the login page is Access's own:
  // the edge answers with a redirect to the team's sign-in, which is a pass.
  const toAccess = path.startsWith('/admin') && [301, 302, 303].includes(response.status) &&
    /^https:\/\/[^/]+\.cloudflareaccess\.com\//.test(response.headers.get('location') ?? '');
  if (response.status !== 200 && !toAccess) throw new Error(`${path}: HTTP ${response.status}`);
  console.log(`PASS GET ${path}`);
}
