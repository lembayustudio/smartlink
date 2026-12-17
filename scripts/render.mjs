import { readSource } from './source.mjs';

const entities = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  '{': '&#123;', '}': '&#125;',
};

// Values are text or quoted attributes only. Partials are trusted local source,
// expanded before interpolation so configuration is never parsed as markup.
export function render(source, values) {
  const html = source.replace(/{{([a-zA-Z][a-zA-Z0-9]*)}}/g, (_, key) => {
    if (!Object.hasOwn(values, key) || typeof values[key] !== 'string') {
      throw new Error('Missing template value: ' + key);
    }
    return values[key].replace(/[&<>"'{}]/g, character => entities[character]);
  });
  if (html.includes('{{') || html.includes('}}')) throw new Error('Unresolved template token');
  return html;
}

// Template paths are fixed at build time, never selected by public input.
export async function loadDocuments() {
  const directory = new URL('../src/templates/', import.meta.url);
  const read = async name => (await readSource(new URL(name + '.html', directory), 'utf8')).trimEnd();
  const shell = await read('document');
  const metadata = await read('partials/metadata');
  const partials = {
    head: await read('partials/head'),
    brand: await read('partials/brand'),
    contactActions: await read('partials/contact-actions'),
    websiteActions: await read('partials/website-actions'),
  };
  const documents = new Map();
  for (const type of ['home', 'link', 'inactive', '404']) {
    const body = await read(type);
    const source = shell.replace('{{>body}}', () => body)
      .replace('{{>metadata}}', () => type === '404' ? '' : metadata)
      .replace(/{{>(\w+)}}/g, (token, name) => Object.hasOwn(partials, name) ? partials[name] : token);
    documents.set(type, source + '\n');
  }
  return documents;
}

// Check the fixed template contract after interpolation, before dist is replaced.
// A valid config alone cannot catch a missing partial or a miswired placeholder.
export function verifyMetadata(html, page, file) {
  const expected = new Set();
  if (page.canonicalUrl !== null) {
    expected.add(render('<link rel="canonical" href="{{canonicalUrl}}">', page));
    const fields = {
      title: 'ogTitle', description: 'ogDescription', type: 'ogType',
      site_name: 'ogSiteName', url: 'canonicalUrl', image: 'ogImage',
      'image:width': 'ogImageWidth', 'image:height': 'ogImageHeight',
      'image:type': 'ogImageType', 'image:alt': 'ogImageAlt',
    };
    for (const [property, field] of Object.entries(fields)) {
      expected.add(render(`<meta property="og:${property}" content="{{${field}}}">`, page));
    }
  }

  const document = html.replace(/<!--[\s\S]*?-->/g, '');
  const start = document.indexOf('<head>');
  const end = document.indexOf('</head>');
  for (const { 0: tag, index } of document.matchAll(/<(?:link|meta)\b[^>]*>/gi)) {
    // Ignore attribute-like text inside the escaped copy.
    const attributes = tag.replace(/\scontent="[^"]*"/i, '');
    if (!/\s(?:property|name)\s*=\s*["']?og:|\srel\s*=\s*["']?canonical\b/i.test(attributes)) continue;
    if (start < 0 || index <= start || index >= end || !expected.has(tag)) {
      throw new Error('Invalid metadata (unexpected, misplaced or duplicate tag): ' + file);
    }
    expected.delete(tag);
  }
  if (expected.size) throw new Error('Invalid metadata (missing tags): ' + file);
}
