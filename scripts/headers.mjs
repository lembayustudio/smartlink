// TAS v0.2.0: one global Workers Static Assets rule. Keep the contract
// independent of src/_headers so changes must pass review in both places.
const policy = {
  'Content-Security-Policy': [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self'",
    "font-src 'self'", "connect-src 'none'", "object-src 'none'", "base-uri 'none'",
    "form-action 'none'", "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'X-Robots-Tag': 'noindex',
};

export function verifyHeaders(source) {
  // Accept only our canonical single block. Additional paths, removals and
  // duplicate fields could change the effective policy on individual routes.
  const [scope, ...lines] = source.split(/\r?\n/);
  if (scope !== '/*') throw new Error('Expected global /* rule in _headers');
  const missing = new Set(Object.keys(policy));
  for (const line of lines) {
    if (line === '') continue;
    const field = /^  ([A-Za-z-]+): (.+)$/.exec(line);
    if (!field) throw new Error('Unexpected rule or malformed field in _headers');
    const [, name, value] = field;
    if (!missing.delete(name)) throw new Error('Unexpected or duplicate header: ' + name);
    if (value !== policy[name]) throw new Error('Incorrect header value: ' + name);
  }
  if (missing.size) throw new Error('Missing headers: ' + [...missing].join(', '));
}
