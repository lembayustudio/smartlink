import { join } from 'node:path';

const logo = 'assets/images/lembayu-logo.svg';
const icons = ['favicon.ico', 'favicon.svg', 'apple-touch-icon.png'];

// These fixed templates have exactly one stylesheet, one logo and at most
// one script. Fail on resource changes until they are accounted for.
function checkResources(html, file, stylesheetUrl, scriptUrl) {
  const expected = new Set([
    `<link rel="stylesheet" href="${stylesheetUrl}">`,
    '<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">',
    '<link rel="icon" href="/favicon.svg" type="image/svg+xml" sizes="any">',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180">',
    `<img class="brand-logo" src="/${logo}" width="1750" height="650" alt="Lembayu Studio">`,
  ]);
  if (scriptUrl) expected.add(`<script defer src="${scriptUrl}">`);
  const markup = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const [tag, name] of markup.matchAll(/<([a-z][\w:-]*)\b[^>]*>/gi)) {
    if (expected.delete(tag) || tag.startsWith('<link rel="canonical" ')) continue;
    // Attribute values can contain user-provided text such as "onload=".
    const attributes = tag.replace(/"[^"]*"|'[^']*'/g, '');
    if (/^(?:link|img|script|style|base|iframe|object|embed|audio|video|source|image|use)$/i.test(name)
        || /\s(?:on\w+|style|src|srcset|http-equiv|ping)\s*=/i.test(attributes)) {
      throw new Error('Unexpected page resource: ' + file);
    }
  }
  if (expected.size) throw new Error('Missing page resource: ' + file);
}

// Reconstruct the public inventory from validated inputs, independently of
// the files queued by the builder. verifyFiles later checks the staged bytes.
export function checkOutput(files, { links, assets, stylesheetUrl, redirectUrl }) {
  const pages = new Map([['index.html', false], ['404.html', false]]);
  for (const link of links) pages.set(join(link.slug, 'index.html'), link.status === 'active');
  const css = join(stylesheetUrl.slice(1));
  const js = redirectUrl && join(redirectUrl.slice(1));
  const allowed = new Set([
    ...pages.keys(), ...icons, '_headers', join('licenses', 'LUCIDE-LICENSE.txt'), join(logo), css,
  ]);
  if (links.some(link => link.status === 'active')) {
    if (!js) throw new Error('Missing redirect script path');
    allowed.add(js);
  }
  for (const { path } of assets.values()) allowed.add(join(path));
  for (const file of files.keys()) {
    if (!allowed.delete(file)) throw new Error('Unexpected public file: ' + file);
  }
  if (allowed.size) throw new Error('Missing public files: ' + [...allowed].join(', '));

  if (/^\s*(?:Link|Refresh)\s*:/im.test(files.get('_headers').toString())) {
    throw new Error('Unexpected resource or redirect header');
  }
  const styles = files.get(css).toString().replace(/\/\*[\s\S]*?\*\//g, '');
  if (/@(?:import|font-face)\b|\b(?:url|image-set)\s*\(/i.test(styles)) {
    throw new Error('Unexpected CSS resource');
  }
  const shared = files.get(css).length + files.get(join(logo)).length;
  const report = [];
  for (const [file, active] of pages) {
    const html = files.get(file);
    const script = active ? files.get(js).length : 0;
    const limit = active ? 37_000 : 35_000;
    const total = html.length + shared + script;
    if (total > limit) throw new Error(`${file} exceeds ${limit} total bytes`);
    checkResources(html.toString(), file, stylesheetUrl, active ? redirectUrl : undefined);
    report.push(`${file}: ${total}/${limit} bytes (JS ${script})`);
  }
  report.push('Separate icon sizes: ' + icons.map(file => file + ' ' + files.get(file).length).join(', '));
  return report;
}
