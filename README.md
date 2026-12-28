<div align="center">

<img src="https://raw.githubusercontent.com/kubstack/appwalk/main/docs/images/logo.svg" width="72" alt="">

# Appwalk

**Let AI users loose on your web app.<br>Get the bugs they run into, with the steps to repeat each one.**

[![npm version](https://img.shields.io/npm/v/%40kubstack%2Fappwalk.svg)](https://www.npmjs.com/package/@kubstack/appwalk)
[![CI](https://github.com/kubstack/appwalk/actions/workflows/ci.yml/badge.svg)](https://github.com/kubstack/appwalk/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/npm/l/%40kubstack%2Fappwalk.svg)](https://github.com/kubstack/appwalk/blob/main/LICENSE)

[Website](https://appwalk.dev) · [Try it](#try-it) · [Documentation](https://github.com/kubstack/appwalk/tree/main/docs)

<img src="https://raw.githubusercontent.com/kubstack/appwalk/main/docs/images/iris.gif" width="900" alt="The persona iris is signed in to a travel app, changes the booking number in the address, and sees another traveller's booking. Appwalk repeats the steps in a clean browser and reports a confirmed problem.">

</div>

Your tests check what you thought of. Appwalk sends in 24 AI personas who try the rest. Every bug they find is repeated in a clean browser, and every journey that works can become a Playwright test.

## Try it

**In Claude or ChatGPT.** No API key, just send:

```text
Test https://your-app.example with the npm package @kubstack/appwalk.
Start by running: npx -y @kubstack/appwalk chat
```

**In your terminal.** With OpenAI, Anthropic, Gemini, Grok or Ollama:

```bash
npx -p @kubstack/appwalk -- playwright install chromium

export OPENAI_API_KEY="..."
npx @kubstack/appwalk run https://your-app.example \
  --provider openai --model your-model --persona noah
```

[Chat guide](https://github.com/kubstack/appwalk/blob/main/docs/chat.md) · [Terminal guide](https://github.com/kubstack/appwalk/blob/main/docs/getting-started.md)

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

[Meet all 24 personas](https://github.com/kubstack/appwalk/blob/main/docs/personas.md)

## What you get

<img src="https://raw.githubusercontent.com/kubstack/appwalk/main/docs/images/report.png" width="900" alt="An Appwalk report: one confirmed problem, a booking that another user can open, and one problem to check by hand, a fare held twice after a double click.">

- **A report** with what is wrong and how to repeat it
- **Playwright tests** that run without AI
- **Safe by default**: Appwalk only reads until you allow more

## Documentation

[Getting started](https://github.com/kubstack/appwalk/blob/main/docs/getting-started.md) ·
[Chats](https://github.com/kubstack/appwalk/blob/main/docs/chat.md) ·
[Commands](https://github.com/kubstack/appwalk/blob/main/docs/commands.md) ·
[Personas](https://github.com/kubstack/appwalk/blob/main/docs/personas.md) ·
[Reports](https://github.com/kubstack/appwalk/blob/main/docs/reports.md) ·
[Configuration](https://github.com/kubstack/appwalk/blob/main/docs/configuration.md) ·
[Troubleshooting](https://github.com/kubstack/appwalk/blob/main/docs/troubleshooting.md) ·
[Architecture](https://github.com/kubstack/appwalk/blob/main/docs/architecture.md)
