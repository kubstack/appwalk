# Commands and options

Appwalk exposes three commands, and [`appwalk chat`](chat.md) for the assistant of a chat. The command parser accepts the long forms shown below and the short aliases where noted.

## `run`

```text
appwalk run <url> [options]
```

Runs exploration, replay verification, optional response-scenario exploration, reporting, and test generation. Only replay-confirmed flows become tests.

## `explore`

```text
appwalk explore <url> [options]
```

Runs discovery, evidence collection, and replay verification. It writes the same report and discovery artifacts as `run`, but does not generate `discovered.spec.ts`.

The target URL must be an absolute `http` or `https` URL. Agent navigation may use another origin as well, which keeps OAuth and local development setups possible; non-web schemes such as `file:`, `javascript:`, and `ftp:` are rejected.

`appwalk --help` and `appwalk <command> --help` print the options (the second only those the command accepts) and `appwalk --version` prints the version; all three go to standard output and exit 0.

An option may be written `--name value` or `--name=value`, and the URL may stand anywhere among the options. Options are checked as they are read: an unknown option, an option the command does not accept (`generate --provider`, `run --flows`), a second positional argument, a duplicate of a non-repeatable option, two of `--quiet`, `--verbose` and `--debug`, a missing or empty value, a value that is really the next option (`--scope --verbose`), and a number that is not written in digits (`1e3`, `0x10`) are all refused before anything runs. `--expect` and `--allow-origin` are repeatable.

## `generate`

```text
appwalk generate <discovery-dir> [--flows 1,3] [-o output] [auth options]
```

Reads `discovery.json` and `evidence.jsonl` from a previous execution. Without `--flows`, it selects only flows whose replay was confirmed. Explicitly selecting an unconfirmed flow is rejected. The device profile of each run's persona is stored in `discovery.json`, so the generated tests emulate the same device the run explored with.

`discovery.json` keeps no login and no path to a session. It records, for each run, which account it signed in as (`account`) and how (`auth`: `credentials`, `storageState` or `anonymous`). Every account a selected run signed in as must be given to `generate` again: the default account with `--email` and `--password` or `--storage-state`, and a named account under `accounts` in a `--config` file (only its `auth`, `accounts` and `safety.allowOrigins` are read). A missing one stops generation with the name of the run and the account. An account that was anonymous needs nothing.

With credential login, the generated suite contains a local `.secrets.json` sidecar holding every account's login; for an account that signs in with `--storage-state`, it contains a local `.storage-state.<account>.json` copy. Both let the suite run immediately and must not be committed: Appwalk does not write a `.gitignore`, so add `.secrets.json` and `.storage-state*.json` to yours. If the stored evidence refers to the login credentials (for example a username the agent typed into a form), that account's credentials are also needed: the generated suite resolves those references from `.secrets.json` when it runs. Generation itself does not call an LLM.

## Exploration intent

`--scope` focuses exploration on an area or objective. `--expect` adds one or more user-visible conditions within that scope and requires `--scope`. See [Personas and exploration](personas.md) and [Configuration](configuration.md) for details.

## Browser actions

The model can combine these actions into one flow. `click`, `doubleClick`, `dragAndDrop`, `fill`, `select`, `pressKey`, `check`, `uncheck`, `hover`, `scroll`, `waitFor`, `uploadFile`, and `download` cover direct interaction. `navigate`, `goBack`, `goForward`, `reload`, `setViewportSize`, `openInNewTab`, `reopenBrowser`, and `clearCookie` cover navigation and browser state. `openTab` and `switchTab` work with several tabs, and `handleDialog`, `simulateFailure`, `simulateLatency`, `setOffline`, and `burst` cover controlled browser or network conditions. `apiRequest` sends a read-only `GET` or `HEAD` straight to an address with the session's cookies, checked against the same safety rules and allowed origins as navigation. After each action the model is told which calls the page's own scripts made (fetch, XHR) with their address and status, so it can find the API behind a page, on the application's origin or another one; navigations and assets are left out. Each action result also says how much of the action budget is left, and the last one tells the model to close the flow with what its checks showed. `verifyExpectation` records an explicit assertion and `flowComplete` closes a discovered journey. A check is evaluated with the Playwright assertion its generated test makes (`toContainText`, `toBeVisible`, `toHaveValue` and the others), so the run and the test read text, values and state by the same rules; a check whose locator matches several elements, which that assertion refuses, is reported as unknown, except a `count`. So is a check that assertion cannot make on the element at all, such as `checked` on a select, with Playwright's reason. An absence assertion (`hidden`, or `count` 0) only counts for a locator that was seen present earlier in the same flow, by an action on it, by a check that found it, or on a page the flow had before one of its actions; otherwise it is reported as unknown, because a locator that never matched anything is trivially hidden. A `containsText` or `urlContains` check with an empty value is reported as unknown, because every text and URL contains the empty string; `value` and `urlEquals` may check for empty (a cleared field). A locator must not be empty.

Locators use Appwalk syntax such as `role=button[name="Submit"]`, `text="Continue"`, or a raw CSS selector. For iframe content, use `frame=<iframe CSS selector> >> <inner locator>`.

`uploadFile` sends files from one upload directory, `./agent-inputs/uploads` in the working directory unless `--uploads-dir` points elsewhere. The agent is shown the files that exist there and names them relative to that directory (for example `images/avatar.png`). The runtime rejects absolute paths, traversal segments, missing or non-regular files, symbolic links, and anything outside the directory, so the model cannot upload arbitrary local files. Appwalk ships no upload files: put in it the files your application's upload fields should be tested with (a valid file, an empty file, a file of the wrong type, an oversized one). When a generated test uploads, the files it uses are copied into `uploads/` beside the spec, so the suite runs from any directory. `generate` needs the same directory to find them again.

`pressKey` focuses its element first; when the element cannot take keyboard focus (a clickable `div`, a link without `href`), the result says so, since the key then never reaches it.

When an action's locator or address names a number of three or more digits that first appeared after the flow's own change (the order it just placed, the ticket it just opened), its result says so: that record gets another number on the next run, so the step would find an old one when the flow is replayed. The action still runs.

`download` clicks the control and waits up to 20 seconds for a download to start and up to 60 seconds for it to finish. A download that is still running at the limit is cancelled and reported as failed, so a stream that never ends cannot stall the run. A download that fails, or that produces an empty file, is a failed action, so a flow that never obtained a real file does not count as one that exported it. Playwright reports no download progress, so the time is what is bounded, not the size; a very fast target can still send a lot of data in that minute.

`burst` accepts a count from 1 to 20. Every repetition consumes one action-budget unit, so it cannot bypass the run's `--max-steps` limit. A burst stops when its target disappears, for example because the first click navigated away, and reports how many repetitions it completed. If not even the first repetition can be performed, the action fails, so a burst that pressed nothing never counts as the persona's defining action. After the last repetition a burst waits (up to 5 s) until the requests it sent have been answered, so a slow endpoint's duplicates are part of the burst's network evidence; if some are still unanswered it says so in its result.

## Shared options

Requirements below are evaluated after command-line values and the explicitly passed YAML config are merged. A value can therefore be supplied in either place, and a CLI value overrides the config value. `generate` reads an existing discovery bundle and does not need a provider or model.

| Option                                  | Applies to                   | Required when                                                                       | Description                                                                                                                                                                                                                                                                                                |
| --------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-e, --email <value>`                   | `run`, `explore`, `generate` | Never; use with `--password` for credential login                                   | Username or email for a normal credential login.                                                                                                                                                                                                                                                           |
| `-p, --password <value>`                | `run`, `explore`, `generate` | Never; use with `--email` for credential login                                      | Password for a normal credential login. Keep it in an environment variable.                                                                                                                                                                                                                                |
| `-o, --output <dir>`                    | All                          | Never                                                                               | Output root. Defaults to `./appwalk-output`.                                                                                                                                                                                                                                                               |
| `-n, --max-steps <number>`              | `run`, `explore`             | Never                                                                               | Maximum browser actions per persona run. Defaults to `25`; must be a positive integer.                                                                                                                                                                                                                     |
| `--max-concurrent-personas <number>`    | `run`, `explore`             | Never                                                                               | How many `runs` entries explore at once, each with its own browser. Defaults to `1` (sequential, the historical behavior); must be a positive integer. Requests across concurrent personas still share the account's real rate limit; see [Multi-person coverage](configuration.md#multi-person-coverage). |
| `-m, --model <name>`                    | `run`, `explore`             | Always for exploration                                                              | Provider model. Supply it via CLI or config.                                                                                                                                                                                                                                                               |
| `--provider <name>`                     | `run`, `explore`             | Always for exploration                                                              | `anthropic`, `gemini`, `ollama`, `grok`, or `openai`. Supply it via CLI or config.                                                                                                                                                                                                                         |
| `--browser <engine>`                    | `run`, `explore`             | No                                                                                  | `chromium`, `firefox`, or `webkit`. Defaults to `chromium`.                                                                                                                                                                                                                                                |
| `--storage-state <path>`                | All                          | Only when using a pre-authenticated session or generating without fresh credentials | Playwright storage state to preload or use for generated tests.                                                                                                                                                                                                                                            |
| `--uploads-dir <dir>`                   | All                          | Never                                                                               | Directory of files the agent may upload and generated tests reuse. Defaults to `./agent-inputs/uploads`, relative to the working directory. See [Browser actions](#browser-actions).                                                                                                                       |
| `--persona <name>`                      | `run`, `explore`             | Never                                                                               | Built-in exploration persona. See [Personas](personas.md).                                                                                                                                                                                                                                                 |
| `--scope <text>`                        | `run`, `explore`             | Never                                                                               | Natural-language area or objective for the exploration. It can be used independently to focus discovery.                                                                                                                                                                                                   |
| `--expect <text>`                       | `run`, `explore`             | Only with `--scope`                                                                 | User-visible acceptance criterion. Repeatable.                                                                                                                                                                                                                                                             |
| `--screenshots`                         | `run`, `explore`             | Never                                                                               | Captures a screenshot after actions for providers/models with vision support.                                                                                                                                                                                                                              |
| `--trace`                               | `run`, `explore`             | Never                                                                               | Saves Playwright trace archives (`.zip`, viewable with `npx playwright show-trace`) for exploration and each replayed flow (the replays of response scenarios are not traced). A flow that replaces its browser with `reopenBrowser` is split into numbered trace segments.                                |
| `--config <path>`                       | `run`, `explore`, `generate` | Only when using YAML configuration                                                  | Explicit YAML config. Config files are not auto-discovered.                                                                                                                                                                                                                                                |
| `--flows <ids>`                         | `generate`                   | Never                                                                               | Comma-separated flow IDs, for example `1,3`. Selected flows must be replay-confirmed.                                                                                                                                                                                                                      |
| `--response-variant-max <number>`       | `run`, `explore`             | Never                                                                               | Enables up to this many LLM-proposed response scenarios per confirmed base flow. `0` disables them.                                                                                                                                                                                                        |
| `--response-fixture-max-bytes <number>` | `run`, `explore`             | Never                                                                               | Skips captured JSON response bodies larger than this byte limit.                                                                                                                                                                                                                                           |
| `--allow-destructive`                   | `run`, `explore`             | Never                                                                               | Lets every request method through. Without it only `GET`, `HEAD`, `OPTIONS` and `QUERY` pass. Use only on a disposable target.                                                                                                                                                                             |
| `--allow-origin <origin>`               | `run`, `explore`, `generate` | Never                                                                               | Lets `navigate` and `apiRequest` reach this origin besides the application's own; repeat it for more. See [Configuration](configuration.md#safety).                                                                                                                                                        |
| `--safety-config <path>`                | `run`, `explore`             | Never                                                                               | JSON URL allow/block rules. See [Configuration](configuration.md#safety).                                                                                                                                                                                                                                  |

The application URL is positional for `run` and `explore`, unless it is provided as `url` in `--config`. For `generate`, the positional argument is the path to a previous discovery directory or `discovery.json` file.

## Output verbosity

These switches control console presentation, not the evidence captured in the output directory:

| Level       | Intended reader                                | What appears                                                                                                        |
| ----------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `--quiet`   | Automation or a user who needs only the result | Final results and errors.                                                                                           |
| default     | End user/tester                                | Major lifecycle stages, completed flows, warnings, and artifact paths.                                              |
| `--verbose` | Tester investigating a run                     | Detailed action progress, safety events, and scenario summaries.                                                    |
| `--debug`   | Developer                                      | Verbose output plus structured provider, browser, replay, and execution diagnostics. Sensitive values are redacted. |

`--verbose` and `--debug` are CLI-only operational controls. They are intentionally not part of the YAML coverage model.

Color is a visual aid only in interactive terminals; the message itself always carries the meaning.
Colors are disabled when output is redirected or `NO_COLOR` is set, and `FORCE_COLOR=1` enables
them explicitly. Debug records keep their stable
`[debug] event.name` prefix for filtering and diagnosis.

At the beginning of `run` and `explore`, Appwalk prints the resolved execution
configuration. With `runs`, each persona run is listed separately with its
effective persona, action budget, scope, and expectations. Credentials are represented
by the authentication method and username only; passwords are never printed.
