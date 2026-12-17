import { loadConfig, resolveConfig } from './config.mjs';
import { checkImages, validImageName } from './images.mjs';

// Keep generated file names and platform-owned routes out of the slug namespace.
const reserved = new Set(['assets', 'index', '404', 'robots', 'sitemap', 'favicon', 'cdn-cgi']);
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const string = value => typeof value === 'string' && value.isWellFormed();
const nonempty = value => string(value) && value.trim().length > 0
  && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function rule(predicate, message) {
  return (value, path, errors) => {
    if (!predicate(value)) errors.push(`${path}: ${message}`);
  };
}

function object(fields, optional = []) {
  return (value, path, errors) => {
    if (!record(value)) {
      errors.push(`${path}: expected object`);
      return;
    }
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(fields, key)) errors.push(`${path}: unknown field ${JSON.stringify(key)}`);
    }
    for (const [key, check] of Object.entries(fields)) {
      const field = path + '.' + key;
      if (Object.hasOwn(value, key)) check(value[key], field, errors);
      else if (!optional.includes(key)) errors.push(`${field}: required`);
    }
  };
}

const text = rule(nonempty, 'expected non-empty text');
const exact = expected => rule(value => value === expected, 'expected ' + expected);
// These are the only two approved origins. Reject credentials, ports, paths,
// query strings and URL parser normalisation tricks before generating links.
const origin = url => rule(value => value === url || value === url + '/', 'expected ' + url);
const identity = {
  name: exact('Lembayu Studio'),
  baseUrl: origin('https://go.lembayu.com'),
  websiteUrl: origin('https://lembayu.com'),
  language: exact('en'),
};
const destinationFields = {
  type: exact('whatsapp'),
  phone: rule(v => string(v) && /^[1-9][0-9]{1,14}$/.test(v), 'expected international digits, maximum 15'),
  message: text,
};
const destination = object(destinationFields);
const page = object({ title: text, description: text });

function schema(resolved, images) {
  function og(value, path, errors, partial = false) {
    const fields = {
      title: text, description: text, imageAlt: text,
      image: (name, key, issues) => {
        if (validImageName(name)) images.set(name, key);
        else issues.push(`${key}: expected a local JPEG or PNG filename`);
      },
    };
    object(fields, partial ? Object.keys(fields) : [])(value, path, errors);
    if (partial && record(value) && Object.hasOwn(value, 'image') && !Object.hasOwn(value, 'imageAlt')) {
      errors.push(`${path}.imageAlt: required for a custom image`);
    }
  }

  const slugs = new Set();
  const link = object({
    slug(value, path, errors) {
      if (!string(value) || !slugPattern.test(value)) errors.push(`${path}: invalid slug`);
      else if (reserved.has(value)) errors.push(`${path}: reserved slug`);
      else if (slugs.has(value)) errors.push(`${path}: duplicate slug`);
      else slugs.add(value);
    },
    status: rule(v => v === 'active' || v === 'inactive', 'expected active or inactive'),
    page,
    destination: resolved ? destination : object(destinationFields, Object.keys(destinationFields)),
    og: (value, path, errors) => og(value, path, errors, !resolved),
  }, resolved ? [] : ['destination', 'og']);

  function links(value, path, errors) {
    if (!Array.isArray(value)) errors.push(`${path}: expected array`);
    else value.forEach((item, i) => link(item, `${path}[${i}]`, errors));
  }
  if (resolved) return object({ ...identity, generalEnquiry: destination, homeOg: og, links });
  return object({
    site: object({
      ...identity,
      defaults: object({ destination, og }),
      inactive: object({ page, og }),
    }),
    links,
  });
}

export function validateResolved(config) {
  const errors = [];
  schema(true, new Map())(config, 'resolved', errors);
  return errors;
}

// Reject dormant overrides too: changing a link's status must never make an
// unchecked destination or image eligible for publication.
export async function validateConfig(raw, imageDir, imageFiles) {
  const errors = [];
  const images = new Map();
  schema(false, images)(raw, 'config', errors);
  const warnings = await checkImages(images, errors, imageDir, imageFiles);
  if (errors.length) return { errors, warnings };
  const config = resolveConfig(raw);
  errors.push(...validateResolved(config));
  return errors.length ? { errors, warnings } : { config, errors, warnings };
}

export async function loadValidatedConfig(directory, imageDir, imageFiles) {
  const raw = await loadConfig(directory);
  const result = await validateConfig(raw, imageDir, imageFiles);
  for (const warning of result.warnings) console.warn(warning);
  if (result.errors.length) throw new Error(result.errors.join('\n'));
  if (imageFiles) {
    // Validate dormant overrides but only package shared and effective artwork.
    const used = new Set([raw.site.defaults.og.image, raw.site.inactive.og.image]);
    for (const link of result.config.links) used.add(link.og.image);
    for (const name of imageFiles.keys()) if (!used.has(name)) imageFiles.delete(name);
  }
  return result.config;
}

if (import.meta.main) {
  try {
    const config = await loadValidatedConfig();
    console.log(`Validated site and ${config.links.length} SmartLinks.`);
  } catch (error) {
    console.error('Validation failed:\n' + error.message);
    process.exitCode = 1;
  }
}
