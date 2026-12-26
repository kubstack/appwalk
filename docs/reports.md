# Reports and artifacts

Every `run` and `explore` execution receives its own directory below the configured output root:

```text
appwalk-output/
  2026-08-27T09-42-18-291Z-8e2c4d91/
    report.html
    report.json
    discovery.json
    evidence.jsonl
    trace-exploration-run-1.zip  # only with --trace; one or more segments if the browser is reopened
    traces/                       # replay traces, named per run and flow
    discovered.spec.ts       # only when run generated confirmed flows
    consent.ts                # shared helper that dismisses a known consent banner; always generated with the spec
    auth.ts                   # shared credential login helper, when credentials are used
    .secrets.json             # local credentials sidecar for every account, when credential login is used
    .storage-state.<account>.json  # copied pre-authenticated browser state of an account that uses --storage-state
    fixtures.ts               # shared response fixture loader, when response mocking is used
    fixtures/                 # baseline JSON and compact variant patch descriptors
    uploads/                  # copies of the files the generated tests upload, when a flow uses uploadFile
```

The execution ID combines an ISO timestamp and a short random suffix. This keeps consecutive executions separate and makes a report easy to associate with the console output.

## Which file to open

| File                            | Audience                      | Purpose                                                                                                                                                                                         |
| ------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `report.html`                   | Tester, developer, reviewer   | Human-facing execution result: a **Coverage** view of endpoints actually touched, and a **Personas** view with flows, replay state, findings, response scenarios, warnings, and recorded steps. |
| `report.json`                   | CI, dashboards, integrations  | Stable structured execution contract with summary (including a `needsReview` count), runs, flow results, findings, a `coverage` breakdown, and artifact paths.                                  |
| `discovery.json`                | `generate`, tooling           | Manifest of discovered flows, run metadata, replay state, and response fixtures. It does not contain captured auth state.                                                                       |
| `evidence.jsonl`                | Debugging and forensic review | Append-only per-step browser evidence, tool calls, results, network entries, console entries, and errors.                                                                                       |
| `discovered.spec.ts`            | Playwright users              | Generated tests for confirmed base and derived flows.                                                                                                                                           |
| `auth.ts`                       | Playwright users              | Shared credential login helper used by generated tests when email/password login is configured.                                                                                                 |
| `.storage-state.<account>.json` | Local generated suite         | Copy of the pre-authenticated state of an account that signs in with a stored session; sensitive; add it to your `.gitignore` and never commit it.                                              |
| `.secrets.json`                 | Local generated suite         | `{ "accounts": { "<account>": { "username": …, "password": … } } }`, read by `auth.ts`; add it to your `.gitignore` and never commit it.                                                        |
| `fixtures.ts` and `fixtures/`   | Playwright users              | Shared response replay helper, captured baseline JSON, and response-variant patch descriptors.                                                                                                  |

## Data handling

Textual evidence, reports, discovery metadata, browser snapshots, console/runtime messages, response
bodies, WebSocket payloads, and provider inputs pass through one redaction policy. Configured login
credentials and provider keys are replaced wherever they appear; sensitive object fields and URL
parameters are redacted as well.

A configured secret is also replaced in its URL-encoded, form-encoded and JSON-escaped forms. The secrets of the
session a run starts with (of a supplied storage state or of a login) are replaced too, from the moment the browser
has that session: every cookie value, and what localStorage and IndexedDB keep under a name that marks a secret
(`token`, `auth`, `session`, `secret` and the like, at any depth of a stored object). The rest of that storage, such
as the signed-in user's name or a cart, is the application's data and stays readable; a JSON Web Token is replaced
wherever it appears, whatever it is stored under; a value that changes during the run, such as a
refreshed token, is not known to the redactor. Session values shorter than 8 characters, and any secret shorter
than 3, are not replaced, because they would damage ordinary text. URL parameters named `code`, `sig`,
`signature`, `key`, `auth`, `jwt`, `otp` or `sid` are redacted, as are names that contain `token`, `secret`,
`password`, `session` and the like.

Only text that is a single URL is parsed as one; ordinary text, even when it starts with `/` or `?`, is kept as written, with only its secrets and any URLs inside it redacted. A `key=value` secret ends at a comma, a space, `}` or `&`.

Text from a page or a model never reaches the terminal, the evidence or the report with its terminal controls: escape sequences (colors, cursor moves, a write to the clipboard, a new window title) and control characters such as backspace and carriage return are removed. Line breaks and tabs stay.

A page decides how much it writes to its console, throws as an error or sends over a WebSocket, so Appwalk keeps at most 20,000 characters of each message, page error or frame, with the real length noted where it was cut. The text is redacted first and cut after, so a secret on the cut is never kept in part. Redaction itself takes time proportional to the length of the text.

Two things in a flow's recorded steps get special care, because a replay or a generated test has to be
able to reproduce them:

- **The login account.** When the agent types the login username or password into a field, or checks
  for it (for example `Signed in as <username>`), the evidence stores a reference, `{{credential:username}}`
  or `{{credential:password}}`, not the value and not a blank. The generated suite resolves the reference
  when it runs, for the account the flow signed in as, from the same local `.secrets.json` its login uses (or
  `APPWALK_<ACCOUNT>_USERNAME` and `APPWALK_<ACCOUNT>_PASSWORD`, for CI: `APPWALK_DEFAULT_USERNAME` for the default
  account). Generating from stored evidence therefore needs that account's credentials.
- **What actually ran.** Replay is given the steps exactly as the agent performed them. They are held in
  memory for the length of the run and never written to disk. Stored evidence has had secrets taken out of
  it, so it describes a step without being able to reproduce it.

A value that is redacted for any other reason, for example text typed into a field that looks like a
password, can be neither stored nor referenced. A flow that uses one is still replay-verified and still
generated, as `test.fixme` with a note: it stays in the suite, skipped, and the CLI names it. Replace each
`[REDACTED]` in that test (written `%5BREDACTED%5D` inside an address) with the real value and change `test.fixme` to `test`.

Screenshots are sent to a provider only when `--screenshots` is enabled, and form controls are masked
in those screenshots. A Playwright trace is a diagnostic artifact and can contain page content,
network data, and source metadata; treat `--trace` output as sensitive and protect or delete it
according to the environment's retention policy.

## Exit codes

| Exit code | Meaning                                                                                                                                                                                             |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`       | Confirmed flow coverage exists without findings or incomplete evidence.                                                                                                                             |
| `1`       | At least one flow contains a confirmed potential bug.                                                                                                                                               |
| `2`       | An execution-level error prevented the run from completing, including invalid CLI/configuration or provider setup. A report may not exist when the failure happens before execution initialization. |
| `3`       | Coverage or evidence is incomplete, or no confirmed regression flow survived.                                                                                                                       |
| `130`     | The execution was cancelled with Ctrl+C (SIGINT). A partial report was written.                                                                                                                     |
| `143`     | The execution was cancelled with SIGTERM. A partial report was written.                                                                                                                             |

A cancelled execution stops promptly: exploration, replay and response-scenario planning all end, the browsers are closed, and `report.json` and `report.html` are written with `summary.cancelled: true` and `stopReason: cancelled` on the runs that were cut short (`report.html` and the terminal summary say "cancelled"). What was already completed is reported; no tests are generated, because a flow that was not replay-verified cannot become one. A second signal quits at once, without a report. The `cancelled` value was added to `stopReason` and to `summary` without a schema version change, so a consumer that checks `stopReason` against a fixed list must accept it.

The stamp at the top of `report.html` and the last line of the terminal summary are worded from the exit code, issues included, so they never say more than the process does; the issues themselves are listed in the report. For exit code `3` they name the causes that apply: inconclusive findings, nothing replay-confirmed, and what left coverage incomplete (an action budget that ran out, requests blocked by the safety policy, runtime errors).

Exit code is a process/CI signal only. The report does not assign a status to the execution or to a persona. Review status on individual flows, alongside the summary counts and coverage warnings. A generated test suite can exist whatever the exit code is, `2` included when a later step failed after the suite was written; generation and application health are separate signals.

## Flow states

The report uses three simple flow results. Discovery and replay remain supporting facts because they answer different questions. Runtime issues are observations, not a flow result; they are shown separately and do not change the flow result by themselves:

| Result        | Meaning                                                                                                                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Confirmed     | Replay confirmed the flow. Runtime issues, when present, are shown separately on the flow.                                                                                                                                            |
| Potential bug | Replay confirmed the flow and reproduced a finding that indicates a potential application bug.                                                                                                                                        |
| Needs review  | Replay did not confirm the flow, a finding was inconclusive, or the evidence was insufficient. The flow page includes the failed step, error, last URL, and last captured page state when an action failed. It is not proof of a bug. |

Supporting facts shown on a flow are:

- **Discovery verified**: the flow reached the persona's verification condition during exploration.
- **Replay confirmed**: the recorded actions reproduced the condition in a clean session.
- **Derived**: the flow came from a response variant of a confirmed base flow.

## Report interpretation

`report.html` opens on the **Coverage** tab by default; switch to **Personas** for the per-flow detail. Read it in this order:

1. **Summary strip**: personas run, flows discovered, replay-confirmed, generated tests, confirmed findings, and **needs review**, meaning flows that neither replay-confirmed nor produced a confirmed finding (they simply never verified, replay couldn't reproduce them, or evidence was insufficient).
2. **Coverage** (default tab): every distinct `method + path` actually touched during exploration, grouped by URL path prefix (requests to another origin, such as a sibling API, a CDN or analytics, are grouped apart under that origin's host and marked as another origin), with visit counts, which personas hit it, and highlighted errors: an error status, or a request that failed without any response (connection reset, timeout). A request blocked by the safety guard or cancelled by a navigation is not counted as an error. This is derived entirely from captured network evidence; no separate crawling happens to build it. Same-origin infrastructure paths a hosting/CDN provider injects (e.g. Cloudflare's `/cdn-cgi/*`) are excluded, so real application coverage can look thinner here than the total request count elsewhere would suggest. The note on blocked requests also appears here, since it directly explains why mutation-heavy paths (checkout, forms, deletes) are under-represented by default.
3. **Personas tab → persona coverage**: see which independent exploration runs completed, which exhausted their action budget, and whether safety limited the result.
4. **Flows**: review the status of each discovered or derived flow. Unconfirmed discoveries are useful leads, not regression coverage. Each run lists its expectations with the outcome its checks established (`met`, `violated` when any check failed it, `unknown`, or `unchecked` when no check addressed it), also in `report.json` as `runs[].expectationResults`, and each check step shows its own outcome.
5. **Findings**: inspect confirmed and inconclusive challenge results separately.
6. **Response scenarios**: a discovered flow's generated test runs against the real application, so its writes reach the server; only a derived scenario replays captured responses, patched from the baseline JSON captured with its flow. Distinguish planner proposals from confirmed derived scenarios. Variants are shown beneath their baseline flow in the report navigation and flow order. A variant is confirmed only when its selected source response was actually applied during replay and its derived expectation was observed afterwards. Accepted, rejected, and skipped proposals are reported separately, so a planner that returned invalid patches is not presented as if it returned no scenarios.
7. **Runtime issues, recorded steps, and evidence**: review potential browser/application errors, then use the exact action sequence and redacted evidence when debugging. Errors caused directly by a safety-blocked request are labeled as safety-related and are excluded from potential-bug review; navigation cancellations such as `ERR_ABORTED` are lifecycle noise and are excluded as well. The line a browser logs in the console for a failed request is kept in the console log only: the request itself is the runtime error, with its address. A request a URL `block` rule stopped counts as a block wherever it was going, a WebSocket or another site included. A write the method block stopped counts only when it went to the application (its own origin and the ones in `safety.allowOrigins`): one to another site, such as an analytics service or an error tracker, is still stopped, but it is not counted in the agent's note, against a replay, or in the report. Infrastructure paths such as Cloudflare's `/cdn-cgi/*` never count. The safety limitation itself still makes coverage inconclusive. Failures Appwalk staged itself with `simulateFailure` or `setOffline` (the fabricated response, the dropped request) are labeled "simulated by Appwalk" and are not counted as runtime errors, as failures of their endpoint in coverage, or as evidence for a finding. An uncaught error the application raises in response is its own and is counted.

## Redirects past a block rule

A URL block rule is applied to the first URL of a redirect chain in the browser (Playwright does not route the later ones), so a redirect to a blocked URL is not stopped there. It is reported instead: `summary.redirectedPastRules` and `runs[].safety.redirectedPastRules` count the requests that reached a blocked URL this way, `runs[].safety.redirectSamples` lists up to 20 distinct ones, the terminal summary shows a `redirected past rule` row, and `report.html` shows a warning even when nothing was blocked. These requests are not part of the blocked-request counts, because they were not blocked. The `apiRequest` tool follows redirects itself and checks every address, so there a blocked URL is refused. Check what a reported request did on the target; the report does not change the exit code.

## Evidence warnings

If a malformed JSONL record is encountered, the reader skips only that line and records an evidence warning. The report remains usable but becomes `inconclusive` unless a harder execution failure determines the status. This avoids presenting a partial evidence stream as complete.

## Generation issues

Generating the test suite never costs the report. A flow that cannot be turned into a test (for example one that refers to the login account when no credentials were given) is left out, together with the response scenarios derived from it, and the other flows are generated. The report lists each skipped flow under `issues` (source `generation`, shown at the top of `report.html`), counts only the tests that exist in `generatedTests`, and the execution is `inconclusive`. If nothing at all could be generated (an unreadable `--storage-state`, say) the report is still written, with an `error` issue, and the execution fails (exit code `2`). `generate` leaves out unusable flows the same way and warns about each; it fails only when no flow can be generated.

## CI pattern

A typical CI pipeline keeps discovery and generated test execution as separate jobs:

```mermaid
flowchart LR
    A[Staging application] --> B[Appwalk run]
    B --> C[report.json]
    B --> D[discovered.spec.ts]
    D --> E[Playwright test job]
    C --> F[Artifact upload or quality gate]
```

Store the entire execution directory as a CI artifact. Use `report.json` for gates and `report.html` for human review. Do not treat `discovered.spec.ts` as trusted coverage until it has been reviewed and executed in the intended test environment.
