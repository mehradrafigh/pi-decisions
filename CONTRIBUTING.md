# Contributing

## Development requirements

- Node.js 22.18 or newer
- An existing Pi installation is only required for `npm run test:pi`
- A running local decision server is only required for `npm run test:live`

No dependency installation is required for offline development.

## Workflow

1. Make the smallest change that solves the problem.
2. Keep provider-specific behavior inside provider adapters.
3. Preserve bounded input/output handling, cancellation, strict response validation, and advisory-only semantics.
4. Do not commit `config.json`, API keys, private logs, or generated files.
5. Run:

   ```sh
   npm run check
   npm test
   npm run test:pi
   ```

6. Update the README when public behavior, configuration, limits, or supported providers change.

Adding a runtime or development dependency requires explicit approval. Prefer Node.js built-ins and the existing Pi host APIs.
