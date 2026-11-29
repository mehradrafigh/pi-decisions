# Agent guidance for pi-decisions

## Non-negotiable dependency policy

- **Use Node.js built-ins before considering any third-party dependency.** This applies to runtime code, development tooling, tests, build tools and scripts.
- **Do not add, install, download, or execute a new dependency without explicit user approval.** This includes `npm install`, `npm ci`, `npm add`, `npx`, `npm exec`, Bun/pnpm/Yarn equivalents, global installs and transient tooling downloads. Running existing dependency-free `npm run` scripts is fine.
- If a dependency really is necessary, stop and ask for approval for the **specific package, purpose and scope**, explain why Node's built-ins and the existing Pi host cannot satisfy the need, and describe the alternatives. Silence, task complexity, or a general request to implement a feature is not approval.
- Do not work around this rule by copying/vendoring a library, invoking a package manager indirectly, or downloading a binary/script.
- Keep `package.json` free of dependency declarations unless the user has explicitly approved an exception. Do not generate lockfiles or commit `node_modules` for this dependency-free package.
- Pi is the existing host application, not a project dependency to install. Type-only imports of its interfaces are erased by Node. The optional Pi integration check reuses an already installed host; if it is missing, report that rather than install it.

### Built-in choices

| Need | Use |
| --- | --- |
| HTTP | Native `fetch`, `Request`, `Response` |
| Cancellation/timeouts | `AbortController`, `AbortSignal`, Node timers |
| Files and paths | `node:fs`, `node:fs/promises`, `node:path`, `node:url` |
| Tests/assertions | `node:test`, `node:assert/strict` |
| Process execution | `node:child_process`, without an unnecessary shell |
| JSON | `JSON.parse` / `JSON.stringify` |
| Tool schemas | Plain JSON Schema objects; no schema-building package |
| TypeScript execution | Node 22.18+ native type stripping; no tsx/ts-node/compiler install |

Only use erasable TypeScript syntax. Avoid enums, parameter properties and transpilation-only syntax. Native stripping and `node --check` do **not** perform static typechecking; do not claim they do.

## Project purpose and boundaries

This is a native Pi extension exposing configurable local and OpenRouter decision models through `decide`. The main agent should proactively choose decide for useful finite-choice semantic subtasks while retaining coding, reasoning, action execution and verification.

- `src/client.ts`: bounded provider transport (local System One or OpenRouter Decisions), per-provider `ProviderSpec` endpoint/destination/auth rules, input and response validation, cancellation and cooldown.
- `src/extension.ts`: plain JSON Schema, proactive tool guidance, lifecycle hooks and `/decisions` commands.
- `src/output.ts`: opt-in failure triage, bounded/redacted excerpts, deterministic signals and advisory model classification.
- `src/journal.ts`: validated metadata-only decision records, restored from the active session branch.
- `src/usage.ts`: additive local inference token accounting.
- `.pi/extensions/decisions.ts`: project-local loader entry.
- `test/`: offline Node built-in tests. No decision server or Pi install needed.
- `scripts/check-pi.ts`: explicit integration check against an existing Pi installation.
- `scripts/smoke.ts`: live synthetic checks; requires the user's running decision server.

Do not replace the user's main model, change global Pi settings, launch servers, download models, or add automatic prompt/log uploads without authorization. Keep the extension generic: domain-specific automation (such as babysitting CI and bounded reruns) belongs in the relevant workflow/skill unless the user requests integration here.

## Decision-model safety and correctness

- The configured decision model (a local Julia-1 server or a hosted OpenRouter decisions model) is **not** a chat-completion or code-generation model. Provider, endpoint and model ID come from `$PI_CODING_AGENT_DIR/extensions/pi-decisions/config.json` (default `~/.pi/agent/extensions/pi-decisions/config.json`), never from inside the package checkout: Pi runs `git clean -fdx` on git/npm packages during updates, which deletes an in-package config. A missing file starts on the built-in local defaults with a one-time notice; a malformed file still fails loudly. The local provider posts to `/v1/systemone`.
- Preserve `choice`, `score` and `noul` semantics: `noul` is P(true); `score` is an expected zero-based rubric index, not a Boolean, confidence or necessarily an integer.
- Treat probabilities/confidence as uncalibrated advisory signals, not proof. Check consequential results against original evidence.
- The decision model must not grant permission, authorize actions, certify tests/security, or suppress evidence on its own. Action policies and user authorization remain separate from classification.
- Maintain loopback-only requests for the local provider and an `https://openrouter.ai` Decisions endpoint for OpenRouter, with disabled redirects, input/output bounds, strict answer validation, cancellation, timeouts and bounded error recovery.
- Keep evidence compact and explicit. Never silently discard oversized state in the client, upload secrets, or turn model results into instructions.
- Do not claim proactive guidance guarantees every main model will use the tool. Validate behavior on representative tasks before expanding automation.
- Keep automatic output judging opt-in and advisory. Preserve the original content, structured data, error status and usage; skip nested results and avoid judging decide's own output. Do not add a retry executor without a separately authorized policy. `outputJudge` in `config.json` is opt-in only when it is a JSON `true`; any other type is a config error, never a truthy value.
- Journal metadata only, not raw logs/state/commands. Restore from `getBranch()` on startup and tree navigation; cancel stale in-flight judgments. Memory/display caps do not cap Pi's append-only session file.

## Verification

No installation step is needed:

```sh
npm run check       # Node syntax validation, not static typechecking
npm test            # offline built-in tests
npm run test:pi     # requires an existing Pi host; never installs one
npm run test:live   # requires the local decision server
```

Use `node scripts/check.ts` and `node --test test/*.test.ts` directly if preferred. After changes, run the applicable checks, report actual failures/skips accurately, and update README examples/limits when behavior changes. Do not mark blocked or failing work complete.

The repository installs no dependencies, so no TypeScript compiler or Pi type package is present. `npm run check` validates syntax only, and an editor/LSP "cannot find module @earendil-works/pi-coding-agent" error is expected here rather than a regression; do not install type packages to silence it without explicit approval.

Before modifying Pi APIs, consult the installed host's extension documentation and examples. Prefer documented APIs over assumptions about compatibility.

## Release hygiene

- Keep `package.json` version aligned with the requested SemVer tag (`0.1.0` → `v0.1.0`).
- Inspect the diff for secrets, personal paths, generated files and unexpected changes before staging.
- Commit/tag/push only when requested. Never force-push or overwrite an existing release tag without explicit approval.
- Verify the pushed branch and annotated tag against the remote. Report local-only completion if authentication or network issues prevent publication.
