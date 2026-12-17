import { createHash } from 'node:crypto';
import { readSource } from './source.mjs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadValidatedConfig } from './validate.mjs';
import { loadDocuments, render } from './render.mjs';
import { writeOutput } from './output.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

function pages(config) {
  return [
    {
      path: '/',
      title: config.name,
      template: 'home',
      description: 'Explore our work or get in touch with us.',
    },
    ...config.links.map(link => ({
      path: `/${link.slug}/`,
      title: link.page.title,
      template: link.status === 'active' ? 'link' : 'inactive',
      destination: link.destination,
      description: link.page.description,
    })),
    {
      path: null,
      title: 'Link Not Found — Lembayu Studio',
      template: '404',
      description: "The link you're looking for doesn't exist. You can still visit our website or contact us on WhatsApp.",
    },
  ];
}

export async function build() {
  const images = new Map();
  const config = await loadValidatedConfig(
    new URL('../config/', import.meta.url), join(root, 'src/assets/images/og'), images,
  );
  const files = new Map();
  function add(name, data) {
    if (files.has(name)) throw new Error('Output collision: ' + name);
    files.set(name, Buffer.from(data));
  }

  // Explicit inputs only. Do not recursively publish src, config or private artwork.
  for (const [name, bytes] of images) {
    const hash = createHash('sha256').update(bytes).digest('hex');
    const dot = name.lastIndexOf('.');
    add(join('assets', 'og', name.slice(0, dot) + '.' + hash + name.slice(dot)), bytes);
  }
  for (const name of ['favicon.ico', 'favicon.svg', 'apple-touch-icon.png', 'lembayu-logo.svg']) {
    const target = name === 'lembayu-logo.svg' ? join('assets', 'images', name) : name;
    const bytes = await readSource(join(root, 'src/assets/images', name));
    if (name === 'lembayu-logo.svg' && bytes.length > 15_000) throw new Error('Logo exceeds 15000 bytes');
    add(target, bytes);
  }
  const notice = join('licenses', 'LUCIDE-LICENSE.txt');
  add(notice, await readSource(join(root, 'src', notice)));

  const css = await readSource(join(root, 'src/assets/css/main.css'));
  if (!css.toString().trim() || css.length > 10_000) throw new Error('Invalid CSS size (1–10000 bytes)');
  const cssName = 'main.' + createHash('sha256').update(css).digest('hex') + '.css';
  add(join('assets', 'css', cssName), css);
  const stylesheetUrl = '/assets/css/' + cssName;

  const headers = await readSource(join(root, 'src', '_headers'), 'utf8');
  if (!/^\s*X-Robots-Tag:\s*noindex\s*$/im.test(headers)) throw new Error('Missing noindex header');
  add('_headers', headers);

  const documents = await loadDocuments();
  for (const { path, template, destination = config.generalEnquiry, ...page } of pages(config)) {
    // Keep public paths slash-based even when building on Windows.
    const file = path ? join(path.slice(1), 'index.html') : '404.html';
    const canonicalUrl = path ? new URL(path, config.baseUrl).href : null;
    const html = render(documents.get(template), {
      ...page,
      stylesheetUrl,
      canonicalUrl,
      language: config.language,
      name: config.name,
      websiteUrl: config.websiteUrl,
      whatsappUrl: `https://wa.me/${destination.phone}?text=${encodeURIComponent(destination.message)}`,
    });
    if (!html.startsWith('<!doctype html>') || !html.includes('<meta name="robots" content="noindex">')
        || !html.includes(`<link rel="stylesheet" href="${stylesheetUrl}">`)
        || !html.includes('<title>') || !html.includes('<header>')
        || !html.includes('<main>') || !html.includes('<h1>')
        || !html.includes('class="action-primary"') || !html.includes('class="action-secondary"') || !html.trimEnd().endsWith('</html>')) {
      throw new Error('Incomplete document: ' + file);
    }
    // Measure after URL encoding and HTML escaping, before replacing dist.
    if (Buffer.byteLength(html) > 10_000) throw new Error(file + ' exceeds 10000 HTML bytes');
    add(file, html);
  }
  await writeOutput(root, files);
  return files.size;
}

if (import.meta.main) {
  try {
    console.log(`Built and verified ${await build()} files in dist/ (development only).`);
  } catch (error) {
    console.error('Build failed:', error.message);
    process.exitCode = 1;
  }
}
