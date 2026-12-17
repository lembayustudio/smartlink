import { readFile } from 'node:fs/promises';

// Isolate tests that intentionally change individual links from inventory edits.
export const fixtureLinks = new URL('./active-links.json', import.meta.url);

export async function fixtureConfig() {
  const site = await readFile(new URL('../../config/site.json', import.meta.url), 'utf8');
  const links = await readFile(fixtureLinks, 'utf8');
  return { site: JSON.parse(site), links: JSON.parse(links) };
}
