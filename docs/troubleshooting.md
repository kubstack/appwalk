# Troubleshooting

## `The chromium browser that Appwalk needs is not installed`

Up to version 0.11.0 the message is `browserType.launch: Executable doesn't exist at ...`. Either no browser was installed yet, or the installed browser build doesn't match the Playwright version Appwalk depends on. The second usually happens when the browser was installed with a bare `npx playwright install`, which can resolve a different (often newer) Playwright version than the one bundled with Appwalk. Install it using Appwalk's own resolved Playwright version instead:

```bash
npx -p @kubstack/appwalk -- playwright install chromium
```

See [Getting started](getting-started.md#1-install) for why `-p @kubstack/appwalk --` matters here.

## `Cannot find module 'playwright/test'` when running a generated spec

A global or `npx`-run install of Appwalk (or Playwright) does not make `playwright/test` resolvable by `import`/`require` from an arbitrary directory; Node only resolves a bare specifier through a `node_modules` folder that is an ancestor of the file doing the importing. Install `playwright` locally in the directory tree where the generated spec lives:

```bash
npm init -y
npm install -D playwright
```

## `Missing provider` or `Missing model`

Provider and model are mandatory. Pass them directly or define both in a config file that is explicitly supplied with `--config`.

```bash
PROVIDER="your-provider"
MODEL="your-model"
npx @kubstack/appwalk run https://your-app.example \
  --provider "$PROVIDER" --model "$MODEL"
```

## Missing provider API key

The selected hosted provider key is not present in the environment. Set the variable matching the selected provider before starting the run. Do not put the raw key in YAML committed to source control.

## `Exploration stopped early by an error`

The exploration hit a failure part-way through, most often a provider error (overload, rate limit, a dropped connection). A page that crashes or freezes and a browser that ends do not stop it, see [Faulty pages](reports.md#faulty-pages) and [When the browser was gone](reports.md#when-the-browser-was-gone). Flows that were already complete are not lost: they are still replay-verified and turned into tests, and the report shows the run's error and a stop reason of `error`. The process exit code is `2`. Run again to cover what the interrupted exploration did not reach; a smaller `--max-steps` or a provider with more headroom makes a repeat less likely to hit the same limit.

"The model reached the length limit of one answer" means that an answer was cut off before it said what to do next. Appwalk had already asked once more with four times the limit. A model that thinks less before it answers, or a different one, avoids it.

## `The application could not be opened`

The start page opened for no persona, so nothing was tested and there is no report. The lines below the message say why. Open the same address in a browser on the computer that runs Appwalk:

- **HTTP 502, 503 or 504**: the application is down, or a proxy or a gateway on the way does not reach it. A chat or a CI job often lets programs out only to addresses that were allowed.
- **`net::ERR_TUNNEL_CONNECTION_FAILED`**: a proxy did not let Appwalk through to the address.
- **`net::ERR_CONNECTION_REFUSED`**: nothing runs at the address.

## `No flows were ready for replay`

The agent may have spent the action budget without completing a flow, returned plain text instead of calling `flowComplete` (it is asked once more before a flow it is in is left out), ended a flow in which none of its actions succeeded (such a flow has nothing to verify and is never replayed), or encountered a broken/unreachable page. Read the report and use `--verbose` or `--debug` for the next run. Increasing `--max-steps` can help, but it also increases provider usage.

## A flow was discovered but replay was not confirmed

Discovery is probabilistic and replay is intentionally stricter. Common causes include:

- the target data changed between discovery and replay. Often the flow changed it itself: replay starts in a clean browser, but what was saved while exploring is still in the application, so a voucher is already used and a finished task cannot be finished again. When the pages show it, the report says that the data had probably already changed, with what the page said both times. Another run would end the same way, so check such a flow by hand, or let Appwalk [restore the data](configuration.md#restoring-the-data) before every flow. Records that a flow creates are not affected, because replay gives them new names and reads the numbers the application gives them, and neither is a button whose name only counts something ("Tasks (5)") or a check of a number that changes by the same amount each time;
- the application numbers its records, and the replayed page showed several new numbers without telling which one belongs to the record the flow created. The step's error lists them;
- the application was much slower than while exploring. A repeated step may take half as long again as it did then, but no longer than 30 seconds, so a flow that waits longer than that, such as for a very long upload, cannot be confirmed;
- a locator was ambiguous or depended on transient content;
- a preceding mutation was blocked by the safety guard. When the replay came to the same result all the same, the report says "Repeated, not all sent" and names what was stopped. When it should have saved something, [let the address through](#a-mutation-is-blocked) on a test copy; for statistics the application collects itself, see [`safety.ignoreBlocked`](configuration.md#safety);
- the agent exhausted its budget in the middle of a journey;
- login state or a required browser storage value was not available;
- the clean session could not sign in ("The clean session for the replay could not be started"). Appwalk waits up to 15 seconds for the login form to appear after the page has loaded; the other flows are replayed anyway;
- the command in [`restoreData`](configuration.md#restoring-the-data) failed or took longer than 60 seconds ("The data could not be restored before the replay"). The error has the end of its output;
- the flow relied on something another flow left behind. Every flow starts from the browser as it was right after login, not from where the previous flow ended, so a flow that needs, for example, an item added by an earlier flow cannot be reproduced and is reported as needs review.

An unconfirmed flow is not generated by default. Use the exact failure step in `report.html` and `evidence.jsonl` to decide whether the target, authentication, safety policy, or exploration scope needs adjustment.

## Flows after the first always land on the login page

Every flow after the first starts from a saved copy of the browser's storage taken right after login. It holds cookies, `localStorage`, and IndexedDB, but not `sessionStorage` or tokens kept only in page memory. With an e-mail and a password Appwalk notices this and [signs in for every flow](configuration.md#when-the-login-lasts-only-as-long-as-the-page). A stored session cannot be renewed, so only the first flow can start signed in, or none. Use a login with a password there, or one that persists in cookies or `localStorage` for the target environment.

## A generated test is `test.fixme`

The comment above the test says which of two reasons it is.

**A hidden value.** The flow used a value Appwalk had to redact and cannot store, for example text typed into a field that looks like a password. The flow was replay-verified and is kept in the suite, skipped, with a comment; the CLI lists it. Replace every `[REDACTED]` in that test (written `%5BREDACTED%5D` inside an address) with the real value and change `test.fixme` to `test`. The login username and password are not affected: steps that use them are generated as references to `.secrets.json`.

**A record number.** The application gave the record of the flow a number, a later step uses it, and no message, address or name on the page tells the new record from others. The replay could tell it because it knew every number it had seen, but the test does not. Find the record in the test in some other way, for example as the first row of the list, then change `test.fixme` to `test`.

## `generate` says the flows refer to the login credentials

A step in the stored evidence typed or checked the login username or password, so the generated test needs them to run. Pass `--email` and `--password` for that account when generating (or have `APPWALK_<ACCOUNT>_USERNAME` and `APPWALK_<ACCOUNT>_PASSWORD` set when you run the suite, for example `APPWALK_DEFAULT_USERNAME` for the default account).

## The login form is not found

Appwalk says "Login form not found" or "The site did not ask for a password after the username" and the persona ends before its first step. The form is not on the start page, and nothing there is named "log in" or "sign in"; or Appwalk filled in another form that asks for an e-mail address, such as for a newsletter.

Open the login page in your browser, copy its address, and add it as `--login-url` or as `loginUrl` beside `email` and `password` in the config. In a chat, give the address to the assistant. The personas still start at the address of the run. If the login has no address of its own, or it still does not work, see [Signing in](configuration.md#signing-in) for the other ways.

## The login leads to another site

Appwalk says that a page is at another site than the application, so nothing was entered. It does not give the login, or anything else, to a site you did not name. If the address in the message is the one your application signs in at, allow it with `--allow-origin <address>`, or with `safety.allowOrigins` in the config. A generated test says the same; add the address to the list in its call of `loginWithConfiguredCredentials`, or generate the tests again with the origin allowed.

## Login is not available

Do not pass dummy credentials to a public application. Omit `--email` and `--password` for anonymous exploration. A login form is filled in whether it asks for the username and the password together or one after the other. For SSO, MFA, CAPTCHA, a code by e-mail, or another login, [capture a Playwright storage state](getting-started.md#3-run-a-first-exploration) and pass `--storage-state`.

## The site answered the login with a refusal

The site showed no password field any more, but did not sign in either, as it does after too many logins in a short time. Every persona signs in, and so does the replay of its first flow, so a site that allows only a few logins a minute can turn some of them away. Generated tests sign in as often as the walk did for their flows: once for every persona, and again after a flow that signed out. A test also signs in by itself when the session has ended, and when a test before it failed. Tests generated from a walk of an older version sign in every time. Appwalk waits a minute and tries once more; a generated test fails with this message instead of going on signed out. Allow more logins in the test environment, or [capture a storage state](getting-started.md#3-run-a-first-exploration), which needs no login at all.

A site whose login page shows the form also to those who are signed in, and which answers the login without leading to another page, looks the same. Use a storage state there too.

## The login outcome could not be verified

The login form is gone, but the page is still at an address with `login` in it, 10 seconds after the application answered. Appwalk cannot tell whether that is an application that stays there when somebody is signed in, one that is still loading, or a refusal. If the application keeps this address on purpose, [capture a storage state](getting-started.md#3-run-a-first-exploration). If it only needs longer, look at why the test environment is that slow.

## A mutation is blocked

This is the default safety behavior for `POST`, `DELETE`, `PUT`, and `PATCH`. First decide whether the mutation is required for the test. If it is, use a disposable environment and explicitly choose either:

```bash
--allow-destructive
```

or an allow rule for the addresses the report names, `safety.allow` in the config. Remember that an allow rule can override the block for its matching URL. When the report says that the application seems to send almost everything to one address, such a rule lets everything through too: use a test copy and `--allow-destructive`.

## The report says a request reached a blocked URL through a redirect

A block rule only covers the first URL of a redirect chain in the browser, so a redirect from an allowed URL to a blocked one was followed. Appwalk reports it but cannot stop it. Look at the listed URL and what it does on the target; to keep the exploration away from it, avoid the link that leads there (a narrower scope or a persona that does not follow it) or run against an environment where the request is harmless.

## A request is outside the allowed origins

`navigate` and `apiRequest` may only reach the application's own origin and the origins you allowed. The agent sees the refusal and the step fails; during `generate`, a flow with such a step is left out of the suite and the warning names the origin. If the origin belongs to the application (an API on a sibling domain, say), allow it, for the run and again for `generate`:

```bash
--allow-origin https://api.example.com
```

or `safety.allowOrigins` in the config. An origin is a scheme and host, plus a port when it is not the default, with no path.

## Rate limiting

Rate limits are provider and organization limits, not per browser session. Multiple persona runs do not receive isolated provider quotas. Runs execute sequentially by default; raising `--max-concurrent-personas`/`maxConcurrentPersonas` does not raise the real provider limit either, since a shared in-process rate-limit ledger makes a concurrent request wait (for up to 60 seconds) until the window has room for it. See [Multi-person coverage](configuration.md#multi-person-coverage).

Use a smaller action budget, avoid screenshots unless the selected model benefits from vision, keep response-variant exploration disabled until the base run is useful, and enable `--debug` to inspect provider request and rate-limit metadata. A repeated request cannot make a token window larger; a request that the provider rejects with a rate-limit error (429) is retried twice, after the delay the provider names (`retry-after`, its reset headers, or for Gemini the delay in the error), and the failure is reported if the third attempt is rejected too.

## `--screenshots` does not improve results

Screenshots are sent only where the provider integration supports them, and a text-only local Ollama model cannot use visual input meaningfully. Screenshots also increase request size. Compare a short run with and without the flag before enabling it for a large coverage matrix. The pictures of the problems in the report do not depend on the model.

## `generate` says the discovery used login

Generation needs an explicit authentication setup for every account a run signed in as. Appwalk does not reuse auth tokens from discovery artifacts, so pass the original credentials (with the same `--login-url`, if the run had one) or a storage state. The error names the run and the account. A named account is declared under `accounts` in a config passed with `--config`; the default account takes the options below (or `auth` in the config):

```bash
npx @kubstack/appwalk generate ./appwalk-output/<execution-id> \
  --email "$APP_USERNAME" --password "$APP_PASSWORD"
```

For SSO or MFA:

```bash
npx @kubstack/appwalk generate ./appwalk-output/<execution-id> \
  --storage-state ./auth/storage-state.json
```

## Generated tests fail in a different environment

Generated tests preserve the discovered action sequence and may contain response fixtures. They do not provision your application, seed data, or replace the environment configuration of your Playwright project. Review URLs, credentials, storage state, fixture assumptions, and destructive-action behavior before moving them to CI.

An upload of a file with letters such as `ů` or `é` in its name needs a UTF-8 locale on Linux. Without one, as in many containers, the browser chooses no file and reports no error. Appwalk starts its own browser with one; for the generated tests set `LANG=C.UTF-8` in the environment that runs them.
