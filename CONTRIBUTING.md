# Contributing to harforge

Thanks for your interest in contributing to `harforge`!

## Design principles
1. **Zero runtime dependencies** — everything in `src/` must use Node.js built-ins only.
2. **100% offline & safe by default** — never send data over the network; always sanitize sensitive headers/PII before generating artifacts.
3. **Deterministic output** — same input HAR should produce identical generated files and snapshots.

## Local development
```bash
git clone https://github.com/leeminwuk/harforge.git
cd harforge
npm install
npm run typecheck
npm test
```

## Running the CLI locally
```bash
npm run build
node dist/cli.js inspect test/fixtures/sample.har
```

## Submitting a Pull Request
1. Fork the repository and create a topic branch (`feat/...` or `fix/...`).
2. Add unit/CLI tests covering your change in `test/`.
3. Never commit real `.har` captures containing personal cookies, tokens, or PII — use synthetic fixtures only.
4. Run `npm run typecheck && npm test` and open a PR.
