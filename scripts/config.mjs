import { readSource } from './source.mjs';

async function readJson(url) {
  const text = await readSource(url, 'utf8');
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new SyntaxError(`Invalid JSON in ${url.pathname}`, { cause });
  }
}

export async function loadConfig(directory = new URL('../config/', import.meta.url)) {
  const [site, links] = await Promise.all([
    readJson(new URL('site.json', directory)),
    readJson(new URL('links.json', directory)),
  ]);
  return { site, links };
}

function inherit(defaults, overrides) {
  if (overrides === undefined) return { ...defaults };
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new TypeError('Expected an override object');
  }
  // Explicit invalid values must remain visible to the resolved-config validator.
  return { ...defaults, ...overrides };
}

// Validate the raw config before resolution, including dormant overrides.
// Renderers receive effective values only. Reactivation uses the original input.
export function resolveConfig({ site, links }) {
  const { defaults, inactive, ...identity } = site;
  return {
    ...identity,
    generalEnquiry: { ...defaults.destination },
    homeOg: { ...defaults.og },
    links: links.map(({ slug, status, page, destination, og }) => {
      if (status === 'inactive') {
        return {
          slug, status,
          page: { ...inactive.page },
          og: { ...inactive.og },
          destination: { ...defaults.destination },
        };
      }
      if (status !== 'active') throw new TypeError('Unknown link status');
      if (og && Object.hasOwn(og, 'image') && !Object.hasOwn(og, 'imageAlt')) {
        throw new TypeError('Custom image requires its own imageAlt');
      }
      return {
        slug, status,
        page: { ...page },
        og: inherit(defaults.og, og),
        destination: inherit(defaults.destination, destination),
      };
    }),
  };
}
