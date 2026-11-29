# pi-decisions

A native Pi extension that adds an advisory finite-choice decision model beside your main coding model. It supports:

- **Local decision models** served through a local llama.cpp System One-compatible server endpoint. See the [llama.cpp server documentation](https://github.com/ggml-org/llama.cpp/tree/master/tools/server) for the HTTP server; `llama-cli` itself is not the HTTP service.
- **OpenRouter Decisions models** such as Jev and other models exposed with `output_modalities=decisions`.

The decision model handles bounded classification, routing, relevance checks, and rubric scoring. Pi remains responsible for planning, coding, tool execution, authorization, and verification.

## Installation

Pi requires a version **greater than 1.5**.

Install the extension using your normal Pi extension installation method (`pi install https://github.com/mehradrafigh/pi-decisions`), or clone/copy this repository as an extension package under `~/.pi/agent/extensions/pi-decisions/`.

### Configuration location

The extension reads its configuration from the Pi agent directory, **not** from inside the package:

```text
${PI_CODING_AGENT_DIR:-~/.pi/agent}/extensions/pi-decisions/config.json
```

This matters for git and npm installs: Pi reconciles those packages with `git clean -fdx`, so a config file inside the checkout is deleted on every `pi update --extensions`. Keeping it in the agent directory survives updates. `--agent-dir`/`PI_CODING_AGENT_DIR` are respected, and the path can be relocated without editing code.

No configuration step is required to start. With no config file the extension loads on built-in local defaults (`http://127.0.0.1:6656/v1`) and says so once per session with the exact path. Recommended setup:

1. Run `/decisions config` and adjust provider, base URL, and model in the modal, or write the file by hand:

   ```sh
   mkdir -p "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/extensions/pi-decisions"
   cp config.example.json "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/extensions/pi-decisions/config.json"
   chmod 600 "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/extensions/pi-decisions/config.json"
   ```

2. Start or reload Pi with `/reload`.
3. Run `/decisions check` to test connectivity.

If Pi is already running in the project, accept the project-trust prompt when appropriate. The extension does not change Pi's global provider, main model, or settings.

### Packaging configuration

`config.json` is intentionally a local runtime file and must not contain a value committed to the repository. The public package includes `config.example.json` as a template and a built-in copy of those defaults in `src/settings.ts`; the example file is documentation and is never read at runtime.

A missing `config.json` is not an error: the extension starts on the built-in local defaults and announces it once per session. A **malformed** `config.json` still fails loudly with the file path, because silently substituting a different provider would hide a broken configuration. Delete the file to return to the defaults.

## Providers

### Local llama.cpp System One

Use this when a local llama.cpp server or router exposes the System One decision endpoint. The local server must already be running; this extension does not start it or download models.

The System One decision protocol is a specialized llama.cpp API rather than a chat-completions request. The client sends `state`, typed `questions`, and a model ID to `/v1/systemone`, then validates the structured answers. See the [llama.cpp System One implementation and API discussion](https://github.com/ggml-org/llama.cpp/pull/29818) before configuring a local server.

```json
{
  "provider": "local",
  "baseUrl": "http://127.0.0.1:6656/v1",
  "model": "Julia-1-BF16",
  "timeoutMs": 10000,
  "outputJudge": false
}
```

The local endpoint must use `127.0.0.1` or `[::1]` and end in `/v1`. Requests are sent to `/v1/systemone`.

### OpenRouter

Use this for OpenRouter decision models. A local llama.cpp server is not required.

```json
{
  "provider": "openrouter",
  "baseUrl": "https://openrouter.ai/api/alpha/decisions",
  "model": "typesafe/jev-1.14",
  "apiKey": "your-openrouter-key",
  "timeoutMs": 10000,
  "outputJudge": false
}
```

The API key is configured in `config.json`, not in the repository or a prompt. Protect the file with restrictive permissions:

```sh
chmod 600 "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/extensions/pi-decisions/config.json"
```

Discover current Decisions model IDs with:

```sh
curl -s 'https://openrouter.ai/api/v1/models?output_modalities=decisions'
```

Use the exact model slug returned by OpenRouter. Model names, revisions, availability, and pricing can change.

## Configuration

All extension settings are configured in `config.json`:

| Key | Required | Description |
|---|---:|---|
| `provider` | yes | `local` or `openrouter` |
| `baseUrl` | yes | Provider endpoint; validated for the selected provider |
| `model` | yes | Exact model ID sent to the provider |
| `apiKey` | OpenRouter only | OpenRouter API key. A `local` config never sends it. |
| `timeoutMs` | no | Request timeout; defaults to `10000` and must be 100–120000 |
| `outputJudge` | no | Must be a JSON boolean. `true` enables the opt-in automatic output judge at startup; any other type is a configuration error, so `"false"` cannot silently enable it. |

There is no default OpenRouter API key: that provider requires one in `config.json`. When no `config.json` exists, the provider, endpoint, and model fall back to the built-in local defaults. When a file exists, a field present in it always wins; the env fallbacks (`DECISIONS_PROVIDER`, `DECISIONS_BASE_URL`, `OPENROUTER_BASE_URL`, `DECISIONS_MODEL`, `DECISIONS_TIMEOUT_MS`, `DECISIONS_OUTPUT_JUDGE`) apply only to fields the file omits, which is also how `scripts/smoke.ts` configures itself without a config file. The extension reads `config.json` from the agent directory shown above, so it survives package updates.

`/decisions config` opens a rounded, theme-colored modal with all connection and behavior settings in one list (no tabs or search input). Provider opens a choice list; timeout and the output judge cycle through fixed values, while base URL, model (for either provider), and the OpenRouter API key accept typed input. Changing providers selects compatible endpoint/model defaults; selecting the current provider preserves custom values. API keys are masked while editing. Accepted changes **autosave** atomically to `config.json` and apply immediately: selecting a fixed value or pressing Enter in a text field saves without closing the modal. `Esc` closes the modal without undoing autosaved changes; inside a text field it cancels only that unsubmitted edit. **Save changes** or `Ctrl-S` explicitly saves, confirms success and closes the modal; `Ctrl-S` also includes text still being edited. Incomplete OpenRouter setup stays pending until its required API key is entered, at which point the complete configuration autosaves. Pending changes are labelled in the modal and discarded on close; rejected values or failed writes leave the last valid `config.json` untouched. The modal reports Pi as blocked while it waits for input and labels its hints with your configured `tui.select.*` keys. Saves create the file (and its directory) when it does not exist yet, with mode `0600`.

## Basic usage

Run normal Pi requests. The main model can call the `decide` tool when a bounded decision is useful:

```text
Triage these issue descriptions into bug, feature request, documentation, or unknown.
```

The model-callable tool is:

```js
tools.decide({
  state: "The build failed with MODULE_NOT_FOUND.",
  questions: {
    cause: {
      type: "choice",
      instructions: "What category best describes this failure?",
      criteria: {
        dependency: "A missing dependency or module",
        syntax: "A source-code syntax error",
        unknown: "Insufficient evidence"
      }
    }
  }
})
```

For codemode, `tools.decide(...)` returns a structured result object. Batch independent items with `Promise.allSettled`, and put multiple questions about the same evidence into one call.

The tool has no file, search, shell, or text-generation access. Gather evidence with normal Pi tools first. The decision result is advisory data, not authorization or proof.

## Commands

| Command | Effect |
|---|---|
| `/decisions` or `/decisions status` | Show provider, model, counters, and configuration status without contacting the provider |
| `/decisions check` | Run one synthetic live classification request |
| `/decisions config` | Open the settings modal to change `config.json` without editing it by hand |
| `/decisions on` / `/decisions off` | Enable or disable the tool and automatic judging for this session |
| `/decisions output on` / `/decisions output off` | Enable or disable automatic failure-output judging |
| `/decisions output` | Show output-judge state and its latest decision |
| `/decisions last` | Show the latest decision metadata |
| `/decisions log` | Show recent decision metadata on the active branch |

## Supported question types and limits

The extension currently supports three question types:

- **`choice`** — choose among 2–20 named options and return probabilities.
- **`score`** — evaluate against 2–10 ordered rubric levels and return an expected zero-based score.
- **`noul`** — return P(true), not a Boolean. Explicit `false` and `true` criteria are recommended.

OpenRouter also documents a **`box`** question type. A box question asks a multimodal decision model to localize an object or region in an image or other supported media, returning coordinates such as `top`, `bottom`, `left`, and `right`. This extension does not expose `box` questions yet because its input model, JSON Schema, validation, and response parser currently support compact text state plus `choice`, `score`, and `noul` only. Supporting `box` would additionally require a safe multimodal input contract and coordinate validation. OpenRouter models that require `box` questions therefore cannot use that capability through this extension yet.

Limits:

- 16 questions per request
- 12,000 UTF-8 bytes of state (the tool schema caps characters at 12,000, so multibyte text reaches the byte limit first)
- 24,000 bytes for the complete request
- 1,000 characters per question
- 300 characters per option or rubric description
- 64,000 bytes per response

Oversized input is rejected rather than silently truncated.

## Automatic failure-output judge

The output judge is optional and disabled by default. Enable it with `/decisions output on` or set `outputJudge` to `true` in `config.json`.

It observes eligible top-level `bash` and `codemode` results, applies deterministic checks where possible, and may ask the configured decision model to classify other failures as:

- `transient_service`
- `authentication`
- `configuration`
- `code_failure`
- `unknown`

It preserves the original output, status, structured data, and error state. It never reruns commands, retries CI, approves actions, or authorizes destructive operations. Evidence sent to the configured provider is bounded and best-effort redacted, but this is not a guarantee of secret detection or transcript sanitization.

## Decision journal

Successful explicit `decide` calls and automatic judgments are stored as metadata-only Pi session entries. Journal records include model, method, probabilities, latency, one token count (input plus output tokens of the local inference), and evidence redaction/truncation flags, but do not copy raw state, logs, commands, question text, or option descriptions.

The journal follows the active session branch, retains up to 100 valid records in memory, and shows at most 10 through `/decisions log`. Journal persistence does not truncate Pi's append-only session file.

## Provider architecture

`DecisionClient` depends on the `DecisionProvider` interface, and `createProvider` builds the provider for the configured name. One HTTP adapter does the transport (request shape, bearer authentication, bounded response read) for every provider; what actually differs per provider — endpoint path, destination rules and required credentials — is a `ProviderSpec` in `src/client.ts` (`local`, `openrouter`). Shared validation, cancellation, timeout, cooldown and response parsing stay outside the specs. A provider whose wire format really differs needs its own `DecisionProvider` class registered in `createProvider`.

## Privacy and security

- Never commit `config.json` or an API key to Git.
- If a key is ever committed, revoke and rotate it immediately; deleting the file is not enough because the key remains in Git history.
- The local provider accepts loopback endpoints only.
- OpenRouter requests send the configured state, questions, model ID, and API key to OpenRouter.
- The optional output judge sends selected bounded tool-output excerpts to the configured provider.
- The main Pi provider still receives normal tool inputs and results; using a local decision model does not make the entire session offline.
- Decision probabilities and confidence are uncalibrated advisory signals. Verify consequential results against the original evidence.
- Decision results never authorize commands, permissions, deployments, retries, merges, or security claims.

## Development and verification

Node.js **26 or newer** is required (`package.json` declares `engines.node >= 26`). No installation step or third-party dependency is needed.

```sh
npm run check      # Node syntax validation; not static typechecking
npm test           # Offline built-in tests
npm run test:pi    # Requires an existing Pi installation
npm run test:live  # Requires a running local decision server
```

The project uses Node built-ins, native TypeScript stripping, plain JSON Schema, and the already-installed Pi host. It does not install Pi, start servers, download models, or change global Pi settings. Because no type packages are installed, an editor or LSP may report `cannot find module @earendil-works/pi-coding-agent`; that is expected here, not a regression, and `npm run check` does not typecheck.

## Contributing

Keep provider-specific behavior inside the `ProviderSpec` entries in `src/client.ts`. Preserve bounded requests and responses, cancellation, strict response validation, metadata-only journaling, and advisory-only semantics. Run `npm run check` and `npm test` before submitting changes. Do not add dependencies without explicit approval.

See `CONTRIBUTING.md` for the development workflow.

## Security reporting

Please do not open a public issue containing credentials, API keys, private logs, or sensitive repository data. See `SECURITY.md` for reporting suspected vulnerabilities or accidental secret exposure.

## License

This project is released under the MIT License. See `LICENSE`.

## References

### OpenRouter

- [OpenRouter Decisions API](https://openrouter.ai/docs/guides/features/decisions)

### llama.cpp

- [llama.cpp HTTP server documentation](https://github.com/ggml-org/llama.cpp/tree/master/tools/server)
- [llama.cpp System One decision-model support](https://github.com/ggml-org/llama.cpp/pull/29818)

### Hugging Face

- [Decision models in llama.cpp](https://huggingface.co/blog/ggml-org/decision-models-in-llamacpp)
- [Julia-1 capabilities and limitations](https://huggingface.co/SupersonicLabs/Julia-1)
- [Julia-1 GGUF model files](https://huggingface.co/ggml-org/Julia-1-GGUF)
