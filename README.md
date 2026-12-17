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

The four HTML templates include native links. Approved production assets are integrated. Full
social metadata and redirection are pending. Do not deploy this output.
