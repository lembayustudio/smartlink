# Cloudflare Pages verification

The repository targets Pages Direct Upload. The project name in wrangler.jsonc
is a candidate. This configuration does not create a project, register a domain
or protect previews. Release automation is disabled.

From the repository root on Linux with the pinned Node runtime, npm and Chrome:

```sh
CHROME_BIN=google-chrome npm run verify
node tools/deployment/check-lock.mjs
npm ci --prefix tools/deployment --ignore-scripts --no-audit --no-fund
node tools/deployment/check-pages.mjs
```

The application remains dependency-free. Update .wrangler-version, the isolated
manifest, lockfile and independently checked npm SHA-512 pin together. Review
transitive changes and run `npm audit --prefix tools/deployment` when updating.
Only dist is eligible for future upload.

The check inspects the installed CLI version and deploy help. Pages deploy has
no dry-run switch in this version. The only server started is Pages dev on
127.0.0.1:8877, using a temporary home without inherited credentials.
Local checks compare HTTP responses with the build, including custom 404 bytes,
directory redirects, static assets and all six security headers. These checks
cannot verify a remote project, account permissions, CDN behavior or TLS.

## DEP04-F01

Wrangler 4.176.0 excludes _headers from public files but can then try to
stat _headers/index.html. On Node 24.24.0 this can produce ENOTDIR. The
local probe warns only on that exact 502 diagnostic for this pin. A served
control file, a different error or a mismatch on any public route fails.
Recheck the diagnostic on every upgrade. Never use this exception on a
live host. Require a real 404 for /_headers in staging before promotion.

## Release boundaries

A future release must use an approved digest of the verified build, with
separate staging and production approvals. Protect preview URLs before
uploading SmartLink. Verify the project, DNS, TLS and recovery plan before
cutover. No credentials or release commands are needed for these checks.
