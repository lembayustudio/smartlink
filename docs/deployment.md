# Deployment preparation

Wrangler is CI-only infrastructure tooling, pinned in `.wrangler-version`. No application dependency is added. Future CI must verify the installed version and verified dist artifact before upload.

Release workflow remains inactive. Version upload and production promotion must be separate, with explicit owner approval before promotion. Initial Worker bootstrap, credentials, preview access, domain routing and rollback must be verified before enabling release. No deploy commands should run during repository setup.
