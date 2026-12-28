<div align="center">

<img src="https://raw.githubusercontent.com/kubstack/appwalk/main/docs/images/logo.svg" width="72" alt="">

# Appwalk

**Let AI users loose on your web app.<br>Get the bugs they run into, with the steps to repeat each one.**

[![npm version](https://img.shields.io/npm/v/%40kubstack%2Fappwalk.svg)](https://www.npmjs.com/package/@kubstack/appwalk)
[![CI](https://github.com/kubstack/appwalk/actions/workflows/ci.yml/badge.svg)](https://github.com/kubstack/appwalk/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/npm/l/%40kubstack%2Fappwalk.svg)](https://github.com/kubstack/appwalk/blob/main/LICENSE)

[Website](https://appwalk.dev) · [Try it](#try-it) · [Documentation](https://github.com/kubstack/appwalk/tree/main/docs)

<img src="https://raw.githubusercontent.com/kubstack/appwalk/main/docs/images/iris.gif" width="900" alt="The persona iris is signed in to a travel app, changes the booking number in the address, and sees another traveller's booking. Appwalk repeats the steps in a clean browser and reports a confirmed problem.">

<sub>What iris found in our demo travel app, redrawn from a real run.</sub>

</div>

Your tests check what you thought of. Appwalk sends in 24 AI personas who try the rest: they swap IDs in the address, double-click the pay button, lose the connection halfway through a save. Whatever they find is repeated in a clean browser without AI, so you can tell a confirmed problem from a guess. Journeys that hold up become ordinary Playwright tests.

## Try it

### In Claude or ChatGPT, without an API key

Send this to a chat that can run code, on the web or on your phone:

```text
Test https://your-app.example with the npm package @kubstack/appwalk.
Start by running: npx -y @kubstack/appwalk chat
```

The assistant offers you personas, shows the setup and waits for your yes. Claude needs a paid plan and your site allowed under **Settings > Capabilities**. [More about chats](https://github.com/kubstack/appwalk/blob/main/docs/chat.md)

### In your terminal

With Node.js 24 or newer and a key for OpenAI, Anthropic, Gemini or Grok, or a local model in Ollama:

```bash
npx -p @kubstack/appwalk -- playwright install chromium

export OPENAI_API_KEY="..."
npx @kubstack/appwalk run https://your-app.example \
  --provider openai --model your-model --persona noah
```

Then open `report.html` in the new folder under `appwalk-output/`. [Getting started](https://github.com/kubstack/appwalk/blob/main/docs/getting-started.md)

## What happens when someone…

| …does this                                      | Ask       |
| ----------------------------------------------- | --------- |
| changes the ID in the address to someone else's | `iris`    |
| opens a private page without signing in         | `owen`    |
| double-clicks the button that should work once  | `riley`   |
| edits the same record in two tabs               | `talia`   |
| loses the connection in the middle of a save    | `gabe`    |
| fills your form with nonsense                   | `freddie` |
| goes back, reloads and returns halfway through  | `blake`   |
| has only a keyboard                             | `kai`     |
| comes from a phone                              | `mia`     |
| is here for the first time                      | `noah`    |

[Meet all 24 personas](https://github.com/kubstack/appwalk/blob/main/docs/personas.md), or point one at a part of your app and say what should be true:

```bash
npx @kubstack/appwalk run https://your-app.example \
  --provider openai --model your-model --persona noah \
  --scope "Change the notification settings" \
  --expect "The saved choice is still there after coming back"
```

## What you get

<img src="https://raw.githubusercontent.com/kubstack/appwalk/main/docs/images/report.png" width="900" alt="An Appwalk report: one confirmed problem, a booking that another user can open, and one problem to check by hand, a fare held twice after a double click.">

- **A report** that says what is wrong, who found it and how to repeat it. What replay could not confirm is listed apart, for you to check.
- **Playwright tests** for the journeys that replayed. They are plain spec files for your existing suite and run without AI.
- **The evidence**: every step, request and console message, plus JSON for CI.

## Safe by default

Appwalk only reads until you say otherwise. Requests that could change data are blocked, which also limits what some personas can try. On a staging copy, allow single addresses with rules or everything with `--allow-destructive`.

For pages behind a login, pass a test account or a saved browser session. Logins and tokens are blanked in the report. What the AI model sees of your pages goes to the provider you choose, or stays with you with Ollama.

## Documentation

[Getting started](https://github.com/kubstack/appwalk/blob/main/docs/getting-started.md) ·
[Chats](https://github.com/kubstack/appwalk/blob/main/docs/chat.md) ·
[Commands](https://github.com/kubstack/appwalk/blob/main/docs/commands.md) ·
[Personas](https://github.com/kubstack/appwalk/blob/main/docs/personas.md) ·
[Reports](https://github.com/kubstack/appwalk/blob/main/docs/reports.md) ·
[Configuration](https://github.com/kubstack/appwalk/blob/main/docs/configuration.md) ·
[Troubleshooting](https://github.com/kubstack/appwalk/blob/main/docs/troubleshooting.md) ·
[Architecture](https://github.com/kubstack/appwalk/blob/main/docs/architecture.md)

Found a bug in Appwalk or have an idea? [Open an issue](https://github.com/kubstack/appwalk/issues). To work on the code, start with [CONTRIBUTING.md](https://github.com/kubstack/appwalk/blob/main/.github/CONTRIBUTING.md).
