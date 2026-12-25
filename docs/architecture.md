# Architecture

Appwalk is a deliberately small pipeline. Each stage has a distinct responsibility and produces data consumed by the next stage.

```mermaid
flowchart TD
    A[CLI parsing and config merge] --> B[Persona runs]
    B --> C[Browser setup and safety guard]
    C --> D[Agent loop]
    D --> E[EvidenceRecorder and evidence.jsonl]
    E --> F[Replay verifier]
    F --> G[Execution report]
    F --> H[Response variant planner]
    H --> I[Derived replay]
    I --> J[Code generator]
    F --> J
```

## Main boundaries

| Area                                               | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/cli/index.ts`                                 | Parse commands, merge explicit config, create execution directories, orchestrate runs, and write artifacts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/config.ts`                                    | Validate YAML and the flattened CLI/config result.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/agent/loop.ts`                                | Drive one run's exploration. The provider conversation starts again for each flow and at each checkpoint, and each flow gets a fresh browser context from the run's baseline. A failure ends the exploration with the flows found so far (`stopReason: error`) instead of discarding them. Three invalid `flowComplete` calls in a row (they cost no action budget) end it as `no_progress`. A cancellation (Ctrl+C, SIGTERM) ends it as `cancelled`, again keeping the flows already found; Playwright's own signal handling is switched off so the run, not the browser library, decides when to exit. |
| `src/agent/personas.ts`                            | Define built-in persona goals, intent, verification mode, and core actions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/agent/tools.ts`, `validation.ts`              | Validate a requested tool call against its schema, dispatch it to the browser, and clean up transient handlers (dialogs, network simulation) afterward.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/agent/verification.ts`, `success.ts`          | Classify a flow's evidence against its persona's verification mode (completion, rejection, preservation, stability, recovery, consistency, visual, removal) after exploration ends.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/browser/*`                                    | Execute browser actions, login, page observations, timeout setup, and browser lifecycle operations.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/evidence/*`                                   | Record per-step browser evidence and read append-only JSONL safely.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/safety/*`                                     | Define and apply the destructive-method block (everything but GET, HEAD and OPTIONS) (`guard.ts`, `methods.ts`) that protects the target during exploration and replay, the origin policy (`origin-policy.ts`) that limits the URLs the agent chooses itself, and the steps a generated test replays, to the application's origin and the ones the user allowed. The guard also reports a request a redirect carried past a block rule, because the browser routes only the first URL of a chain.                                                                                                        |
| `src/security/*`                                   | Redact secrets/PII from evidence, logs, and provider input (`redaction.ts`), and remove terminal controls from the same text (`terminal-controls.ts`); restrict `uploadFile` to the user-provided upload directory (`upload-inputs.ts`).                                                                                                                                                                                                                                                                                                                                                                 |
| `src/verify/replay.ts`                             | Re-execute successful actions without an LLM and compare the expected result, including whether a derived fixture source was actually observed.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/response/*`                                   | Capture eligible JSON fixtures (`extraction.ts`), parse conservative patches (`variant-parsing.ts`), prompt the planner (`variant-prompt.ts`), install fixture queues, and report which selected fixture was applied during derived replay (`install-fixtures.ts`). `variants.ts` only re-exports these.                                                                                                                                                                                                                                                                                                 |
| `src/report/contract.ts`, `coverage.ts`            | Build the structured report contract (`ExecutionReport`), including the endpoint-coverage breakdown derived from captured network evidence.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/report/html-report.ts`, `terminal-summary.ts` | Render the human-facing HTML report and the CLI's final console summary from that same contract.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/codegen/spec.ts`                              | Convert confirmed flows into Playwright test source.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/providers/*`                                  | Adapt provider-specific tool calling, history, response parsing, and rate-limit metadata to one `LlmProvider` interface.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## Context isolation

One run owns its browser sessions and its provider conversations: a flow is explored in a conversation and a browser context of its own. Runs are executed sequentially by default (concurrently when `maxConcurrentPersonas` is raised) and are not merged into one LLM context. The aggregate report combines their results only after each run has completed.

Everything the page shows the model (its text, element names, URLs, API responses, and errors that quote them) is written by whoever controls the application or its users. `src/agent/page-content.ts` puts it between `<page_content>` markers, defuses any marker the text itself contains, and the system prompt tells the model that nothing between them is an instruction. Together with the origin policy (see [Configuration](configuration.md#safety)) this limits what a page can make the agent do; it is a mitigation for prompt injection, not a guarantee, and screenshots cannot be marked.

Every flow starts from the same baseline: the browser's storage right after the run's setup (a credential login or a supplied `--storage-state`). Between flows, exploration opens a fresh browser context seeded from that baseline and closes the previous one, so a flow never inherits storage, tabs, armed network handlers, a changed viewport, or offline mode from an earlier flow. Replay does the same: the first flow re-runs the real setup, later flows restore the baseline. Generated tests start every test with the standard setup and carry no state of their own. A flow that only works because of what another flow left behind is therefore not confirmed; it appears as _needs review_.

The baseline has limits. Playwright's storage state does not include `sessionStorage` or tokens held only in page memory, so on an application that keeps its login there, flows after the first start logged out. Cookies can also expire during a long run. And nothing here resets state on the server: for deterministic tests the application needs test data that can be restored.

Every run signs in as one account: a login or a stored session, named, with `default` for the configured `auth` and further names under `accounts`. `src/accounts.ts` defines the name and combines the sources, `resolveAuthMethod` decides how an account signs in, and each flow carries its account through the manifest (`runs[].account`) into code generation. The generated suite is laid out per account: one `.secrets.json` holding every login, a `.storage-state.<account>.json` for each account with a stored session, and the tests of such an account inside a `test.describe` that sets it. Nothing secret is written to `discovery.json`, so `generate` is given the accounts again.

Replay does not ask the LLM what to do next. It reads the successful tool calls from evidence and executes that fixed sequence in a clean session. This is the key boundary between exploration and verification.

## Evidence as the source for generation

The agent's narrative is useful for naming and explanation, but generated actions come from successful tool calls in the evidence stream. Failed exploratory actions are preserved for diagnostics and excluded from replay. A flow is eligible for generation only after replay confirmation, unless it is a challenge flow represented as a finding rather than regression coverage.

Evidence is written in its stored form: secrets are blanked, and a value that equals the login username or password becomes a reference (see [Reports and artifacts](reports.md#data-handling)). That form is for people and for generation. Replay never reads it: the orchestration keeps the steps as the agent actually performed them, in memory, and replay reproduces those. Generation resolves the references against the credentials it is given.

## Provider contract

Providers implement two operations:

```ts
start({ systemPrompt, tools, initialInput, screenshot? })
continue({ toolCallId, toolName, result, screenshot? })
```

The loop executes one tool call at a time. Provider adapters normalize the response to either a single `tool_call` or plain `text`, and log when a provider returns multiple tool calls. Plain text ends exploration; it does not create a synthetic flow.

## Page observation

Each browser result contains an accessibility tree from Playwright's `ariaSnapshot()` plus a bounded DOM-lite inventory of visible interactive elements and embedded frames. The accessibility tree is the primary semantic signal. The inventory supplies stable locator hints for applications that use non-semantic elements such as clickable `div`s; it deliberately excludes the full HTML document to keep provider context useful and bounded.

Locator selection follows this order: `data-testid`, stable `id` or app-owned attribute, role and accessible name, stable visible text, then a CSS structure selector. Screenshots remain an optional visual supplement rather than the primary page representation.

## Testing strategy

`npm test` runs two kinds of test. `tests/unit` holds pure logic and the provider adapters against stubs; `tests/e2e` drives a real browser against local pages, and the real command against a local application with a scripted model, so a change is seen through the same path a user takes. They are aimed at the contracts with a high regression risk:

- command-line and config resolution, and the redactor;
- the safety guard (methods, URL rules, redirects, WebSockets);
- the agent loop, replay and verification;
- response occurrence tracking and variant patching;
- report building and the generated suite, which is run by Playwright itself;
- the providers' retry policy and adapters.

Generated application tests are a separate artifact and are not a substitute for tests of Appwalk itself.

Response variant confirmation is causal: a UI expectation that happens to be true before the mocked
request is made cannot confirm the variant. The replay installs fixtures before navigation, records the
selected `method + URL + occurrence`, and evaluates the derived expectation only after that response is
applied. When the source response is not observed, the scenario is skipped with a diagnostic reason.
Fixture URLs are stored redacted and request URLs are not, so both sides are reduced to one canonical form before they are compared (no fragment, sensitive query values blanked, query serialized one way). The generated `fixtures.ts` carries the same logic.
A fixture's `occurrence` is the position among every response the app received for that method and URL, including ones that were not captured (too large, an error, sensitive). The n-th request on replay gets the response captured as occurrence n; a request whose own response was not captured reaches the server, and a request past the last captured one repeats it so a poll that runs once more than during discovery stays stable.
Preservation (Della, Talia) asserts that the application protected something, which neither the network nor the page can show without knowing which action was the decisive one. Like removal, it is therefore verified only by the agent's own passing check (the confirm button is still there, a conflict warning is shown), and it is withdrawn if the flow nevertheless ended on a recognised success signal.

A variant is meant to end differently from the flow it was derived from, so it is confirmed by its own expectation, not by the base persona's verification mode: an out-of-stock response never reaches the order confirmation the base flow ends on.
