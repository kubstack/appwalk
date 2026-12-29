<div align="center">

<img src="https://raw.githubusercontent.com/kubstack/appwalk/main/docs/images/logo.svg" width="72" alt="">

# appwalk

### Let AI walk your app.<br>Find the bugs before your users do.

[![npm version](https://img.shields.io/npm/v/%40kubstack%2Fappwalk.svg)](https://www.npmjs.com/package/@kubstack/appwalk)
[![CI](https://github.com/kubstack/appwalk/actions/workflows/ci.yml/badge.svg)](https://github.com/kubstack/appwalk/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/npm/l/%40kubstack%2Fappwalk.svg)](https://github.com/kubstack/appwalk/blob/main/LICENSE)

[Website](https://appwalk.dev) &nbsp;&nbsp;&nbsp; [Get started](#get-started) &nbsp;&nbsp;&nbsp; [Documentation](https://github.com/kubstack/appwalk/tree/main/docs)

<img src="https://raw.githubusercontent.com/kubstack/appwalk/main/docs/images/iris.gif" width="900" alt="The persona iris is signed in to a travel app, changes the booking number in the address, and sees another traveller's booking. Appwalk repeats the steps in a clean browser and reports a confirmed problem.">

</div>

appwalk sends AI personas through your web app like real users. It reports the problems they find, with the steps to repeat them, and turns the journeys that hold up into plain Playwright tests.

## Get started

**In Claude or ChatGPT**, without an API key. Just send:

```text
Test https://your-app.example with the npm package @kubstack/appwalk.
Start by running: npx -y @kubstack/appwalk chat
```

At the end you get the problems it found, with the steps to repeat them, and the whole report as an HTML file. If the file is missing, ask for it.

**In your terminal**, with OpenAI, Anthropic, Gemini, Grok or Ollama:

```bash
npx -p @kubstack/appwalk -- playwright install chromium

export OPENAI_API_KEY="..."
npx @kubstack/appwalk run https://your-app.example \
  --provider openai --model your-model --persona noah
```

Test only apps you own or have permission to test. Appwalk has no telemetry: what it reads in your app goes to the AI you chose, and [nothing comes to us](https://github.com/kubstack/appwalk/blob/main/docs/reports.md#where-your-data-goes).

## 29 personas, each looking for something else

<a href="https://github.com/kubstack/appwalk/blob/main/docs/personas.md"><img src="https://raw.githubusercontent.com/kubstack/appwalk/main/docs/images/personas.png" width="900" alt="The 29 personas, among them noah the Newcomer, mia the Mobile Baseline, kai the Keyboard-only, freddie the Form Breaker, iris the ID Swapper and riley the Rusher."></a>

## Put it in a config

Pick the personas, tell each one where to look and what should be true:

```yaml
# appwalk.config.yaml
version: 1
url: https://your-app.example
provider: openai
model: your-model

runs:
  - name: First visit
    persona: noah
    scope: Find a product and put it in the cart
    expect:
      - The cart shows the chosen product
  - name: On a phone
    persona: mia
  - name: Broken forms
    persona: freddie
    scope: The contact form
```

```bash
npx @kubstack/appwalk run --config ./appwalk.config.yaml
```

Logins, safety rules and everything else are in [Configuration](https://github.com/kubstack/appwalk/blob/main/docs/configuration.md).

## What a run leaves behind

<img src="https://raw.githubusercontent.com/kubstack/appwalk/main/docs/images/report.png" width="900" alt="An Appwalk report: one confirmed problem, a booking that another user can open, and one problem to check by hand, a fare held twice after a double click.">

A report to read, and Playwright tests that run without AI.

## Documentation

- [Getting started](https://github.com/kubstack/appwalk/blob/main/docs/getting-started.md)
- [Using it in a chat](https://github.com/kubstack/appwalk/blob/main/docs/chat.md)
- [Personas](https://github.com/kubstack/appwalk/blob/main/docs/personas.md)
- [Commands](https://github.com/kubstack/appwalk/blob/main/docs/commands.md)
- [Configuration](https://github.com/kubstack/appwalk/blob/main/docs/configuration.md)
- [Troubleshooting](https://github.com/kubstack/appwalk/blob/main/docs/troubleshooting.md)

## Contributing

Found a bug or have an idea? [Open an issue](https://github.com/kubstack/appwalk/issues). To change the code, start with the [contributing guide](https://github.com/kubstack/appwalk/blob/main/.github/CONTRIBUTING.md).
