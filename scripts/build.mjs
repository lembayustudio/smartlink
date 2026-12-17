import { createHash } from 'node:crypto';
import { readSource } from './source.mjs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadValidatedConfig } from './validate.mjs';
import { mapOgAssets } from './images.mjs';
import { loadDocuments, render, verifyMetadata } from './render.mjs';
import { writeOutput } from './output.mjs';
import { checkOutput } from './budget.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

export function resolvePages(config, assets) {
  // Inheritance and inactive overrides have already been resolved and validated.
  function metadata(path, og) {
    const image = assets.get(og.image);
    if (!image) throw new Error(`Missing OG asset for ${path}: ${og.image}`);
    const canonicalUrl = new URL(path, config.baseUrl).href;
    return {
      path, canonicalUrl,
      ogTitle: og.title,
      ogDescription: og.description,
      ogType: 'website',
      ogSiteName: config.name,
      ogUrl: canonicalUrl,
      ogImage: image.url,
      ogImageWidth: image.width,
      ogImageHeight: image.height,
      ogImageType: image.type,
      ogImageAlt: og.imageAlt,
    };
  }

  return [
    {
      ...metadata('/', config.homeOg),
      title: config.name,
      template: 'home',
      description: 'Explore our work or get in touch with us.',
    },
    ...config.links.map(link => ({
      ...metadata(`/${link.slug}/`, link.og),
      title: link.page.title,
      template: link.status === 'active' ? 'link' : 'inactive',
      destination: link.destination,
      description: link.page.description,
    })),
    {
      path: null,
      canonicalUrl: null,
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
  const assets = mapOgAssets(images, config.baseUrl);
  for (const { path, bytes } of assets.values()) add(join(path), bytes);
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

  let redirectUrl;
  if (config.links.some(link => link.status === 'active')) {
    const script = await readSource(join(root, 'src/assets/js/redirect.js'));
    if (!script.toString().trim() || script.length > 2_000) throw new Error('Invalid redirect script size');
    const name = 'redirect.' + createHash('sha256').update(script).digest('hex') + '.js';
    add(join('assets', 'js', name), script);
    redirectUrl = '/assets/js/' + name;
  }

  const headers = await readSource(join(root, 'src', '_headers'), 'utf8');
  if (!/^\s*X-Robots-Tag:\s*noindex\s*$/im.test(headers)) throw new Error('Missing noindex header');
  add('_headers', headers);

  const documents = await loadDocuments();
  for (const { path, template, destination = config.generalEnquiry, ...page } of resolvePages(config, assets)) {
    // Keep public paths slash-based even when building on Windows.
    const file = path ? join(path.slice(1), 'index.html') : '404.html';
    const whatsappUrl = `https://wa.me/${destination.phone}?text=${encodeURIComponent(destination.message)}`;
    const html = render(documents.get(template), {
      ...page,
      stylesheetUrl,
      language: config.language,
      name: config.name,
      websiteUrl: config.websiteUrl,
      whatsappUrl,
      redirectUrl: template === 'link' ? redirectUrl : undefined,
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
    verifyMetadata(html, page, file);
    const active = template === 'link';
    const scripts = html.match(/<script\b/gi) || [];
    if (scripts.length !== (active ? 1 : 0) || (active && (
      !html.includes(`<script defer src="${redirectUrl}"></script>`) ||
      !html.includes(render('<a class="action-primary" href="{{whatsappUrl}}">', { whatsappUrl }))
    ))) throw new Error('Invalid redirect markup: ' + file);
    add(file, html);
  }
  const report = checkOutput(files, { links: config.links, assets, stylesheetUrl, redirectUrl });
  await writeOutput(root, files);
  if (import.meta.main) console.log(report.join('\n'));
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
