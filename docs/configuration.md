# Configuration

Appwalk supports one explicit YAML configuration source. Pass it with `--config`; a file named `appwalk.config.yaml` in the working directory is not loaded automatically.

CLI values take precedence over values from YAML. The merged result is validated once, so invalid values are rejected regardless of whether they came from the command line or the config file. `provider` and `model` are mandatory after merging.

## Complete example

```yaml
version: 1

url: https://your-app.example
output: ./appwalk-output
provider: ${PROVIDER}
model: ${MODEL}
maxSteps: 25
# Explore this many runs at once instead of one after another. Defaults to 1.
# maxConcurrentPersonas: 2
# browser: firefox  # defaults to chromium; webkit is also available
# trace: true  # save a Playwright trace archive for exploration and each replayed flow (not for response-scenario replays)
screenshots: true

scope: Explore the authenticated shopping and order history experience.
expect:
  - The cart shows the selected item before checkout.
  - A completed order appears in order history.

responses:
  maxVariants: 0
  maxFixtureBytes: 200000

# The default account: every run that does not name another signs in as this one.
auth:
  email: ${APP_USERNAME}
  password: ${APP_PASSWORD}
  # The page with the login form, when Appwalk does not find it from the url above. See "Signing in" below.
  # loginUrl: https://your-app.example/account/login
  # Use storageState instead of email/password for SSO, MFA, or CAPTCHA.
  # storageState: ./auth/storage-state.json

# Further accounts of the application under test, by name (lowercase letters, digits and underscores).
# accounts:
#   returning_customer:
#     email: ${RETURNING_CUSTOMER_USERNAME}
#     password: ${RETURNING_CUSTOMER_PASSWORD}

safety:
  allowDestructive: false # set true only against a disposable or staging target where mutations are safe
  # Optional URL rules, here or in a JSON file.
  # allow: [https://your-app.example/api/cart]
  # block: [https://your-app.example/api/admin/**]
  # Addresses nothing depends on, such as your own visit statistics. Still not sent, but not counted.
  # ignoreBlocked: [https://your-app.example/visits]
  # config: ./safety.json
  # Origins besides the application's own that navigate and apiRequest may reach (see Safety below).
  # allowOrigins: [https://api.example.com]
  # The only other origins pages may load from; [] for none. Without it they load whatever they ask for.
  # loadOnlyFrom: [https://cdn.example.com]

# Puts your test data back before every flow. See "Restoring the data" below.
# restoreData: npm run restore-data

uploads:
  # Files the agent may upload, relative to this config file. Defaults to ./agent-inputs/uploads in the working directory.
  # dir: ./test-files

runs:
  - name: Mobile baseline
    persona: mia
    maxSteps: 25
    scope: Explore the main mobile shopping journeys.
    expect:
      - Primary actions remain reachable at a phone viewport.
  - name: Returning customer
    persona: rosa
    maxSteps: 18
    scope: Explore retained account history and repeat actions.
    # Signs this persona in as another account instead of the default one — see
    # "Shared login credentials" below for why this matters.
    # account: returning_customer
```

## Paths

A path written in the config file (`output`, `auth.storageState`, `accounts.<name>.storageState`, `safety.config`, `uploads.dir`) is relative to the config file, so the same config behaves the same from any working directory. A path given on the command line is relative to where the command runs.

## Fields

| YAML path                   | Type                 | Required                     | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------- | -------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `version`                   | `1`                  | Yes                          | Config schema version.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `url`                       | string               | Yes unless passed as CLI URL | Application URL. It must not contain a username or password (`https://user:pass@host`): the address is written to logs, reports and generated tests, so use `auth`, an account or a storage state for the login. A key in a parameter, such as `?access=…`, is kept out of them: see [A key in the address](#a-key-in-the-address).                                                                                                                                                                                                                                            |
| `output`                    | string               | No                           | Output root. Defaults to `./appwalk-output`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `provider`                  | enum                 | Yes                          | `openai`, `anthropic`, `gemini`, `grok`, or `ollama`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `model`                     | string               | Yes                          | Model name understood by the selected provider.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `browser`                   | enum                 | No                           | `chromium`, `firefox`, or `webkit`. Defaults to `chromium`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `persona`                   | string               | No                           | Built-in persona for a single run. Use `runs` for multiple independent personas. An unknown name (here or in `runs[].persona`) is rejected before any run starts.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `maxSteps`                  | positive integer     | No                           | Default action budget per run is 25.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `maxConcurrentPersonas`     | positive integer     | No                           | How many `runs` entries explore at once. Defaults to `1` (sequential). See [Multi-person coverage](#multi-person-coverage).                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `screenshots`               | boolean              | No                           | Include screenshots in provider turns where supported, and show each problem as a picture in the report.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `trace`                     | boolean              | No                           | Save a Playwright trace (`.zip`) for exploration and each replayed flow; replays of response scenarios are not traced.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `scope`                     | string               | No                           | Global exploration objective.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `expect`                    | string list          | No                           | Global expectations. Requires a global or run scope.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `responses.maxVariants`     | non-negative integer | No                           | Maximum derived response scenarios per confirmed flow.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `responses.maxFixtureBytes` | non-negative integer | No                           | Maximum captured response body size. Bodies over 1 MB are never kept.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `auth.email`                | string               | No                           | Credential-login username/email.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `auth.password`             | string               | No                           | Credential-login password. Prefer `${ENV_VAR}`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `auth.loginUrl`             | string               | No                           | Address of the page with the login form, when Appwalk does not find it from `url`. Needs `email` and `password`. The run still starts at `url`. See [Signing in](#signing-in).                                                                                                                                                                                                                                                                                                                                                                                                 |
| `auth.storageState`         | string               | No                           | Path to Playwright storage state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `safety.allowDestructive`   | boolean              | No                           | If true, every request method passes. Without it only `GET`, `HEAD`, `OPTIONS` and `QUERY` pass.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `safety.allowOrigins`       | string list          | No                           | Origins besides the application's own that `navigate` and `apiRequest` may reach, and where the agent may type and the login may be entered, each written as a scheme and host (and a port when it is not the default), for example `https://api.example.com`. See [Safety](#safety).                                                                                                                                                                                                                                                                                          |
| `safety.loadOnlyFrom`       | string list          | No                           | The only origins, besides the application's own and `safety.allowOrigins`, that pages may load anything from. An empty list means the application alone. Without it pages load whatever they ask for. See [Safety](#safety).                                                                                                                                                                                                                                                                                                                                                   |
| `safety.config`             | string               | No                           | Path to URL-based safety rules JSON.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `safety.allow`              | list of strings      | No                           | Addresses that pass whatever their method: the `allow` rules of the safety JSON, written in the config itself.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `safety.block`              | list of strings      | No                           | Addresses that never pass, unless an `allow` rule names them too.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `safety.ignoreBlocked`      | list of strings      | No                           | Addresses nothing depends on, such as statistics the application collects itself. They are still blocked, but do not keep a flow from being confirmed. See [Safety](#safety).                                                                                                                                                                                                                                                                                                                                                                                                  |
| `restoreData`               | string               | No                           | A command that puts the data of the application back. It runs before every flow, every replay and every generated test. See [Restoring the data](#restoring-the-data).                                                                                                                                                                                                                                                                                                                                                                                                         |
| `uploads.dir`               | string               | No                           | Directory of files the agent may upload and generated tests reuse, relative to the config file. Defaults to `./agent-inputs/uploads` in the working directory. The CLI option `--uploads-dir` takes precedence and is relative to the working directory.                                                                                                                                                                                                                                                                                                                       |
| `accounts.<name>`           | object               | No                           | A further account of the application under test, with the same `email`/`password`/`loginUrl`/`storageState` fields as `auth`. The name is lowercase letters, digits and underscores, starting with a letter; `default` is reserved for `auth` and `nobody` for a run without a login.                                                                                                                                                                                                                                                                                          |
| `runs`                      | run list             | No                           | Independent persona runs. Every run needs a `name`; `persona`, `maxSteps`, `scope`, `expect`, and `account` override global values for that run. `account` names an entry under `accounts`, `default`, or `nobody` for a run that stays signed out; the run signs in as that whole account, never as a mix of it and the default one. Without it a run signs in as `default`, except for [`owen` and `logan`](personas.md#access), which start signed out. The per-run `email`/`password`/`storageState` of earlier versions are rejected: declare the login under `accounts`. |

## Response scenarios

Response scenarios (`responses.maxVariants`, `responses.maxFixtureBytes`) are optional derived flows, independent of which persona discovered the base flow. They apply whenever a verified flow observes a meaningful JSON response with business-state fields such as order status, inventory, totals, or a collection. The CLI flag and config field call this a "variant" (`--response-variant-max`, `responses.maxVariants`); "scenario" and "variant" refer to the same thing throughout this documentation.

```bash
--response-variant-max 5
```

The process is conservative:

```mermaid
flowchart TD
    A[Verified base flow] --> B[Capture eligible JSON of the application's origins]
    B --> C[LLM proposes patches to existing fields]
    C --> D[Replay each patched response]
    D --> E{Expectation observed and UI changed?}
    E -->|Yes| F[Derived confirmed flow and test]
    E -->|No| G[Skipped scenario with reason in report]
```

JSON is captured from the application's origin and the ones in `safety.allowOrigins`, so an API on a sibling origin can be varied once it is allowed; JSON from any other site is not. An application that talks to its server in another format, such as binary Protocol Buffers, has no scenarios. The planner does not invent response bodies, add fields, or use authentication responses. Repeated responses from the same method and URL are tracked by occurrence so the correct response in a sequence can be patched. A scenario replays the whole flow, its own checks included, so the planner is shown those checks and leaves the values they read unchanged.

## Environment variables

`${NAME}` is expanded in YAML string values; a name is letters, digits and `_`, in either case. An unset variable is an error, and so is anything else between the braces (`${my-var}`), so a misspelt reference never reaches the run as text. Write `$${NAME}` for the literal text `${NAME}`. Only string values are expanded: a number or a boolean (`maxSteps`) has to be written in the file. Secrets should not be committed to the config file. A config can read any variable of your environment and decides where Appwalk goes with it, so read one from somebody else before you run it. With `restoreData` it can also run any command on your computer.

`restoreData` is the one value Appwalk does not expand: the shell that runs the command reads the variables in it. So a password given as a variable stays out of the log and the generated tests.

```yaml
auth:
  email: ${APP_USERNAME}
  password: ${APP_PASSWORD}
```

## Signing in

Without `auth` Appwalk explores as a visitor who is not signed in. To test what is behind a login, choose by how people sign in to your application:

| How people sign in                                                                         | What to set                                                                                                                                     |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Username and password                                                                      | `email` and `password`. When the form is not on the page at `url`, add `loginUrl`                                                               |
| Google and other accounts (SSO), a code or a confirmation on a phone (MFA, 2FA), a CAPTCHA | `storageState`: you sign in once yourself and Appwalk uses that session. See [how to capture one](getting-started.md#3-run-a-first-exploration) |
| In a [chat](chat.md#signing-in): anything else you can tell the assistant, such as a code  | `{"signIn": true}`: the assistant signs in step by step                                                                                         |

### Where the login form is

Appwalk opens `url` and fills in the login form it finds there, in any language. If there is none, it looks for a link or a button named "log in" or "sign in". When yours is called something else, such as "My account" or "Přihlásit se", give the address of the page with the form:

```yaml
url: https://your-app.example/products
auth:
  email: ${APP_USERNAME}
  password: ${APP_PASSWORD}
  loginUrl: https://your-app.example/account/login
```

Appwalk then signs in at `loginUrl` and opens `url`, where every persona starts. `url` can be any page, such as the one feature you want to test. Personas that are not signed in go straight to `url`. The replay and the generated tests do the same.

Set `loginUrl` also when the start page has a form that asks only for an e-mail address, such as for a newsletter: without it, Appwalk can take that form for the first step of the login and send it.

### When the login lasts only as long as the page

Some applications keep the login only in the open page, in `sessionStorage` or in a variable of a script, so whoever opens the page again is signed out. Appwalk notices that when the second flow of a persona starts signed out, and from then on signs in for every flow and every replay. The generated tests sign in each time anyway. It means more logins: with two flows four instead of two for a persona, which a site that limits logins may refuse.

Where even opening another page ends the login, `url` cannot be reached signed in. The personas then start on the page the login leads to. Appwalk recognizes this by a password field, or a link or button named "log in" or "sign in". On a site where it is called something else, leave out `loginUrl` and give the address of the login page as `url`.

This needs an e-mail and a password. A stored session, or a sign-in step by step in a chat, cannot be repeated.

- `loginUrl` is a full address, and it can be on another domain. If the login only leads through another domain, allow that one in `safety.allowOrigins`. Like `url`, it is written to logs and generated tests, so it must not contain a password.
- It belongs to one account. Customers and administrators can each have their own:

  ```yaml
  accounts:
    admin:
      email: ${ADMIN_USERNAME}
      password: ${ADMIN_PASSWORD}
      loginUrl: https://your-app.example/admin
  ```

- A form that opens in a window over the page, with no address of its own, is found only through a link or a button named "log in" or "sign in". Otherwise use `storageState`, or `signIn` in a chat.
- An application that keeps the login only in the memory of the open page loses it when `url` opens. Such an application cannot be tested with `loginUrl`.

If it does not work, see [Troubleshooting](troubleshooting.md#the-login-form-is-not-found).

### A key in the address

Give an address with a key, such as a link to a preview, as it is: `https://your-app.example/?access=…`. There is nothing else to set. Appwalk recognizes the key by the name of its parameter and leaves its value out of the logs, the report and everything it sends to a model. The generated tests read it from `.secrets.json` beside them, or in CI from an environment variable with the name of the parameter, here `APPWALK_ADDRESS_ACCESS`.

Recognized are the usual names of secrets (`token`, `key`, `code`, `signature`, `password` and the like) and of what lets a visitor in (`access`, `invite`, `share`, `bypass`, `pass`), also as a part of a longer name such as `x-vercel-protection-bypass`. A key under another name, or in the path (`/invite/…`), is written out like the rest of the address.

Every generated test opens this address first and then the page its flow starts on, as the run did. So it also has what the application stores at the first visit, such as the cookie it gives for the key.

## Restoring the data

The browser is clean for every flow, but the application keeps what was saved. A flow that buys the last lamp cannot be repeated, because the lamp is sold, so it stays unconfirmed and gets no test. If you have a command that puts your test data back, name it:

```yaml
restoreData: npm run restore-data
```

It can be anything that runs in a terminal. Appwalk runs it in the folder of the config file before every flow, so each one starts from the same data:

```text
Exploring:  restore, flow 1, restore, flow 2
Replay:     restore, flow 1, restore, flow 2
Tests:      restore, test 1, restore, test 2
```

What the command has to do:

- **Finish within 60 seconds**, and only when the application is ready again. A server it starts again may go on running.
- **End with an error when it fails.** If it fails before a flow, the exploration of that persona ends. If it fails before a replay, that flow stays unconfirmed. Both say that the data could not be restored, so it does not look like a problem of the application.
- **Keep the session, if you sign in with `storageState`.** With an e-mail and a password Appwalk signs in again after every restore, so there the command may end all sessions.

What else to know:

- **Use it only with test data.** The command does whatever it says, also to a real database. `safety` has no say in it.
- Personas go one after another, because they share the data. `maxConcurrentPersonas` above 1 is refused.
- Run the generated tests with `--workers=1`, for the same reason. They contain the command and the path to its folder, so they need the project around them. [`generate`](commands.md#generate) and [`check`](commands.md#check) take the command from `--config`, because a walk does not store it.
- What the last flow or test did stays in the application.
- An expectation such as "the order is there exactly once" is reliable only when the data is restored. Otherwise the check can find the order of an earlier flow, although this flow ordered nothing.
- Appwalk shows the command before it runs it, hides the passwords it knows in its output, and does not give it the key of the AI provider. Nothing from a page or from the AI gets into it.
- It works only on the command line, not [in a chat](chat.md#settings), where an assistant writes the settings.

## Multi-person coverage

Runs execute sequentially by default; set `maxConcurrentPersonas` above 1 (or pass `--max-concurrent-personas`) to run that many at once instead. Each run gets a fresh browser session and its own LLM conversation regardless of concurrency; one persona's context is never sent to another. The output is aggregated into one execution report and one discovery bundle, while each run remains identifiable by its run ID and persona.

The action budget is per run. For three runs with `maxSteps` values of 18, 17, and 15, the total possible browser actions are 50. Provider requests still depend on how many decisions each run needs and how much context the selected provider resends or caches.

### Rate limits and concurrency

Running personas concurrently does not raise the account's real provider rate limit — that limit is tied to the API key/project, not to Appwalk's process or how many personas run at once. What concurrency buys instead is overlap: while one persona's browser is navigating or waiting for an element, another persona's LLM request can be in flight, so the same request/token budget gets used with fewer idle gaps. A shared rate-limit ledger (in-process) reserves budget before each provider request and makes a concurrent request that would exceed it wait (for up to 60 seconds) for the window to reset, so turning `maxConcurrentPersonas` up changes how much local CPU/memory (one Chromium instance per concurrent persona) you spend, not how much provider quota is available. Start low (2-3) and watch for rate-limit waits in `--verbose`/`--debug` output before going higher.

### Shared login credentials

Runs that sign in as the same account (the same `accounts` entry, or the default `auth`) never run at the same time, whatever `maxConcurrentPersonas` says. They would share everything the application keeps for that account (a cart, drafts, settings, its sessions, where a new login often ends the account's other sessions), so one run's actions would change what another explores and replays. They run one after the other while runs with other accounts, or without a sign-in, fill the free slots, and the log names the runs that wait.

To run personas side by side, declare the accounts once under `accounts` and name one in each run with `account` (see [Fields](#fields)); a run signs in as that whole account, it doesn't merge with the default one. Each account can be a login (`email`/`password`, with its own `loginUrl` where needed) or a `storageState` (see [Signing in](#signing-in)). Which values of a stored session Appwalk treats as secrets is described under [Data handling](reports.md#data-handling).

The generated tests sign in as the account their flow was explored under. See [Reports and artifacts](reports.md#which-file-to-open) for how a suite with several accounts is laid out, and [Commands](commands.md#generate) for how `generate` is given the accounts again.

## Safety

URL rules go into the config as `safety.allow`, `safety.block` and `safety.ignoreBlocked`, or into a JSON file of this shape. When both are given, all of the rules apply:

```json
{
  "allow": ["https://your-app.example/api/health"],
  "block": ["https://your-app.example/api/admin/**"],
  "ignoreBlocked": ["https://your-app.example/visits"]
}
```

A rule is a pattern for the whole address, written with its scheme and host (`https://your-app.example/...`). `*` stands for any text inside one path segment and `**` for any text at all; every other character stands for itself, a `?` included. The address is compared without its fragment, both without its query string and with it: a rule matches when either form fits. So `https://your-app.example/**/logout` also covers `/account/logout?next=/`, `https://your-app.example/delete?id=*` covers `/delete?id=5` and nothing else, and `**action=delete**` covers `/api/items?action=delete`. Letter case and a trailing slash matter.

URL `allow` rules take precedence over URL `block` rules and method blocking. Without `allowDestructive`, a request passes only when its method is `GET`, `HEAD`, `OPTIONS` or `QUERY` (RFC 10008, a read that carries its criteria in the body); every other method is blocked, including ones no list could name (`MOVE`, `PURGE`, a method an application made up). There is no list to configure: to let one address through (a search that uses `POST`, say) give it a URL `allow` rule, and to let everything through set `allowDestructive`. `blockMethods` and `--block-methods` were removed. A write to another site (analytics, an error tracker) is stopped like any other, but only writes to the application's origins count against coverage and keep a replay from being confirmed, so a site that reports its visits elsewhere needs no rule for it. What a URL `block` rule stops always counts, wherever it was going.

Some applications collect statistics on their own address, and Appwalk cannot tell those from data that should have been saved. A flow that came to the same result in the replay, with only such requests stopped, is therefore reported as [Repeated, not all sent](reports.md#flow-states) with the addresses, and gets no test. When something should have been saved, let the address through with an `allow` rule on a test copy of the application. When nothing depends on an address, name it in `safety.ignoreBlocked`: it lets nothing through, but what it covers no longer counts, so the flow can be confirmed. Do not name an address that saves something, because a flow that only looks as if it saved would then be confirmed.

Some applications send whatever a user does to one address with one method, also what only reads: one that renders its components on the server (Laravel Livewire, for example), and often one with a GraphQL API. The rules cannot tell reading from writing there. Without `allowDestructive` nearly everything is stopped, and an `allow` rule for that address lets everything through, deleting included. Test such an application on a copy with made-up data and `allowDestructive`. When three different actions are stopped at one address without the page moving, and the application answered fewer actions than that, the run says so, in the terminal or to the assistant of a chat, and the persona spends its remaining actions on what can be judged without the server. The report says it too. An application whose pages show a message of their own when a request fails is not recognized this way, but what was not tried is still listed.

The rules hold from the first page on. Only while Appwalk signs in with a user name and a password is nothing stopped but what a page sends as it is left, the page that the sign-in leads to included, because the sign-in itself has to send something.

A URL rule is applied to the URL a request is made to. In the browser that is the first URL of a redirect chain: a redirect from an allowed URL to a blocked one is not stopped (Playwright runs its route handler once per chain), and the run reports it instead (see [Reports and artifacts](reports.md#redirects-past-a-block-rule)). `apiRequest` follows redirects itself and checks every address, against these rules and the allowed origins below.

A WebSocket connection is a `GET` to its `ws://` or `wss://` address, so the URL rules apply to it: a connection to an address under a `block` rule is refused before it opens. What is sent over a connection that is allowed is not covered. A WebSocket message has no method, so Appwalk cannot tell one that reads from one that changes data, and blocking them all would stop applications that run on WebSockets from working at all. An application that writes over a WebSocket is therefore writable in the default safe mode; to keep a run away from it, block its WebSocket address with a URL rule. Unless `allowDestructive` is set, the run warns once for each WebSocket address it let through.

Separately from those rules, the URLs the agent chooses itself with `navigate` and `apiRequest` are limited to the application's own origin and the origins listed in `safety.allowOrigins` (`--allow-origin`, repeatable, on the command line). A request to any other origin is refused before it is sent, and the agent sees why. Only chosen URLs are covered: whatever the page itself links to, redirects to or loads (single sign-on, payment pages, CDNs) is not restricted. The generated tests apply the same rule to the steps they replay, so `generate` needs the same origins again (`--allow-origin`, or `safety.allowOrigins` in a `--config` file); a flow with a step outside them is left out of the suite with a warning that names the origin. An application whose API runs on a sibling origin, such as `api.example.com` next to `app.example.com`, needs that origin allowed.

`safety.loadOnlyFrom` limits what the pages themselves load. With it the browser contacts only the application's origin, the ones in `allowOrigins` and the ones it names, from the first page on, the sign-in included; a URL `allow` rule still lets a single address through. Everything else (statistics, adverts, fonts, a CDN) is left out. That does not count against coverage and does not keep a replay from being confirmed, because the replay leaves out the same. A link that was to open another site does count, as its flow could not go on. The agent is told what was left out, and the report lists the sites. Name the origins that hold the application's styles and scripts: without them its pages may look or behave differently, and a problem found there may come only from that. Name the sign-in page too when it is on another origin. The limit has the same gap as the URL rules: a redirect to another site is reported, not stopped. The generated tests do not apply it.

Links and redirects can still lead to a page of another site. There the agent may look around and click, but it does not type or upload anything, unless that origin is in `safety.allowOrigins`. The same holds for the login: Appwalk enters it only on the site of the application, on the site of `loginUrl`, and on allowed origins, and otherwise stops and names the address. A site is a domain with all its subdomains, so `login.example.com` and `app.example.com` are one; under a shared host such as `vercel.app` or `github.io`, each name is a site of its own. The address of the page decides, so a payment form embedded in a page of the application can be filled in. The errors of a page of another site are not counted as the application's either; if the page belongs to the application, allow its origin. A generated test checks the same before it signs in: the places are in its call of `loginWithConfiguredCredentials`.

What a page sends while it is being left follows the rules too, and the report lists what was stopped; it cannot do so when the tab closes or goes to another site for good. While any rule applies, pages do not get shared workers (`SharedWorker`), whose requests cannot be checked. The rules are made for applications as they are. A site that deliberately sets out to get round them still can, so do not rely on them there.

Keep the safety policy global to the execution. Do not loosen it in only one persona run unless that is an intentional, reviewed test setup.
