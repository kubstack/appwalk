# Getting started

This guide takes a new user with nothing installed to a generated Playwright test.

No API key? Use Appwalk [in a Claude or ChatGPT chat](chat.md) with your subscription.

## Before you start

Use Appwalk only on applications you own or have permission to test. By default it stops requests that would change data, but with `safety.allow` or `--allow-destructive` it can create, change and delete things for real. Some personas also try what a site should refuse, such as opening the records of another user or pages behind a login.

What Appwalk reads in the application goes to the AI provider you choose. See [Where your data goes](reports.md#where-your-data-goes).

## 1. Install

```bash
npx -p @kubstack/appwalk -- playwright install chromium
```

The command above installs Chromium, the default engine. `--browser firefox` or `--browser webkit` (see [Commands and options](commands.md)) needs its own `npx -p @kubstack/appwalk -- playwright install firefox`/`webkit` first.

Use `-p @kubstack/appwalk --` rather than a bare `npx playwright install`: it resolves the Playwright CLI to the exact version Appwalk depends on, so the downloaded browser build matches what Appwalk actually launches at runtime. A bare `npx playwright install` can resolve a different (often newer) Playwright version and download a browser build Appwalk doesn't recognize, so it would still say that the browser is not installed.

Appwalk itself needs no separate install step; `npx @kubstack/appwalk` fetches and runs it on demand:

```bash
npx @kubstack/appwalk <command> ...
```

## 2. Choose a provider

Set only the credential required by the provider you use. Hosted providers use different variable names; Ollama does not need a key:

| Provider    | Environment variable | Local endpoint           |
| ----------- | -------------------- | ------------------------ |
| `openai`    | `OPENAI_API_KEY`     | Hosted API               |
| `anthropic` | `ANTHROPIC_API_KEY`  | Hosted API               |
| `gemini`    | `GEMINI_API_KEY`     | Hosted API               |
| `grok`      | `XAI_API_KEY`        | Hosted API               |
| `ollama`    | None                 | `http://localhost:11434` |

The key can also be written in a `.env` file in the folder you run Appwalk from (see `.env.example`). Only these four variables are read from that file; anything else in it, such as a provider base URL, is ignored, so a `.env` that came with someone else's project cannot send your key elsewhere. A variable already set in your shell takes precedence over the file.

The selected hosted provider key must be present before the browser run starts. Ollama does not require a key, but the local service and selected model must be available. If Ollama listens somewhere else, set `OLLAMA_HOST` in the shell, the same variable Ollama itself reads (`192.168.1.5:11434` or a full URL). A turn that Ollama does not answer within five minutes ends the request.

Then provide both provider and model on the command line or in an explicitly passed config file. There is no implicit provider or model selection.

## 3. Run a first exploration

```bash
PROVIDER="your-provider"  # openai, anthropic, gemini, grok, or ollama
MODEL="your-model"
npx @kubstack/appwalk run https://your-app.example \
  --provider "$PROVIDER" \
  --model "$MODEL" \
  --persona mia \
  --max-steps 25
```

The action budget is per persona run. A run can discover several flows, but a flow is only generated after it passes replay verification. The default safety policy blocks state-changing HTTP methods.

If the application is public, omit `--email` and `--password`. If it has authentication, choose one of these approaches:

```bash
# Credential login, when the application asks for a username and a password, on one page or one after the other.
npx @kubstack/appwalk run https://your-app.example \
  --email "$APP_USERNAME" \
  --password "$APP_PASSWORD" \
  --provider "$PROVIDER" --model "$MODEL" --persona mia

# The same, when the login form is on a page of its own that Appwalk does not find.
npx @kubstack/appwalk run https://your-app.example \
  --email "$APP_USERNAME" \
  --password "$APP_PASSWORD" \
  --login-url https://your-app.example/account/login \
  --provider "$PROVIDER" --model "$MODEL" --persona mia

# Reuse a browser storage state captured separately.
npx @kubstack/appwalk run https://your-app.example \
  --storage-state ./auth/storage-state.json \
  --provider "$PROVIDER" --model "$MODEL" --persona mia
```

Appwalk finds the form by itself when it is on the start page, or behind a link or a button named "log in" or "sign in". In any other case, such as an application in another language, add `--login-url`. It only says where to sign in: the personas still start at the address of the run. [Signing in](configuration.md#signing-in) explains all the ways and which one to choose.

Use `--storage-state` for SSO, MFA, CAPTCHA, or login flows that cannot be completed by a simple credential form. To capture one, sign in by yourself in a window that Playwright opens, and close it when you are signed in:

```bash
npx -y -p @kubstack/appwalk playwright open --channel=chrome \
  --save-storage=./auth/storage-state.json https://your-app.example
```

Without Chrome installed, leave out `--channel=chrome` and run `npx -y -p @kubstack/appwalk playwright install chromium` first. The file signs in anyone who has it until the session expires, so keep it out of the repository.

If you pass both a storage state and credentials, the storage state is used, the credentials are ignored (Appwalk says so), and the generated suite contains no login helper or credentials file.

## 4. Read the result

The CLI prints the execution directory, for example:

```text
appwalk-output/
  2026-08-27T09-42-18-291Z-8e2c4d91/
```

Open `report.html` first. It is the human-facing result. The same directory contains machine-readable JSON, raw evidence, the discovery manifest, and, when applicable, the generated tests: `working.spec.ts` and `broken.spec.ts`.

## 5. Run generated tests

Generated tests use `playwright/test`, the test runner bundled with the `playwright` package, and are independent tests, one per confirmed flow. Running a generated spec needs a local `playwright` install reachable from that directory (a global `npm install -g`/`npx` install does not satisfy `import` resolution). If the target directory has no Node project yet:

```bash
npm init -y
npm install -D playwright
```

The tests are in two files. Those in `working.spec.ts` check what worked, so they should pass:

```bash
npx playwright test ./appwalk-output/<execution-id>/working.spec.ts
```

Those in `broken.spec.ts` check the problems Appwalk saw. Each fails until its problem is fixed, so run them after a fix:

```bash
npx playwright test ./appwalk-output/<execution-id>/broken.spec.ts
```

A file is there only when it has a test. To run both at once, name the folder and add `--workers=1`: Playwright runs files side by side otherwise, and their tests could change the same data at the same time. With [`restoreData`](configuration.md#restoring-the-data) add it always.

The tests run with your Playwright config. If a part of your application needs a permission of the browser, such as the location, allow it there with `permissions` and `geolocation`. The tests only add writing to the clipboard in Chromium, so that copy buttons work.

The generated suite always includes a sibling `consent.ts` helper that dismisses a known consent-management-platform banner (Didomi, OneTrust, Cookiebot, and a few others) right after navigating, the same way Appwalk itself does during exploration and replay — it carries no secrets, so unlike the files below it is ordinary generated source, not something to git-ignore. It may also include a sibling `auth.ts` helper and a local `.secrets.json` file for credential login or a [key in the address](configuration.md#a-key-in-the-address), a local `.storage-state.<account>.json` copy for each account that uses `--storage-state`, captured response fixtures, and an `uploads/` folder with copies of any files the tests upload (taken from `./agent-inputs/uploads` or `--uploads-dir`). These files make the suite runnable immediately and must not be committed: a `.gitignore` written beside them keeps them out of git. It is only in that folder, so when you move the files without it, add `.secrets.json` and `.storage-state*.json` to yours. In CI, use fresh credentials or an explicit storage state instead; without `.secrets.json`, the generated login helper reads `APPWALK_<ACCOUNT>_USERNAME` and `APPWALK_<ACCOUNT>_PASSWORD` from the environment (the default account is `APPWALK_DEFAULT_USERNAME` and `APPWALK_DEFAULT_PASSWORD`), and so does any test step that refers to the login account; a key in the address comes from `APPWALK_ADDRESS_<PARAMETER>`. Treat the generated files as source code: review them and place them in the appropriate test project. They run in CommonJS and ES module projects alike. Keep them in one folder: a test looks for its login, session, responses and uploads next to itself.

To see everything that changed since the walk at once, without running the tests, use `check`. It says which problems are gone, which are still there and what stopped working, also [at another address](reports.md#with-a-pull-request):

```bash
npx @kubstack/appwalk check ./appwalk-output/<execution-id>
```

## 6. Use a focused exploration

When you know the area you want to inspect, add a scope:

```bash
npx @kubstack/appwalk run https://your-app.example \
  --provider "$PROVIDER" --model "$MODEL" \
  --persona mia --max-steps 25 \
  --scope "Explore account settings and changing the notification preference" \
  --expect "The saved notification preference is visible after returning to the settings page"
```

An expectation describes a user-visible condition inside the scope. `--expect` requires `--scope`, and the flag can be repeated. Write exact results where you know them ("a single filer with an income of $15,000 gets a credit of $347"): a page that calculates wrong gives no other sign, and a failed check of your expectation, repeated by replay, makes the problem the persona reports a confirmed one.

## First-run checklist

| Check                                       | Why it matters                                                                                              |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Use a disposable or staging target          | Exploration can navigate widely, and `--allow-destructive` can permit mutations.                            |
| Set the provider and model explicitly       | They are required configuration, not hidden defaults.                                                       |
| Start with 15-25 steps                      | This keeps the first run understandable and controls provider usage.                                        |
| Leave destructive actions blocked initially | The default policy prevents common state changes.                                                           |
| Read `report.html` before generated code    | A generated test is an output of confirmed evidence, not a guarantee that every discovered flow was stable. |
