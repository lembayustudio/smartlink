# Lembayu SmartLink

Static site under development. Use Node.js 24.24.0. No package installation is required.

- `npm run validate` checks the configuration and local image inputs.
- `npm test` runs unit and integration tests in Node.js.
- `npm run build` generates development pages, headers, versioned CSS and OG files.
- `npm run verify` runs validation, tests and the build in order.

The build replaces the generated `dist/` directory after verifying staged files.
Keep source files outside it. Concurrent builds stop if `.smartlink-build/` exists.
After an interrupted build, confirm no build is running and inspect that directory
before cleanup. If `dist/` is missing, restore `.smartlink-build/previous/` first.

The home page and known links include a canonical URL and ten Open Graph tags
in the initial HTML. The 404 page omits both. The build checks these tags
against the resolved values before replacing `dist/`.

Active links inherit missing OG fields from `site.defaults.og`. For custom
artwork, put a 1200×630 JPEG or PNG in `src/assets/images/og/` and set both
`og.image` (filename only) and `og.imageAlt` on the link. Target 300 KB or
less, with a hard limit of 1 MB. Inactive links use the shared inactive
preview. Their overrides are still validated and restored on reactivation.

Only active links load the deferred, versioned redirect script. It attempts
one same-tab navigation using the WhatsApp button's URL. Both native links
remain usable if the script fails or navigation is blocked. Root, inactive
and 404 pages use no JavaScript. Live verification is pending. Do not deploy.

## Response headers

The build copies `src/_headers` to `dist/_headers`. Before replacing `dist/`, it
checks the output against the six required fields in `scripts/headers.mjs`.
Keep one global `/*` rule and use the existing field names, indentation and
values. Review any policy change alongside the validator and tests.

The Chrome navigation tests apply these response headers to top-level pages
and their assets. The separate iframe layout test measures geometry without
the frame restrictions. Check actual Cloudflare responses, including errors
and redirects, in staging.

## Build budgets

The build reports uncompressed bytes for each generated page. The total includes
the final HTML (including inline icons), shared CSS, logo and, for active links,
the redirect script. These are file sizes, without HTTP headers or compression.

| Resource | Maximum bytes |
| --- | ---: |
| HTML per page | 10,000 |
| Shared CSS | 10,000 |
| Logo | 15,000 |
| Active redirect script | 2,000 |
| Active page total | 37,000 |
| Home, inactive or 404 total | 35,000 (zero JS) |

Favicon sizes and Chrome test requests are reported separately. OG previews and
external destinations are excluded. New resource loads require a corresponding
update to the budget checks. Only configured pages, fixed public files and
versioned assets may enter the staged build. A failed check leaves the previous
output in place.
