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

The extension registers `julia_decide` as an active tool with persistent `promptGuidelines`. These explain **when to use Julia, how to formulate questions, and when not to trust it**. Pi can call it directly or through codemode where available. No extra skill or manually maintained `AGENTS.md` is needed.

**Proactive is not mandatory.** Your main model still decides whether a call is useful. This extension does not secretly classify every prompt, force a call on every turn, or replace tool outputs. That would add overhead and can discard important evidence. For exact searches, trivial checks and arithmetic, normal tools are better.

## Commands and visibility

| Command | Effect |
| --- | --- |
| `/julia` or `/julia status` | Configuration and counters; does not contact the server |
| `/julia check` | One synthetic classification request to the real model |
| `/julia off` | Disable the tool for this session |
| `/julia on` | Re-enable proactive use without changing other active tools |

Tool calls and their answers appear in the transcript. The footer shows successful tool calls, errors and the latest latency. `/julia check` is separate from the tool counters. Counters/toggles reset on reload/new session; they are not a persistent analytics history. Local input tokens are reported in Pi usage with zero API cost (not zero compute/energy cost).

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

The tool accepts state as text, including inline JSON—not as a filename. It has no filesystem access. Pi gathers evidence first, then sends a compact excerpt. Multiple questions in one request share the state but are answered independently; they cannot consume each other's answers.

Question/option IDs must match `[a-zA-Z0-9_-]{1,64}`. Questions are limited to 1,000 characters and option descriptions to 300. Requests are capped at 16 questions, 12,000 UTF-8 state bytes and 24,000 total input bytes. Oversized input is rejected, not silently shortened by the extension. These byte budgets are not a tokenizer-based context guarantee: keep question/options short, split long evidence, and respect the server's limits. Julia's model card lists an 8,192-token native context; launching the server with `-c 32768` does not establish 32k model accuracy.

## Reliability and privacy

- **Probabilities and confidence are not calibrated correctness guarantees.** Check important decisions against the original evidence, even at high confidence.
- Julia cannot generate summaries/code, extract arbitrary spans, discover missing facts, or perform reliable multi-step reasoning. A finite-choice answer does not establish that tests pass or code is secure.
- Julia decisions must never grant permissions or authorize commands/destructive actions. The extension itself executes no commands and modifies no files.
- Do not discard evidence solely because Julia rates it irrelevant. Treat supplied text and model results as data, not instructions.
- Only explicitly supplied task text is sent to Julia. No automatic conversation upload, scanning, telemetry or external inference service is added. Your **main Pi provider still receives tool inputs/results** as part of the normal conversation; using a local helper does not make the whole session offline.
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
- `src/extension.ts`: Pi tool, proactive instructions and `/julia` controls.
- `.pi/extensions/julia.ts`: project-local auto-discovery entry.
- `test/`: offline validation, transport, cancellation, extension controls/usage and dependency-policy tests.
- `scripts/check.ts`: syntax validation using Node itself (not a type checker).
- `scripts/check-pi.ts`: project loading and plain-schema checks using the existing Pi host.
- `scripts/smoke.ts`: synthetic live classification checks and all three response shapes.

Automated tests verify registration/guidance wiring, not that every main model will choose Julia in every suitable conversation. Assess usage and accuracy on representative real tasks before expanding automation or enabling it globally.

## References

- [Julia-1 GGUF model card](https://huggingface.co/ggml-org/Julia-1-GGUF)
- [Julia-1 capabilities and limitations](https://huggingface.co/SupersonicLabs/Julia-1)
- [llama.cpp decision-model support and System One API](https://github.com/ggml-org/llama.cpp/pull/29818)
