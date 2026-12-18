# Verification

On pull requests to main and pushes to main, Scaffold checks runs
`npm run verify` with the exact Node version in .nvmrc. The test suite
requires google-chrome on GitHub Actions. Set CHROME_BIN locally to include
the browser regressions.

CI then checks the separate Pages toolchain lock, installs it without lifecycle
scripts and runs a local Pages smoke test against that build. CI has no release job,
environment secrets, persistent checkout credentials or Pages upload steps.
See [deployment checks](../../docs/deployment.md) for local reproduction.

## Artifact verification

After the verified build, Scaffold checks snapshots the dist inventory before
installing Pages tooling. The packaging step rechecks those hashes after the
local server tests, then stores the bundle in GitHub Actions for 14 days.
Verify downloaded Pages artifact runs on a new runner and requires the exact
artifact ID, ZIP digest, tar digest, manifest digest and original build attempt.
It checks out the same source for verification only. It does not build the site.

Require both jobs to pass when reviewing a change. A PR run tests GitHub's
synthetic merge commit. Its artifact is for review only. Only an approved
main run can be considered for a future release.

## Manual release

[release.yml](release.yml) accepts manual dispatch only. A separate job produces
a plan before the protected environment review. The last step of the protected
job is the only step that can use a Pages token. See [release controls](../../docs/deployment.md#manual-release-controls).
The CI tests simulate the release logic with fixture archives and injected
in-memory services. They never dispatch a release.
