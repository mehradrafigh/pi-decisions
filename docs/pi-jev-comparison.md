# pi-jev comparison and adoption recommendations

Reviewed upstream [`cae0d673`](https://github.com/y0usaf/pi-jev/tree/cae0d673ee9f7af70c1f7e43710ac0041910eec6) (package version 0.3.0), including its README and all six source modules. Upstream code was inspected, not installed or executed. Julia capabilities were cross-checked against the [Julia-1 model card](https://huggingface.co/SupersonicLabs/Julia-1) and the running local `Julia-1-BF16` server.

## Naming: changed locally

Upstream registers `jev_ask` as the **model-callable tool** and `jev` as the **slash command**. See [`src/index.ts`](https://github.com/y0usaf/pi-jev/blob/cae0d673ee9f7af70c1f7e43710ac0041910eec6/src/index.ts#L405-L535).

The equivalent here is now:

- `decide`: model-callable tool, renamed from `julia_decide`.
- `/decisions`: unchanged status/check/on/off command.

There is no `/jev_ask` command upstream, so no `/decide` command was added. Request shapes and Julia semantics are unchanged.

**Implementation update:** the initial opt-in failure-output judge and metadata-only, branch-aware journal are now implemented; see [README.md](../README.md#automatic-failure-output-judge). They do not rerun CI jobs or track recovery outcomes. The comparison below records the original recommendations; caching, layered configuration, enforcement and a representative held-out Julia evaluation set remain future work.

## What to adopt, in order

### 1. A representative Julia evaluation set

Borrow upstream's practice of checking the actual question wording against labeled examples, not its threshold values or claims of calibration. This should precede automated output advice.

Include AI Core 503/timeouts, invalid credentials, permissions, missing deployment/resource configuration, exhausted quotas versus temporary throttling, missing dependencies, type errors, assertion failures, successful jobs, incomplete logs, mixed failures, and adversarial text inside logs. Measure false retry recommendations, abstentions, and changes caused by wording. Use a held-out set; do not tune and report accuracy on the same fixtures.

This needs only Node's test runner and our existing client. Keep local-model evaluations separate from deterministic offline unit tests.

### 2. An automatic, advisory output judge

This is the most relevant upstream feature for the requested CI behavior. Upstream uses `tool_result` to classify output and append a fixed advice sentence. See [`src/output.ts`](https://github.com/y0usaf/pi-jev/blob/cae0d673ee9f7af70c1f7e43710ac0041910eec6/src/output.ts) and its [hook wiring](https://github.com/y0usaf/pi-jev/blob/cae0d673ee9f7af70c1f7e43710ac0041910eec6/src/index.ts#L237-L275).

A Julia adaptation should:

- Start opt-in and narrowly scoped to useful failure/log-triage events, not every read or successful command.
- Consider CI status inside fetched logs: a successful `gh` command can retrieve a failed job's output. Conversely, a single command can report several independent failures.
- Include the relevant service, failed job/step, command and evidence excerpt. For long logs use deliberate bounded selection with truncation markers, not merely the first 2,000 characters. Preserve access to the original evidence.
- Use concrete finite-choice labels with an insufficient-evidence option; independently validate that the wording actually works with Julia.
- Return advisory failure categories, not authorization to rerun a command.
- Preserve `structuredContent`, error status and the original tool contract. Respect `parentToolCallId` to avoid redundant judgments and changing results consumed internally by codemode scripts. Exclude `decide` itself to avoid feedback loops.
- If unavailable, leave the original tool result intact and report diagnostics without repeatedly interrupting the user.

**CI execution remains a separate policy.** For an evidenced temporary AI Core outage, the babysit skill can be authorized to retry only failed jobs with bounded attempts/backoff and check the new run. Authentication/configuration/code failures need investigation instead. A transient failure does not make an arbitrary command idempotent: payment calls, publishing and destructive operations can have taken effect before a timeout. Do not copy upstream's generic “retry unchanged” sentence as an execution rule.

### 3. A small persistent decision journal

Borrow `/jev last`, `/jev output`, `/jev log` and metadata-only session entries. See [`src/journal.ts`](https://github.com/y0usaf/pi-jev/blob/cae0d673ee9f7af70c1f7e43710ac0041910eec6/src/journal.ts).

Suggested Julia commands: `/decisions last` and `/decisions log`, later `/decisions output` if an output judge exists. Store category, probabilities, duration, model, question-policy version and associated call/job ID. Avoid copying raw logs, credentials or full state into a second persistent record. Rehydrate from the active session branch and refresh on navigation; do not blindly adopt upstream's all-entry restoration. A record is an earlier model judgment, not a verified fact.

This would make it possible to see why a retry was recommended and whether advice was correct, without another inference request.

### 4. Bounded caching and duplicate-request sharing

Use a TTL/size-limited `Map` and in-flight promises for identical decisions. Especially useful if hooks repeatedly observe the same error. Cache only successful validated answers, and expose cache hits separately from actual inference calls/token usage.

Do not copy upstream cache keys literally: its gate key contains tool and arguments but omits the current user request, while its output key hashes text and tool but omits other state. Hash the complete effective request, model/endpoint and policy version with Node's `crypto`; preserve question/option ordering and cancellation semantics. Invalidate on relevant changes. A duplicate decision result must not imply a duplicate CI rerun.

### 5. Configuration and better result display

Borrow layered configuration and helpful diagnostics, using Node file/JSON APIs. Useful settings include enabled judges, eligible tools, timeout, cache limits and output budgets. Honor project trust before accepting project-local settings; retain our loopback-only endpoint restriction. Do not introduce arbitrary cloud endpoints or install schema libraries.

Borrow concise ranked-choice displays and rubric labels while preserving exact probabilities for programmatic use. Label scores accurately rather than calling them calibrated certainty. Upstream's array-of-questions tool interface is optional ergonomics, not a model capability; our existing named-question interface already supports batching and descriptive Boolean criteria.

## Features not to copy as-is

| Upstream feature/assumption | Julia assessment |
| --- | --- |
| `noul`, `choice`, `score` | All are supported through our llama.cpp endpoint. No new model capability is required for the basic judges. |
| Destructive/exfiltration/scope gate | Technically expressible, but accuracy is unestablished for Julia. At most evaluate an opt-in shadow warning first; do not use it as a permission/security boundary. |
| Jev confidence thresholds (e.g. 0.60 class, 0.90 leak) | Not transferable. Same field names do not mean equally calibrated scores. Upstream itself describes its gate calibration as small smoke measurements. |
| Secret-leak judge | Its hook adds a warning; it does not remove the original secret. It cannot be presented as preventing disclosure. Prefer deterministic known-secret redaction and established protections, with an optional model warning only as an extra signal. |
| Cloud API key management / `jev-latest` | Not needed for our current local server. Retain Julia's model ID and local `/v1/systemone` endpoint. |
| Broad option lists / omitted option descriptions | Retain Julia's 2–20 choice limit and descriptive options. Our llama.cpp score contract is 2–10 levels; Julia's Python runtime advertises up to 20, which is not permission to change the HTTP client's limit. |
| Large contexts or cheap unlimited batching | Julia's model card specifies 8,192 combined tokens; 32k server launch settings are not evidence of 32k model accuracy. Batching works, but Julia latency/capacity must be measured, not inferred from Jev's service. |
| Fail-open security gate | Continuing ordinary work when an advisory classifier is down is sensible. It does not justify bypassing an independent permission check, or marking an errored explicit tool call as successful. Retain our explicit error results. |
| Runtime imports/dependency setup | Keep our plain JSON Schema and native Node APIs. No new dependencies are needed for the recommended features. |

## Local wording probes

These are synthetic examples, not a production benchmark or evidence that reruns are safe.

First question: **“What caused the CI job failure according to this log?”** Options were broad descriptions for temporary service failure, authentication, configuration, code failure, success and insufficient evidence. On eight explicit examples, **2/8 matched**. Julia repeatedly chose insufficient evidence at very high confidence, including for an explicit AI Core 503 and a successful job.

Second question: **“Which condition does this log report?”** Options were concrete descriptions:

- Service temporarily unavailable (HTTP 503)
- Invalid credentials (HTTP 401)
- Missing permission (HTTP 403)
- Deployment not found (HTTP 404)
- No cause is reported

The four corresponding AI Core examples plus a log with no cause produced **5/5 matches**. The explicit 401 example had only about 0.68 reported confidence, whereas some wrong answers in the first probe were above 0.99.

The second probe changed both question wording and options and used a smaller task; it does not isolate the cause of improvement. Many of these HTTP-code cases should be handled deterministically anyway. The important result is that request compatibility and high confidence do not establish Julia's reliability on an operational policy.

## Already covered here

We already have proactive tool guidelines, named-question batching, local HTTP transport, timeouts/cancellation, explicit error fallback, bounded requests/responses, strict answer validation and zero-dependency tests. Retain these rather than replacing the client wholesale with upstream's more permissive response checks.

**Suggested next implementation:** establish the Julia evaluation fixtures, then add an opt-in failure-output judge plus a small decision journal. Connect that to a separately authorized, bounded CI recovery policy in the babysit skill. Defer enforcement and model-based secret detection until independently justified.
