# Verification

On pull requests to main and pushes to main, Scaffold checks runs
`npm run verify` with the exact Node version in .nvmrc. The test suite
requires google-chrome on GitHub Actions. Set CHROME_BIN locally to include
the browser regressions.

CI then checks the separate Pages toolchain lock, installs it without lifecycle
scripts and runs a local Pages smoke test against that build. No release job,
environment secrets, persistent checkout credentials or upload steps are used.
See [deployment checks](../../docs/deployment.md) for local reproduction.
