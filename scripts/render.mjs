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

export async function loadDocument() {
  const directory = new URL('../src/templates/', import.meta.url);
  const [document, head] = await Promise.all([
    readFile(new URL('document.html', directory), 'utf8'),
    readFile(new URL('partials/head.html', directory), 'utf8'),
  ]);
  return document.replace('{{>head}}', () => head.trimEnd());
}
