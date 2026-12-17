import { readFile } from 'node:fs/promises';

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
  const read = async name => (await readFile(new URL(name + '.html', directory), 'utf8')).trimEnd();
  const shell = await read('document');
  const partials = {
    head: await read('partials/head'),
    brand: await read('partials/brand'),
    contactActions: await read('partials/contact-actions'),
    websiteActions: await read('partials/website-actions'),
  };
  const documents = new Map();
  for (const type of ['home', 'link', 'inactive', '404']) {
    const body = await read(type);
    const canonical = type === '404' ? '' : '<link rel="canonical" href="{{canonicalUrl}}">';
    const source = shell.replace('{{>body}}', () => body)
      .replace('{{>canonical}}', () => canonical)
      .replace(/{{>(\w+)}}/g, (token, name) => Object.hasOwn(partials, name) ? partials[name] : token);
    documents.set(type, source + '\n');
  }
  return documents;
}
