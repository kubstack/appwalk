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

Built your app with AI? AI personas use it like real people and show you what's broken, with steps your AI can follow to fix it.

## Get started

**In Claude or ChatGPT**, with your subscription, without an API key. Nothing to install, just send this in a new chat:

```text
Test https://your-app.example with the npm package @kubstack/appwalk.
Start by running: npx -y @kubstack/appwalk chat
```

Only one part? Add it to the message, such as "Test only the checkout. The total should include shipping." If the report file is missing at the end, ask for it.

**Testing more often? Add the plugin**, once. Then just ask in your own words, such as "Find bugs on https://your-app.example".

- **Claude:** open [Plugins](https://claude.ai/customize/plugins), choose **Add > Add marketplace > Add from a repository**, enter `kubstack/appwalk` as the URL and click **Sync**. Then open Appwalk in the list and click **Add** once more. To get new versions by themselves, turn on **Sync automatically** for the marketplace. In Claude Code, run `/plugin install appwalk --marketplace kubstack/appwalk`.
- **ChatGPT:** on a computer, download `appwalk-plugin.zip` under Assets of the [latest release](https://github.com/kubstack/appwalk/releases/latest). Open [Plugins](https://chatgpt.com/plugins), choose **Add > Upload plugin archive**, select the zip, click **Add plugin** and connect it. It isn't in ChatGPT's own directory, so it doesn't update by itself: for a new version, download and upload it again.

Test only apps you own or have permission to test. Appwalk has no telemetry: what it reads in your app goes to the AI you chose, and [nothing comes to us](https://github.com/kubstack/appwalk/blob/main/docs/reports.md#where-your-data-goes).

## What you get

<img src="https://raw.githubusercontent.com/kubstack/appwalk/main/docs/images/report.png" width="900" alt="An Appwalk report: two confirmed problems, a booking that another user can open and a fare held twice after a double click.">

A report with what's broken and the exact steps to repeat it. Appwalk repeats each problem in a clean browser without AI, and keeps the confirmed ones apart from those to check.

Paste the steps to the AI that builds your app, such as Lovable, Cursor or Claude, and ask for a fix. In Claude Code, Appwalk can also test your app on `localhost`, right next to its code.

## 31 personas, each looking for something else

<a href="https://github.com/kubstack/appwalk/blob/main/docs/personas.md"><img src="https://raw.githubusercontent.com/kubstack/appwalk/main/docs/images/personas.png" width="900" alt="The 31 personas, among them noah the Newcomer, mia the Mobile Baseline, kai the Keyboard-only, freddie the Form Breaker, iris the ID Swapper and riley the Rusher."></a>

## For developers

Run it in your terminal, with Node 24 and OpenAI, Anthropic, Gemini, Grok or Ollama:

```bash
npx -p @kubstack/appwalk -- playwright install chromium

export OPENAI_API_KEY="..."
npx @kubstack/appwalk run https://your-app.example \
  --provider openai --model your-model --persona noah
```

What holds up in the replay becomes plain Playwright tests that run without AI, and `report.json` is there for [your CI](https://github.com/kubstack/appwalk/blob/main/docs/reports.md#ci-pattern).

Put it in a config: pick the personas, tell each one where to look and what should be true:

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

After a fix, see which problems are gone and whether anything else broke, also on the preview of a pull request. No AI is asked:

```bash
npx @kubstack/appwalk check ./appwalk-output/<execution-id> --url https://preview.your-app.example
```

Logins, safety rules and everything else are in [Configuration](https://github.com/kubstack/appwalk/blob/main/docs/configuration.md).

## Documentation

- [Getting started](https://github.com/kubstack/appwalk/blob/main/docs/getting-started.md)
- [Using it in a chat](https://github.com/kubstack/appwalk/blob/main/docs/chat.md)
- [Personas](https://github.com/kubstack/appwalk/blob/main/docs/personas.md)
- [Commands](https://github.com/kubstack/appwalk/blob/main/docs/commands.md)
- [Configuration](https://github.com/kubstack/appwalk/blob/main/docs/configuration.md)
- [Troubleshooting](https://github.com/kubstack/appwalk/blob/main/docs/troubleshooting.md)

## Contributing

Found a bug or have an idea? [Open an issue](https://github.com/kubstack/appwalk/issues). To change the code, start with the [contributing guide](https://github.com/kubstack/appwalk/blob/main/.github/CONTRIBUTING.md).
