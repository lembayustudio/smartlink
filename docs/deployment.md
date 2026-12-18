# Cloudflare Pages verification

The repository targets Pages Direct Upload. The project name in wrangler.jsonc
is a candidate. This configuration does not create a project, register a domain
or protect previews. Manual release is locked by default.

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

A release must use an approved digest of the verified build, with
separate staging and production approvals. Protect preview URLs before
uploading SmartLink. Verify the project, DNS, TLS and recovery plan before
cutover. No credentials or release commands are needed for these checks.

## Artifact contract

On Ubuntu, CI uses Node built-ins, GNU tar and unzip (zip for fixture tests).
It records the source commit checked out by Actions, its Git tree, repository,
run ID and producer attempt. The fresh verification job checks that identity
against its own checkout and run. Retrying only the verifier retains the
original producer attempt. A full rerun creates a new artifact.

The GitHub ZIP contains exactly these three files:

- `dist.tar` holds only the static dist directory. GNU ustar uses sorted paths,
  epoch timestamps, numeric owner/group zero and normalized permissions.
- `SHA256SUMS` lists every regular file under dist in byte order with LF endings.
- `source.json` records the source identity and SHA-256 hashes of both files.

The verifier hashes the downloaded ZIP before opening it. It checks the bundle
against values passed separately by the producing job, verifies the extracted
files and recreates the normalized tar to check its byte identity. It never
runs code from the artifact. The job summary records the GitHub artifact ID
and ZIP digest separately because the surrounding ZIP includes run metadata.
These comparisons detect substitution and corruption. A compromised producer
can change both files and hashes, so trusted workflow review remains essential.

Use the deployment payload only after a successful verification job and separate
approval. Never serve the ZIP, SHA256SUMS or source.json. GitHub retention is
14 days for CI evidence. Before any release, preserve an approved recovery copy
and its receipt separately. Expired or unverified bundles block promotion.

## Manual release controls

The workflow is inert on push, pull request and merge. Only the repository
owner can start a fresh dispatch from main. Select one operation and enter
the successful main CI run ID and its artifact ID. All four operations require
a non-expired artifact. Re-running a release job is blocked. Use a new dispatch
and a new review. Do not change main while a release is waiting for review.

| Operation | GitHub environment | Pages target | Required evidence |
| --- | --- | --- | --- |
| stage | staging | staging preview | Current main build |
| promote | production | main | Same build and accepted preview receipt |
| restore-preview | staging | staging preview | Older main build and successful preview receipt |
| rollback-production | production | Previous production deployment by ID | Older main build and successful production receipt |

### Before enabling either target

1. Verify the owner identity and protect main and workflow edits. Configure
   GitHub environments named staging and production before dispatch. Limit
   deployments to the main branch with no tags. Require the owner as reviewer,
   allow self-review for solo operation, and disable administrator bypass.
   Confirm these controls in GitHub. Offline tests cannot verify account settings.
2. After the relevant approvals, use separate environment secrets named
   `CLOUDFLARE_API_TOKEN` and environment variables named `CLOUDFLARE_ACCOUNT_ID`.
   Keep tokens out of repository-level secrets. Confirm Pages Edit scope and
   the residual risk to other projects in the same account.
3. Confirm the existing Pages project is lembayu-smartlink with production
   branch main. Prove anonymous access is blocked on preview aliases and
   deployment URLs with a neutral fixture before staging SmartLink.
   Preview protection does not cover production or the custom domain.
4. Repository switches `PAGES_STAGING_ENABLED` and `PAGES_PRODUCTION_ENABLED`
   are independent. Only the exact string `true` enables a target. Leave them
   unset until the corresponding approval. Turning off a switch does not
   cancel queued jobs. Cancel pending runs explicitly and revoke credentials
   if compromised. Never rely on a switch as the sole access control.

### Review and recovery

Read the plan summary before approving. Check the operation, commit, artifact
ID, ZIP digest, source tree and target. GitHub supplies the ZIP digest for the
selected CI artifact. The second job checks the same plan, latest main SHA,
approval history, ZIP, source receipt, tar and per-file inventory again.
The final step reads only that verified dist from a temporary directory.
Deployments use fixed branches and the pinned Wrangler. No rebuild is allowed.

Record the Pages deployment ID and receipt from the successful job. The receipt
has the form `artifact-id:zip-sha256:pages-deployment-uuid`. After verifying
staging HTTP, headers, TLS, OG, fallback, cache and recovery, the owner records
the accepted receipt in the repository variable `PAGES_STAGING_QA`. This is a
manual QA sign-off. The workflow confirms the named preview was successful
and matches the project, branch, commit and artifact marker. Preserve a separate
recovery copy and verify domain readiness before approving production.

For recovery, review and set `PAGES_RECOVERY` to the appropriate previous
receipt before dispatch. Preview recovery re-uploads the old verified payload.
Production recovery calls the Pages rollback API only for a matching successful
production deployment. Expired artifacts and superseded rerun attempts require
a separately reviewed recovery path. A first launch has no prior production
version. Prepare DNS and public-hostname recovery before the initial cutover.

If a command times out or post-deployment checks fail, inspect Pages before
retrying. An external change may have succeeded. Confirm the canonical production
deployment and repeat the HTTP checks. No step changes DNS or grants access.

### Offline tests

Run `node --test tests/integration/release.test.mjs` on Linux with zip, unzip
and GNU tar. The suite injects fixtures for GitHub reviews, Pages API calls and
Wrangler. It checks policy logic only. A real waiting job, rejection, access
restrictions, upload and rollback still require authorized live verification.
