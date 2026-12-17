# Verification

CI runs on pull requests to main and pushes to main. The existing Scaffold checks
job verifies the Node.js version and runs the test suite, including production
configuration, isolated builds and a Chrome layout smoke test. It does not deploy.

For local Chrome checks set CHROME_BIN to the Chrome executable before running
npm test. Without it the browser case is skipped locally. GitHub Actions uses
the runner's google-chrome executable by default.
