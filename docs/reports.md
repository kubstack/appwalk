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
    working.spec.ts           # tests of what works, when there are any
    broken.spec.ts            # tests of the problems, when there are any
    check.html                # what the last `appwalk check` of this walk found, once there was one
    consent.ts                # shared helper that dismisses a known consent banner; always generated with the spec
    auth.ts                   # shared credential login helper, when credentials are used
    address-key.ts            # reads the key in the address of the application, when it has one
    .gitignore                # keeps the files with a login out of git, when there are any
    .secrets.json             # local login of every account and the key in the address, when the tests need them
    .storage-state.<account>.json  # copied pre-authenticated browser state of an account that uses --storage-state
    downloads.ts              # keeps the text of the downloaded files, when a flow checked what is in one
    dialogs.ts                # answers the dialogs of the browser, when a flow prepared answers or checked what they said
    requests.ts               # waits for a page that was opened to settle, and before a check that would hold too early
    keyboard.ts               # presses a key as the run did, when a flow used the keyboard
    created-number.ts         # reads the number the application gives to a record, when a test works with one it created
    number-change.ts          # reads a number before the test changes it, when a test checks by how much it changed
    restore-data.ts           # puts the data back before every test, with `restoreData`
    suite-file.ts             # finds the login, session, response and upload files next to the tests, when they need one
    fixtures.ts               # shared response fixture loader, when response mocking is used
    fixtures/                 # baseline JSON and compact variant patch descriptors
    screenshots/              # the page of each problem, only with --screenshots
    uploads/                  # copies of the files the generated tests upload, when a flow uses uploadFile
```

The execution ID combines an ISO timestamp and a short random suffix. This keeps consecutive executions separate and makes a report easy to associate with the console output.

## Which file to open

| File                            | Audience                      | Purpose                                                                                                                                                                                                                                            |
| ------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `report.html`                   | Tester, developer, reviewer   | Human-facing execution result: the problems found, what each persona tried, the generated tests, the response variants and the coverage, with a page for every persona and every flow.                                                             |
| `report.json`                   | CI, dashboards, integrations  | Stable structured execution contract with summary (including a `needsReview` count), runs, flow results with the generated test of each flow, findings, a `coverage` breakdown, and artifact paths.                                                |
| `check.html`                    | Tester, developer, reviewer   | What is [different since the walk](#checking-a-walk-again), written by `appwalk check`. Each check replaces it.                                                                                                                                    |
| `discovery.json`                | `generate`, `check`, tooling  | Manifest of discovered flows, run metadata, replay state, and response fixtures. It does not contain captured auth state.                                                                                                                          |
| `evidence.jsonl`                | Debugging and forensic review | Append-only per-step browser evidence, tool calls, results, how long each took, network entries, console entries, and errors.                                                                                                                      |
| `working.spec.ts`               | Playwright users              | Generated tests of what works. All of them should pass.                                                                                                                                                                                            |
| `broken.spec.ts`                | Playwright users              | Generated tests of the problems. Each fails until its problem is fixed.                                                                                                                                                                            |
| `auth.ts`                       | Playwright users              | Shared credential login helper used by generated tests when email/password login is configured. A test signs in at `loginUrl`, if there is one. The tests after it go on with its session where they can.                                          |
| `address-key.ts`                | Playwright users              | Reads the [key in the address](configuration.md#a-key-in-the-address) for the tests.                                                                                                                                                               |
| `.storage-state.<account>.json` | Local generated suite         | Copy of the pre-authenticated state of an account that signs in with a stored session; sensitive; the `.gitignore` beside it keeps it out of git; never commit it.                                                                                 |
| `.secrets.json`                 | Local generated suite         | `{ "accounts": { "<account>": { "username": …, "password": … } }, "address": { "<parameter>": … } }`, read by `auth.ts` and `address-key.ts` from the folder of the running test; the `.gitignore` beside it keeps it out of git; never commit it. |
| `downloads.ts`                  | Playwright users              | Keeps the text of the files a test downloads, for the checks of their content.                                                                                                                                                                     |
| `dialogs.ts`                    | Playwright users              | Answers the dialogs of the browser (alert, confirm, prompt) as the run did and keeps what they said for the checks.                                                                                                                                |
| `requests.ts`                   | Playwright users              | Waits until a page has got what it asked for: after it was opened, before it is left right after an action, and before a check of its look, of a problem, or that something is gone.                                                               |
| `keyboard.ts`                   | Playwright users              | Presses a key on a control that is ready for it and has the focus, as the run did.                                                                                                                                                                 |
| `created-number.ts`             | Playwright users              | Reads the number the application gives to a record the test creates, such as an order, for the steps after it.                                                                                                                                     |
| `number-change.ts`              | Playwright users              | Reads a number before the test changes it, such as how many tasks a button counts, and checks by how much it changed.                                                                                                                              |
| `restore-data.ts`               | Playwright users              | Runs the command from [`restoreData`](configuration.md#restoring-the-data) before every test.                                                                                                                                                      |
| `suite-file.ts`                 | Playwright users              | Finds the files that belong to the tests in the folder of the running test, in CommonJS and ES module projects alike.                                                                                                                              |
| `fixtures.ts` and `fixtures/`   | Playwright users              | Shared response replay helper, captured baseline JSON, and response-variant patch descriptors.                                                                                                                                                     |

## Where your data goes

- **To us: nothing.** Appwalk has no telemetry and collects no statistics.
- **To the AI you choose**: what the pages of the tested application show, their addresses and errors, what is in the text files it downloads and the server answers it asks for, and captured JSON responses when response variants are turned on. With an API key that is the provider you set (Ollama can run on your own computer); in a chat it is the assistant you write to. Pictures of the pages are sent only when screenshots are turned on. Known secrets are taken out first, as described in [Data handling](#data-handling).
- **On the computer where Appwalk runs**: reports, evidence and generated tests. In a chat on the web that computer belongs to the provider of the assistant.
- **To other sites**: whatever the tested pages load by themselves, as in any browser. [`safety.loadOnlyFrom`](configuration.md#safety) limits it.
- **Opening `report.html`** loads its font from Google Fonts (`fonts.googleapis.com` and `fonts.gstatic.com`), so Google sees your IP address, but nothing from the report. Without a connection the report uses a font of your system.

Installing Appwalk and its browser downloads them from npm and Playwright.

## Data handling

Textual evidence, reports, discovery metadata, browser snapshots, console/runtime messages, response
bodies, WebSocket payloads, and provider inputs pass through one redaction policy. Configured login
credentials and provider keys are replaced wherever they appear; sensitive object fields and URL
parameters are redacted as well.

A configured secret is also replaced in its URL-encoded, form-encoded and JSON-escaped forms, and a password in any letter case and in base64 too. What the assistant of a chat types while it signs in step by step is treated as a secret as well. Not every form can be recognized: a password that an application shows cut, split or encoded in another way stays. Use an account made for testing, and look at a report before you share it. The secrets of the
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

Three things in a flow's recorded steps get special care, because a replay or a generated test has to be
able to reproduce them:

- **The login account.** When the agent types the login username or password into a field, or checks
  for it (for example `Signed in as <username>`), the evidence stores a reference, `{{credential:username}}`
  or `{{credential:password}}`, not the value and not a blank. The generated suite resolves the reference
  when it runs, for the account the flow signed in as, from the same local `.secrets.json` its login uses (or
  `APPWALK_<ACCOUNT>_USERNAME` and `APPWALK_<ACCOUNT>_PASSWORD`, for CI: `APPWALK_DEFAULT_USERNAME` for the default
  account). Generating from stored evidence therefore needs that account's credentials.
  The address a flow starts on is stored the same way when it contains the login (`/users/<username>/`). A login name
  that the address you gave Appwalk already shows is not replaced anywhere: that address is written out as it is.
  Only Appwalk makes references. The same characters on a page, or typed as they are, are stored as
  `{{literal:credential:username}}` and are that text again in the generated test.
- **A key in the address you gave.** It is stored as `{{credential:address.<parameter>}}`, and the generated suite takes the
  value from `.secrets.json` or from `APPWALK_ADDRESS_<PARAMETER>`. See
  [A key in the address](configuration.md#a-key-in-the-address).
- **What actually ran.** Replay is given the steps, and the address they start on, exactly as they were. They are held in
  memory for the length of the run and never written to disk. Stored evidence has had secrets taken out of
  it, so it describes a step without being able to reproduce it.

A value that is redacted for any other reason, for example text typed into a field that looks like a
password, can be neither stored nor referenced. A flow that uses one is still replay-verified and still
generated, as `test.fixme` with a note: it stays in the suite, skipped, and the CLI names it. Replace each
`[REDACTED]` in that test (written `%5BREDACTED%5D` inside an address) with the real value and change `test.fixme` to `test`.

Screenshots are taken only when `--screenshots` is enabled. They are sent to the provider, and the report shows the page of
each problem: at the failed check that shows it, or else where the persona reported it. These pictures are part of
`report.html`, so whoever gets the report sees them. Look at them before you send it to somebody else: they show what the
page showed, such as names of customers. A picture holds the visible part of the page, so it does not show a lost keyboard
focus or what is wrong with a downloaded file.

Every field that holds typed text is covered in screenshots, also inside an embedded frame, and so is a known secret, such
as the login name, wherever the page writes it as text; checkboxes, radio buttons, sliders, color pickers and buttons stay
visible, so the picture shows what is selected. A list of options and an editor that is not a form field (such as a
rich text editor) are not covered. When a frame is replaced while the picture is taken, all frames in it are covered
whole. A Playwright trace is a diagnostic artifact and can contain page content,
network data, and source metadata; treat `--trace` output as sensitive and protect or delete it
according to the environment's retention policy.

## Exit codes

| Exit code | Meaning                                                                                                                                                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `0`       | Confirmed flow coverage exists without findings or incomplete evidence.                                                                                                                                                                    |
| `1`       | At least one flow contains a confirmed potential bug.                                                                                                                                                                                      |
| `2`       | An execution-level error prevented the run from completing, including invalid CLI/configuration or provider setup. A report may not exist when the failure happens before execution initialization, or when the application does not open. |
| `3`       | A suspected problem needs a check by hand, coverage or evidence is incomplete, or no confirmed regression flow survived.                                                                                                                   |
| `130`     | The execution was cancelled with Ctrl+C (SIGINT). A partial report was written.                                                                                                                                                            |
| `143`     | The execution was cancelled with SIGTERM. A partial report was written.                                                                                                                                                                    |

A cancelled execution stops promptly: exploration, replay and response-scenario planning all end, the browsers are closed, and `report.json` and `report.html` are written with `summary.cancelled: true` and `stopReason: cancelled` on the runs that were cut short (`report.html` and the terminal summary say "cancelled"). What was already completed is reported; no tests are generated, because a flow that was not replay-verified cannot become one. A second signal quits at once, without a report. The `cancelled` value was added to `stopReason` and to `summary` without a schema version change, so a consumer that checks `stopReason` against a fixed list must accept it.

The stamp at the top of `report.html` and the last line of the terminal summary are worded from the exit code, issues included, so they never say more than the process does; the issues themselves are listed in the report. For exit code `3` they name the causes that apply: suspected problems to check, nothing replay-confirmed, and what left coverage incomplete (a part of the scope that was not finished, expectations nobody verified, an action budget that ran out, an exploration stopped because it made no progress, a browser that was gone during the exploration, requests blocked by the safety policy, runtime errors).

Whatever left coverage incomplete is also in the log, as one `Coverage incomplete` warning before the summary, exactly when `summary.coverageIncomplete` in `report.json` is `true`. A persona that ends the exploration itself before its actions run out (`stopReason: agent_stopped`) is done, so that alone is no cause.

When the actions run out before a persona finished a part of your scope and it says so, in its last flow or instead of one more, that is kept. It lists such parts apart from its summary of the flow (`scopeLeft` of [`flowComplete`](commands.md)), so a persona that says nothing is left counts as finished. The report shows that above the problems and on the persona's page, and `report.json` has it as `runs[].notFinished`. An expectation that no run settled (**not checked** or **could not tell** in all of them) stands there too. In both cases the headline says that not everything was tried, and without a confirmed problem the exit code is `3`. When the actions run out exactly as a flow ends well, the persona is not asked, so write what must be verified as expectations: those are always accounted for.

Exit code is a process/CI signal only. The report does not assign a status to the execution or to a persona. Review status on individual flows, alongside the summary counts and coverage warnings. A generated test suite can exist whatever the exit code is, `2` included when a later step failed after the suite was written; generation and application health are separate signals.

### When the application does not open

When the start page opens for no persona, nothing was tested. Appwalk then writes no report and leaves no execution directory. It says why the page did not open and ends with exit code `2`. When at least one persona got in, there is a report, and the others are listed in it as failed runs.

An answer of HTTP 502, 503 or 504 counts as not opened, after two more attempts. A proxy or a gateway on the way gives the same answer when it cannot reach the application, so it does not tell whose fault it is. This holds only for the page a run or a flow starts on. A page that answers so later in a flow is a [faulty page](#faulty-pages), and so is a start page that answers with another server error, such as 500.

## Flow states

The report uses five simple flow results. Discovery and replay remain supporting facts because they answer different questions. Runtime issues are observations, not a flow result; they are shown separately and do not change the flow result by themselves:

| Result                 | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Confirmed to work      | Replay confirmed the flow and no problem was reported in it. Runtime issues, when present, are shown separately on the flow.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| To check               | The agent described a problem that Appwalk could not settle. The note on the flow says why, for example that its check failed again in the replay [for another reason](#a-check-that-fails-again). Check it by hand: it may not be a bug, even when replay reached the same result and the flow has a test.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Confirmed problem      | The agent reported a problem and replay reproduced the evidence for it, a check of one of your [expectations](getting-started.md#6-use-a-focused-exploration) or a measured check (`fitsWidth`, `lacksFault`, `keepsFocus`) failed in both because of it. Also a flow on which a [faulty page](#faulty-pages) is told.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Repeated, not all sent | Replay came to the same result, but the safety policy stopped requests to the application in it. The flow page and `runs[].flows[].repeatedWithout` name them. Appwalk cannot tell whether something should have been saved, so the flow is not confirmed and gets no test. If something should have been saved, let the address through on a test copy of the application with [`safety.allow`](configuration.md#safety) and run Appwalk again. If nothing depends on an address, name it in [`safety.ignoreBlocked`](configuration.md#safety).                                                                                                                                                                                                                                                                    |
| Not confirmed          | Replay did not confirm the flow, the evidence was insufficient, the persona could not tell whether it works, or a rapid repetition saved the same thing several times and no check looked at what came of it (`runs[].flows[].uncheckedRepeats`). The flow page includes the failed step, error, last URL, and last captured page state when an action failed. If it says that [the data had probably already changed](#data-that-had-already-changed), the flow used up something the replay needed. If the persona reached no result that could be verified, or the replay ended differently, it names the requests the safety policy stopped on the way (`steps[].notSent` and `replayFailure.notSent` of the flow), because that may be the reason, and says how to let them through. It is not proof of a bug. |

Supporting facts shown on a flow are:

- **Discovery verified**: the flow reached the persona's verification condition during exploration.
- **Reproduced** (`replayConfirmed`): the recorded actions led to the same result in a clean session.
- **Test written**: a Playwright test was generated from the flow. The report says what it should do now, in `report.json` as `runs[].flows[].test.expected`: `pass`, or `fail` until the problem is fixed.
- **No test**: the flow page says why, in `report.json` as `runs[].flows[].noTest` for a flow that replay repeated and for a confirmed problem.
- **Test not run yet**: Appwalk only writes tests, so nobody has seen this one pass or fail.
- **Derived**: the flow came from a response variant of a confirmed base flow.

## A check that fails again

A problem is confirmed when the check that shows it fails in the replay too. Another text or time on the page does not change that. The problem stays **To check**, and its flow gets no test, only when the replay proves that the check failed for another reason:

- The server answered the page with an error (HTTP 400 and above, such as "Too many requests") only in the replay.
- The check asks what an element is like (its text, value or state), and in the replay that element is not on the page at all.
- A number (how many there are, or one in a text) is wrong only because of what the exploration left there. When one click should add one item and the exploration got two, the replay starts with two: three after its click is the expected change, four is the same problem again.

The note on the flow says which one it was.

## Data that had already changed

Replay starts in a clean browser, not in a clean application: what the exploration saved is still there. A flow that takes a gift each account gets once cannot be repeated, although it worked. When such a replay fails, its flow page shows what the page said while exploring and what it said when the flow was repeated, in `report.json` as `runs[].flows[].replayFailure.changedData`.

Appwalk concludes this from the order of things: the replay came across a text that exploring saw only later, after a request that saves something. A clock or a random number does not match that, but a value that moves on slowly by itself can. So it is a likely reason, not a certain one, and the flow stays unconfirmed. When the pages show nothing of the kind, the report says nothing about it.

If you have a command that puts the data back, Appwalk can run it before every flow, so that such a flow can be repeated: see [Restoring the data](configuration.md#restoring-the-data).

## Report interpretation

`report.html` opens with the result in one line, how the flows ended as a bar and numbers (select one to see those flows; a result that no flow came to is left out), and the tabs. Every persona and every flow has a page of its own with its own address (`report.html#run-1-flow-2`), so a single problem can be linked. Read it in this order:

1. **Problems** (default tab): issues with the execution itself (failed runs, evidence that could not be read, flows that could not become tests, requests that got past a block rule), then what was [not tried](#what-was-not-tried), then the confirmed problems, then what to check by hand. The page of a problem says what is wrong, whether it was reproduced and has a test, what the persona did, why it still needs a check, and the steps to repeat it. The numbers of problems in the header count problems, the other ones flows; `summary.needsReview` in `report.json` is the sum of **To check** and **Not confirmed**. `summary.replayConfirmed` there answers another question, how many flows replay repeated, so it also counts the flows **To check** that replay confirmed and can be higher than **Confirmed to work**; those flows say "Reproduced" on their page.
2. **Personas**: every run with what its persona does and how its flows ended, the ones that found something first. A persona's page says what it does, its [group](personas.md#built-in-personas) (in `report.json` as `runs[].personaGroup`), how its run ended, whether safety limited it, its expectations, and every flow it tried. Steps it took without saying what came of them, because it ended in the middle of a flow, stand below as steps without a result, in `report.json` as `runs[].unrecordedSteps`: Appwalk does not repeat them, so they show neither that the application works nor a problem. **All flows** lists the flows of all personas, the problems first, says whose each one is and filters them by result. Two runs of one persona go by the names of the runs there.
3. **Tests**: the code of every generated test, what works and the problems apart as in [their files](#two-files-with-tests), grouped by persona, also on the page of its flow and in `report.json` as `runs[].flows[].test`. When a flow reports a problem, its test asserts what should have held in the checks that show the problem, so it fails until the problem is fixed. This holds also for what the application should have refused, such as the order of another customer: the test fails while the order is shown and passes once it is not. An empty page or an error of the server (HTTP 500 and above) does not count as a refusal, so the test fails there and says so. A failed check that the agent did not name, such as one that looked in the wrong place, is not in the test. Apart from the flow's own checks it asks for nothing else about the page the flow ended on. A problem that no check shows gets no test, confirmed or not: a test of it would pass while the problem is there. Numbers on a page that the flow only opened, such as how many records there are, may be any number in its test, because the data changes and the application is still right. The same holds for a count in the name of an element a step uses, such as the button "Tasks (5)".
4. **Flows**: review the status of each discovered or derived flow. Unconfirmed discoveries are useful leads, not regression coverage. Each run lists its expectations with the outcome its checks established: how many **checks passed** (`met` in `report.json`), **does not hold** (`violated`), **could not tell** (`unknown`), or **not checked** (`unchecked`, when no check addressed it); `report.json` has them as `runs[].expectationResults`. A check looks at one thing, so under the ones that passed the report says what they looked at: compare it with the expectation, which may say more. Each check step shows whether that check passed. An expectation is `violated` when the persona said that a problem it reported breaks it (`runs[].flows[].brokenExpectations`), or when a check of it failed and neither a later check of it in the same flow held nor the failure belongs to a problem that breaks something else. A flow in which the persona could not tell whether the application works leaves its expectations `unknown`. An expectation whose check found that the element had been shown and was gone again says so. A `violated` expectation links the problem that breaks it. If the persona did not say what its problem breaks, a check that held in that flow leaves the expectation `unknown`, because it may be the check that shows the problem.
5. **Findings**: confirmed findings and suspected problems are listed apart, in `report.json` as `findings[].status` (`confirmed` or `suspected`) with the counts in `summary.confirmedFindings` and `summary.suspectedFindings`. A flow has at most one finding of its own, in `runs[].flows[].finding`. A [faulty page](#faulty-pages) is a finding of the whole execution, with a `title`, and is told on a flow in `runs[].flows[].pageFaults`. A suspicion rests on the agent's description alone. Up to 0.4.0 the second status was `inconclusive`, counted in `summary.inconclusiveFindings`, and was also given to flows in which the application behaved correctly.
6. **Response scenarios**: a discovered flow's generated test runs against the real application, so its writes reach the server; only a derived scenario replays captured responses, patched from the baseline JSON captured with its flow. Distinguish planner proposals from confirmed derived scenarios. The **Variants** tab (shown when variants are enabled) and the page of the baseline flow show, for each variant that was tried, which response was changed, the value before and after, what the page had to show, and why it was not confirmed if it was not; `report.json` has the same under `runs[].responseVariants[].scenarios`. A variant is confirmed only when its selected source response was actually applied during replay and its derived expectation was observed afterwards. Accepted, rejected, and skipped proposals are reported separately, so a planner that returned invalid patches is not presented as if it returned no scenarios.
7. **Runtime issues, recorded steps, and evidence**: review potential browser/application errors, then use the exact action sequence and redacted evidence when debugging. A step names its element by its text, label, address or id; the exact locator is in the tooltip. Errors caused directly by a safety-blocked request are labeled as safety-related and are excluded from potential-bug review; navigation cancellations such as `ERR_ABORTED` are lifecycle noise and are excluded as well. The line a browser logs in the console for a failed request is kept in the console log only: the request itself is the runtime error, with its address. A request a URL `block` rule stopped counts as a block wherever it was going, a WebSocket or another site included. A write the method block stopped counts only when it went to the application (its own origin and the ones in `safety.allowOrigins`): one to another site, such as an analytics service or an error tracker, is still stopped, but it is not counted in the agent's note, against a replay, or in the report. Infrastructure paths such as Cloudflare's `/cdn-cgi/*` never count. The safety limitation itself still makes coverage inconclusive. Failures Appwalk staged itself with `simulateFailure` or `setOffline` (the fabricated response, the dropped request) are labeled "simulated by Appwalk" and are not counted as runtime errors, as failures of their endpoint in coverage, or as evidence for a finding. An uncaught error the application raises in response is its own and is counted. What goes wrong on a page of another site, such as one a link opened in a new tab, says nothing about the application: it is kept in `evidence.jsonl`, marked with `foreignPage`, and appears nowhere in the report. What is another site is decided as for [entering data](configuration.md#safety), by the address of the page: a site embedded in a page of the application belongs to it, and so does a request the application itself sends to another site, or a link that leads nowhere.
8. **Coverage**: the addresses that failed at least once, then every distinct `method + path` actually touched during exploration, folded away by URL path prefix (requests to another origin, such as a sibling API, a CDN or analytics, are grouped apart under that origin's host and marked as another origin; what a page of another site loaded for itself is left out), with visit counts, which personas hit it, and highlighted errors: an error status, or a request that failed without any response (connection reset, timeout). A request blocked by the safety guard or cancelled by a navigation is not counted as an error. This is derived entirely from captured network evidence; no separate crawling happens to build it. Same-origin infrastructure paths a hosting/CDN provider injects (e.g. Cloudflare's `/cdn-cgi/*`) are excluded, so real application coverage can look thinner here than the total request count elsewhere would suggest. The note on blocked requests also appears here, since it directly explains why mutation-heavy paths (checkout, forms, deletes) are under-represented by default.

## Faulty pages

Six things are wrong with a page whatever the application is for, so Appwalk confirms them by itself, also when the persona did not mention them. Each has to be there while exploring and again in the replay:

- **A page wider than the screen**: it scrolls sideways as a whole, or cannot and cuts a text off at the edge. When the main area of the application has a box of its own, as next to a menu that stays in view, that box is measured too. A table, a carousel or a board that scrolls in its own box, or a menu waiting beyond the edge, does not count.
- **An empty page**: one that shows nothing at all, or one with a menu but nothing in its main area after a failed request or a script error. What counts is what is drawn on the screen, whatever elements it is wrapped in. A main area that is hidden, such as that of the page before, which some frameworks keep in the document, is left out. Replay checks the page the flow ended on, and waits for late content and for notifications that close themselves. A page that keeps a message on the screen is not empty.
- **A server error**: the server answered the page itself with a status of 500 or above. A page that is refused or missing (401, 403, 404) does not count, nor does HTTP 502, 503 or 504 on the page a run starts on, which then [did not open](#when-the-application-does-not-open), a failed request of a script on a page that loaded, an address that answers with JSON, or a failure Appwalk staged itself. Nothing else is reported about the look of such a page.
- **A broken value**: `NaN` where a number belongs (`$NaN`, `NaN %`), `[object Object]`, or `Invalid Date`. It has to stay for a second. Code samples, texts about programming, a form that calls a date invalid, and a text the persona typed itself do not count.
- **A word or a number broken in the middle**: `$1,400` shown as `$1,40` on one line and `0` on the next, or `Subscription` as `Subscri` and `ption`, on any size of the screen. It has to stay for a second. What may have to break does not count: an email address, a link, a code, code samples, a word of more than 20 letters or one that takes more than half of the width of the screen, a word divided with a hyphen, and scripts written without spaces, such as Japanese or Thai. Neither does a text that is hidden or cut off.
- **A page that crashed or stopped responding**: the browser gave up on it, most often because it ran out of memory, or it did not answer for 15 seconds after an action. Nothing more can be done on such a page, so Appwalk ends the flow there itself, names the last action, and the persona goes on with the next flow in a clean page. Unlike the other faults, one that does not come again in the replay is listed to check by hand, because it may have been the application or the computer. After a different action on the same page it is another problem.

Each faulty page is one problem, however many personas came across it and whichever record it shows (`/tasks/7` and `/tasks/8` are one page). For a page that is too wide the report says on which width of the screen, what runs past the right edge and how far, for a broken word how it is shown and how many more there are, for a server error the status. The problem is told on the flow whose persona reported it, together with its words and with the width of its own screen, or else on the first flow that came across it. The other flows keep the result they came to, so what a persona found there by itself is judged by itself. When the page a flow starts on is already too wide, the pages after it are not reported for the same reason, nor are those that break the same words as the start page. A flow on which it is told still gets its test when replay confirms the flow, unless the faulty page is the problem its persona reported and no check shows it; the test does not check the faulty page.

## What was not tried

When the safety policy stopped something, the **Problems** view starts with the actions that wanted to send it and the requests behind them, because what those actions do is not known. A report without a problem then says so in its headline too. A flow that came to the same result without the request is not listed there: it was tried, and its own page says what is open. When the application [seems to send almost everything to one address](configuration.md#safety), the note says that a walk that only reads finds little there. In `report.json` the requests are in `runs[].safety.samples`, those of a step in `steps[].notSent`, and that one address in `runs[].safety.sharedAddress`.

## Redirects past a block rule

A URL block rule is applied to the first URL of a redirect chain in the browser (Playwright does not route the later ones), so a redirect to a blocked URL is not stopped there. It is reported instead: `summary.redirectedPastRules` and `runs[].safety.redirectedPastRules` count the requests that reached a blocked URL this way, `runs[].safety.redirectSamples` lists up to 20 distinct ones, the terminal summary shows a `redirected past rule` row, and `report.html` shows a warning even when nothing was blocked. These requests are not part of the blocked-request counts, because they were not blocked. A redirect to a site that `safety.loadOnlyFrom` does not name is reported the same way. What pages were not given because of that setting is in `runs[].safety.leftOutSites`, and the Problems view names the sites. The `apiRequest` tool follows redirects itself and checks every address, so there a blocked URL is refused. Check what a reported request did on the target; the report does not change the exit code.

## Evidence warnings

The report is written whatever happens to the evidence. If a malformed JSONL record is encountered, the reader skips only that line and records an evidence warning. The report remains usable but becomes `inconclusive` unless a harder execution failure determines the status. This avoids presenting a partial evidence stream as complete. An evidence file that got too large to be read (over 100 MB) is a warning as well: the report and the tests of the run are complete, but `generate` cannot make tests from it later.

The body of an answer over 1 MB is not stored; its record says so (`bodyTooLarge`).

## When the browser was gone

The whole browser can end in the middle of a run, for example when the computer runs out of memory. Appwalk then starts a new one and goes on. A flow that was being explored is cut short there, is not confirmed, and leaves the result `inconclusive`. A flow that was being repeated is repeated once more. Nobody can tell from outside why the browser ended, so this is never reported as a problem of the application: the **Problems** view notes it, and `report.json` has it in `runs[].browserLosses`.

## Generation issues

Generating the test suite never costs the report. A flow that cannot be turned into a test (for example one that refers to the login account when no credentials were given) is left out, together with the response scenarios derived from it, and the other flows are generated. The report lists each skipped flow under `issues` (source `generation`, shown at the top of `report.html`), counts only the tests that exist in `generatedTests`, and the execution is `inconclusive`. If nothing at all could be generated (an unreadable `--storage-state`, say) the report is still written, with an `error` issue, and the execution fails (exit code `2`). `generate` leaves out unusable flows the same way and warns about each; it fails only when no flow can be generated.

## Two files with tests

- `working.spec.ts` has the tests of what worked. All of them should pass, so a red one means that something changed: the application broke, or its data or its pages are different now.
- `broken.spec.ts` has the tests of the problems, also of those **To check**. Each fails until its problem is fixed. Once it passes, move it to your tests of what works, so that the problem does not come back unnoticed.

A file without tests is not written. Both use the same helpers next to them, so keep them in one folder. Playwright runs files side by side: when you run both at once, add `--workers=1`, or their tests can change the same data at the same time. In `report.json` the files are in `artifacts.tests`, as `pass` and `fail`, the same words as in `runs[].flows[].test.expected`.

Up to 0.10.3 all tests were in one file, `discovered.spec.ts`, and `report.json` named it in `artifacts.testSuite`.

## Checking a walk again

[`appwalk check`](commands.md#check) repeats, without a model, what a walk had confirmed, and compares. It repeats the steps the way the replay does, so it knows more than whether a test passed: whether the same problem is there again, or the step failed for another reason.

| Result          | Meaning                                                                                                                                                                                                                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stopped working | It worked in the walk and does not now. The page names what was looked for, what was there then and what is there now.                                                                                                                                                                   |
| Still there     | The same check of the problem failed in the same way, or the page is still [faulty](#faulty-pages).                                                                                                                                                                                      |
| Cannot tell     | The repetition says nothing about the application: the data is different or could not be [restored](configuration.md#restoring-the-data), requests were blocked, the check could not be reached, or it failed for [another reason](#a-check-that-fails-again). The reason is next to it. |
| Gone            | The check that showed the problem holds now, or the page is not faulty any more.                                                                                                                                                                                                         |
| Still works     | The flow ended as it did in the walk.                                                                                                                                                                                                                                                    |

**Other data.** An application has other data after a while, and a copy of it may never have had the same. When a page shows something else in the place the failure is about, before the flow has saved anything itself, the result is **Cannot tell**, with both texts. An intended change of the application looks the same, so judge those by eye. What a flow changes itself, such as a total that goes up by one, is compared by how much it changed.

**What should not be shown.** A problem such as another customer's order that opens is **Gone** once the page no longer shows what it should not. A copy of the application that has no such order looks the same, so check it where the order exists.

These are not checked, and the page lists them with the reason: flows on a [changed server response](configuration.md#response-scenarios), problems that no check shows, and steps with a secret value that the walk did not store. Walks made before `check` existed have no record of their start page, of faulty pages a flow came across or of their safety settings, so the first two are left out and nothing is changed in the application. What is new in the application needs a new walk.

| Exit code    | Meaning                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------ |
| `0`          | Nothing stopped working. Problems that are still there were known, so they do not change it.     |
| `1`          | Something stopped working.                                                                       |
| `2`          | The check could not be made: the application did not open, a login failed or an option is wrong. |
| `3`          | Nothing is known to have stopped working, but something cannot be told.                          |
| `130`, `143` | It was stopped with Ctrl+C or SIGTERM. The page has what was done before.                        |

### With a pull request

Walk your main version once and keep the directory of the walk. Then check every pull request on its preview address:

```yaml
- run: npx @kubstack/appwalk check ./appwalk-walk --url "$PREVIEW_URL" --config ./appwalk.config.yaml
- uses: actions/upload-artifact@v4
  if: always()
  with:
    name: appwalk-check
    path: ./appwalk-walk/check.html
```

The preview should have the same test data as the application had in the walk, or more will end as **Cannot tell**. To accept those, let the job pass on exit code `3`. `evidence.jsonl` has what the pages showed, so think about where you keep the directory. After a larger change of the application, walk again.

## CI pattern

A typical CI pipeline keeps discovery and generated test execution as separate jobs:

```mermaid
flowchart LR
    A[Staging application] --> B[Appwalk run]
    B --> C[report.json]
    B --> D[working.spec.ts]
    D --> E[Playwright test job]
    C --> F[Artifact upload or quality gate]
```

Store the entire execution directory as a CI artifact. Use `report.json` for gates and `report.html` for human review. Do not treat `working.spec.ts` as trusted coverage until it has been reviewed and executed in the intended test environment. Leave `broken.spec.ts` out of a job that has to pass: its tests fail until the problems are fixed.
