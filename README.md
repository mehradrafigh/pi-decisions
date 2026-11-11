# pi-julia

A **native Pi extension** that makes a local Julia-1 decision model available for proactive use alongside your main coding model.

Pi keeps planning, coding, tool execution and verification. Julia handles suitable **finite-choice semantic decisions**: classification, routing, relevance checks, and rubric scoring. You do not have to ask “use Julia” each time.

## Start using it

Keep your existing llama.cpp router running, then open Pi in this repository:

```sh
cd pi-julia
pi
```

If Pi is already running here, use **`/reload`**. Accept Pi's project-trust prompt if shown and you trust this extension.

The project entry is `.pi/extensions/julia.ts`. It loads `src/extension.ts` automatically. **No global settings, providers or main-model selections are changed.** This package has **no runtime or development dependencies** and needs no installation/build step. It uses native Node APIs, native TypeScript stripping, and plain JSON Schema. Pi is the already-installed host; its type-only interface imports are erased at runtime.

Check the connection once:

```text
/julia check
```

Then make normal requests, for example:

> Triage these issue descriptions into bug, feature request, documentation, or unknown, and explain the ambiguous cases.

> Here are several candidate source files and snippets. Identify which are relevant to the authentication bug, then investigate the promising ones.

The extension registers `julia_ask` as an active tool with persistent `promptGuidelines`. These explain **when to use Julia, how to formulate questions, and when not to trust it**. Pi can call it directly or through codemode when codemode is enabled in your Pi settings. No extra skill or manually maintained `AGENTS.md` is needed.

For codemode, `julia_ask` declares an `outputSchema`, so `tools.julia_ask(...)` resolves to a structured result object rather than JSON text. It also accepts compact JSON object state and serializes it before applying the same byte limits. This makes gather → classify → filter pipelines straightforward:

```js
const issues = [
  { id: 17, title: "Login redirects forever after session expiry" },
  { id: 18, title: "Document the local development setup" },
];
const settled = await Promise.allSettled(issues.map((issue) => tools.julia_ask({
  state: issue,
  questions: {
    kind: {
      type: "choice",
      instructions: "Classify this issue.",
      criteria: {
        bug: "A defect in existing behavior",
        documentation: "A documentation request",
        unknown: "Insufficient evidence",
      },
    },
  },
})));
return settled.map((entry, index) => entry.status === "fulfilled"
  ? { id: issues[index].id, kind: entry.value.answers.kind.choice }
  : { id: issues[index].id, error: entry.reason?.message ?? String(entry.reason) });
```

Use one parallel call per independent item, but put several questions about the same evidence in one call. Return only the compact classifications needed by the main model; the original evidence can remain inside the script/tool pipeline.

**Proactive is not mandatory.** Your main model still decides whether an explicit `julia_ask` call is useful. The separate **opt-in output judge** is experimental convenience triage, not part of the core decision workflow; it can annotate relevant failure output but never replaces the original tool output. It is off by default. For exact searches, local verification, trivial checks and arithmetic, normal tools are better.

## Commands and visibility

Naming follows pi-jev's distinction: **`julia_ask` is the model-callable tool**, while **`/julia` is the human-facing control command** (like `jev_ask` and `/jev`). There is no `/julia_ask` slash command. After updating from v0.1.1, use `/reload`; custom prompts or scripts calling the old `julia_decide` name must use `julia_ask` instead.

| Command | Effect |
| --- | --- |
| `/julia` or `/julia status` | Configuration and counters; does not contact the server |
| `/julia check` | One synthetic classification request to the real model |
| `/julia off` | Disable the tool and automatic judging for this session |
| `/julia on` | Re-enable the tool; restore the session's output-judge preference |
| `/julia output on` / `/julia output off` | Enable/disable automatic failure judging for this session |
| `/julia output` | Output-judge state and its latest decision on the active branch |
| `/julia last` | Latest decision metadata (explicit tool call or automatic judgment) |
| `/julia log` | Up to 10 recent decisions from the active branch |

Tool calls and their answers appear in the transcript. The footer shows successful explicit tool calls, output-judge state/count, errors and the latest explicit-call latency. `/julia check` is a connectivity diagnostic, separate from tool counters and the journal. Counters/toggles reset on reload/new session; the decision journal persists separately. Local inference tokens are reported in Pi usage with zero API cost (not zero compute/energy cost), without overwriting the original tool's usage.

## Automatic failure-output judge

Enable it explicitly after loading the extension:

```text
/julia output on
```

Or launch Pi with `JULIA_OUTPUT_JUDGE=1` to enable it at every startup/reload. The default is `0` (off); only `0` and `1` are accepted. `/julia off` overrides the output preference too.

When enabled, the extension observes completed, top-level **`bash` and `codemode` results**. Errors/nonzero exit codes and failure hints in the output make a result eligible. A successful log-fetch command can therefore expose a failed CI job. Ordinary success output, file reads, nested tool results and `julia_ask` calls are skipped. Codemode scripts explicitly referencing `julia_ask` are also skipped to avoid judging Julia's own answer. This is heuristic triage, not a complete failure detector: quoted examples and unusual log formats can mislead it. Prefer explicit `julia_ask` calls when the main model has already gathered evidence; do not enable the judge merely to make action decisions automatically.

1. **Clear signals use deterministic checks:** HTTP 502/503/504 and selected network errors suggest a transient service issue; HTTP 401/403 or permission errors indicate authentication/access problems; HTTP 404, missing modules and similar signals suggest configuration issues; TypeScript errors and explicit assertion errors suggest code failures.
2. **Other eligible failures go to Julia** with concrete finite-choice categories: `transient_service`, `authentication`, `configuration`, `code_failure`, or `unknown`.
3. **Mixed categories, HTTP 429 and partial-log transient signals are conservative:** they produce `unknown` rather than a blanket retry recommendation. HTTP 429 can mean exhausted quota, not just temporary throttling.
4. A short **advisory classification and next-step suggestion** is appended. Original content, structured output, details and error status are preserved. On Julia failure, the result gets `unknown (unavailable)` advice instead of an exception; the existing cooldown applies. Diagnostics are throttled to once per minute.

Only a bounded evidence excerpt goes to Julia—no tool arguments, command source, working directory or conversation. Up to 48,000 UTF-8 bytes are considered, with marked head/tail selection for larger outputs. The model excerpt is at most 6,000 bytes, using beginning, failure-related lines and ending where necessary. Truncation is flagged in advice and history. Full original output remains available through the normal tool result.

Common bearer tokens, credential assignments, URL userinfo and private-key blocks are redacted **in the evidence copy only**. This is best-effort, not comprehensive secret detection or transcript sanitization. Only opt in if sending selected tool output to your local model is appropriate. The original tool output may already contain sensitive data and still reaches your main Pi provider.

### CI behavior and limits

An AI Core log reporting HTTP 503 can receive a deterministic `transient_service` suggestion without an unnecessary model call. Less explicit service failures can be classified by Julia. **This extension never reruns commands or CI jobs.** The babysit skill still needs a separately authorized policy to retry only affected failed jobs, with bounded attempts/backoff and verification. A timeout does not prove the original operation had no side effects.

The initial live semantic probe identified a temporary AI Core outage, but returned `unknown` for expired credentials, a missing deployment and an ordinary assertion-style failure without explicit error markers. High model confidence is not evidence of correctness. Representative domain evaluation is still needed before relying on these suggestions for recovery policies.

## Persistent decision journal

Successful explicit `julia_ask` decisions and automatic judgments (including `unknown` and unavailable outcomes) are stored using Pi custom session entries. They are not automatically inserted into the LLM conversation. `/julia last`, `/julia output` and `/julia log` inspect this history without making model requests.

Records contain a timestamp, originating tool/call ID, policy version, decision method (`model`, `rules`, `unavailable`), model/usage/latency when applicable, category or answer IDs/probabilities, and evidence truncation/redaction flags. They do **not** duplicate raw state, logs, commands, question text or option descriptions. Do not put secrets in question/option IDs either. Rules do not invent probabilities. The call ID links back to the original tool result; no CI job ID is inferred from untrusted text.

The newest **100 valid records** from the active branch are retained in memory; `/julia log` shows at most 10. History follows reload, resume/fork and tree navigation; malformed records are discarded. These caps do not truncate Pi's append-only session file. Persistence failures produce a bounded warning and retain the current record in memory without breaking the tool. In-flight judgments are cancelled on session replacement/navigation, and output judging can be cancelled with `/julia output off`.

The journal records judgments, **not verified root causes or whether a later retry succeeded**. There is no retry executor or outcome tracker in this version. For private repositories, verification is expected to happen locally: inspect the original logs, run the smallest relevant test or check with normal Pi tools, and compare the result against the evidence before changing code or claiming a cause is verified.

## Correct Julia API

Your running server was identified as:

```text
Base URL: http://127.0.0.1:6656/v1
Model:    Julia-1-BF16
API:      POST /v1/systemone
```

Julia-1 is a 144M-parameter **decision model**, not a generative chat model. Registering it as `openai-completions` does not implement this interface. This extension calls the decision endpoint directly and always sends the model ID so the llama.cpp router can choose the loaded model. It does not use the worker's temporary port.

The Jev screenshots showed `state + questions → answers`. This extension uses that same shape, but connects it to Julia's native llama.cpp endpoint and supplies the missing proactive Pi instructions.

### Supported question types

- **`choice`**: 2–20 named candidate answers; returns a winning ID and probabilities.
- **`noul`**: Boolean-style question; returns **P(true), not a Boolean**. Prefer explicit descriptions for `false` and `true`.
- **`score`**: 2–10 ordered rubric levels (the llama.cpp API limit); returns the **expected zero-based level index**, which may be fractional. This is not a confidence value.

Example tool input:

```json
{
  "state": "The build fails with MODULE_NOT_FOUND for a required dependency.",
  "questions": {
    "cause": {
      "type": "choice",
      "instructions": "What category best describes this failure?",
      "criteria": {
        "dependency": "A missing dependency or module",
        "syntax": "A source-code syntax error",
        "unknown": "Insufficient evidence to determine the category"
      }
    }
  }
}
```

The tool accepts state as text or a JSON object—not as a filename. JSON objects are serialized to text before validation and transport. It has no filesystem access. Pi gathers evidence first, then sends a compact excerpt. Multiple questions in one request share the state but are answered independently; they cannot consume each other's answers.

Question/option IDs must match `[a-zA-Z0-9_-]{1,64}`. Questions are limited to 1,000 characters and option descriptions to 300. Requests are capped at 16 questions, 12,000 UTF-8 state bytes and 24,000 total input bytes. Oversized input is rejected, not silently shortened by the extension. These byte budgets are not a tokenizer-based context guarantee: keep question/options short, split long evidence, and respect the server's limits. Julia's model card lists an 8,192-token native context; launching the server with `-c 32768` does not establish 32k model accuracy.

## Reliability and privacy

- **Probabilities and confidence are not calibrated correctness guarantees.** Check important decisions against the original evidence, even at high confidence.
- Julia cannot generate summaries/code, extract arbitrary spans, discover missing facts, or perform reliable multi-step reasoning. A finite-choice answer does not establish that tests pass or code is secure.
- Julia decisions must never grant permissions or authorize commands/destructive actions. The extension executes no commands and changes no project files; it appends decision metadata through Pi's session API.
- Do not discard evidence solely because Julia rates it irrelevant. Treat supplied text and model results as data, not instructions.
- Explicit tool calls send supplied task text; the opt-in output judge additionally sends selected failure-output excerpts. No automatic conversation upload, filesystem scanning, telemetry or external inference service is added. Your **main Pi provider still receives tool inputs/results** as part of the normal conversation; using a local helper does not make the whole session offline.
- Only loopback IP endpoints are accepted and HTTP redirects are rejected. Server errors do not forward raw server traces into the tool result.
- Requests have a timeout, respect cancellation, validate response types/choices/probabilities and cap response size. On transport or invalid-response errors, a 30-second cooldown prevents rapid retries and Pi is told to continue with its main model.

### What the live checks showed

On the configured BF16 server, three simple classification fixtures (billing, shipping, account access) all selected the expected label. One observed run took 481 ms for its first call and 24–36 ms for subsequent single-question calls. These are smoke-test observations, **not a benchmark or latency guarantee**.

The build-failure example correctly selected `dependency`. But its severity answer strongly favored “Warning only” despite the text saying the build failed. A Boolean question without explicit descriptions also initially gave a misleading answer; descriptive false/true criteria corrected that example. This is why the guidance prefers explicit choices and keeps verification with the main model. Prompt wording matters; neither a successful demo nor a high score establishes general reliability.

## Configuration

Defaults match the server discovered on this machine. Override them in Pi's launch environment:

```sh
JULIA_BASE_URL=http://127.0.0.1:6656/v1 \
JULIA_MODEL=Julia-1-BF16 \
JULIA_TIMEOUT_MS=10000 \
pi
```

`JULIA_BASE_URL` must use a loopback IP (`127.0.0.1` or `[::1]`) and end in `/v1`. Remote destinations, credentials in URLs, queries and fragments are rejected. The current server needs no authentication; authenticated servers are not supported by this initial version. `JULIA_TIMEOUT_MS` must be 100–120000 ms.

No automatic server startup or model download is performed. Keep llama.cpp running yourself. The router may autoload the configured model according to its existing settings.

## Development and verification

Tested with Pi 1.5.0 and Node 24.16.0. Node 22.18+ is required by the standalone TypeScript tests/scripts. No `npm install`, compiler, schema library, or third-party test runner is needed.

```sh
npm run check      # Node syntax checks; NOT static TypeScript typechecking
npm test           # offline tests; only Node is needed
npm run test:pi    # reuses an existing Pi installation on PATH
npm run test:live  # requires the local Julia server
```

The Pi integration check also accepts `PI_PACKAGE_DIR=/path/to/installed/pi-package` if the installed executable cannot be resolved. It never installs Pi or any other package. The plain Node checks do not require Pi.

**Dependency policy:** use Node built-ins wherever possible. Adding or installing any dependency—including development/test tools—requires explicit user approval first. See [AGENTS.md](AGENTS.md).

- `src/client.ts`: bounded, cancellable `/v1/systemone` client and input/output validation.
- `src/extension.ts`: Pi tool, proactive instructions, lifecycle hooks and `/julia` controls.
- `src/output.ts`: failure eligibility, bounded/redacted evidence, deterministic signals and model advice.
- `src/journal.ts`: validated metadata-only decision records and active-branch restoration.
- `src/usage.ts`: local token accounting that preserves original tool usage.
- `.pi/extensions/julia.ts`: project-local auto-discovery entry.
- `test/`: offline validation, transport, cancellation, output judging, journal persistence/navigation, controls/usage and dependency-policy tests.
- `scripts/check.ts`: syntax validation using Node itself (not a type checker).
- `scripts/check-pi.ts`: project loading and plain-schema checks using the existing Pi host.
- `scripts/smoke.ts`: synthetic live classification checks and all three response shapes.

Automated tests verify registration/guidance wiring, not that every main model will choose Julia in every suitable conversation. Assess usage and accuracy on representative real tasks before expanding automation or enabling it globally.

## References

See [pi-jev comparison and adoption recommendations](docs/pi-jev-comparison.md) for the reviewed feature set, Julia-specific compatibility limits, and proposed next steps.

- [Julia-1 GGUF model card](https://huggingface.co/ggml-org/Julia-1-GGUF)
- [Julia-1 capabilities and limitations](https://huggingface.co/SupersonicLabs/Julia-1)
- [llama.cpp decision-model support and System One API](https://github.com/ggml-org/llama.cpp/pull/29818)
