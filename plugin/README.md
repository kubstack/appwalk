# Appwalk

AI personas use your web app like real users, report the problems they find and write Playwright tests.

Noah has never seen your app. Mia is on a phone. Freddie breaks forms, and Iris tries to open what belongs to somebody else. You pick who goes, and the assistant walks your app as each of them in a real browser. Appwalk then repeats what they found in a clean browser, so you know which problems are confirmed and which are only suspected.

No API key is needed. It runs on the plan you already have.

## Install

In Claude Code:

```
/plugin install appwalk --marketplace kubstack/appwalk
```

In Claude on the web or in the desktop app, open **Plugins**, choose **Add > Add marketplace**, and enter `kubstack/appwalk`. Then click Appwalk in the list and choose **Add** there too: Claude uses it only after that.

## Use it

Ask in your own words, with the address of your app:

- "Find bugs on https://your-app.example."
- "Test the sign-up form of https://your-app.example on a phone."
- "Walk through the checkout of https://your-app.example. The total should include shipping."

The assistant offers personas, shows you the whole setup and starts after you agree. At the end you get the problems with the steps to repeat them, the report as an HTML file, and Playwright tests of what was confirmed, which run without AI.

Test only apps you own or have permission to test. By default Appwalk only reads: it stops whatever would change data in your app until you allow it.

## What it needs

- An assistant that can run code. In Claude, turn on code execution in the settings.
- A way to reach your app. In a Claude chat, allow the address of your app under Settings > Capabilities, which needs a paid plan, and start a new chat. In ChatGPT, if it cannot open your app, turn on **Allow public internet access** under Settings > Data controls > Work network access. An app on `localhost` works where the assistant runs on your own computer, such as in Claude Code.
- Node.js 24 or newer, when it runs on your own computer.

## What it runs and where your data goes

The plugin itself is only instructions. They have the assistant run one program, the npm package [`@kubstack/appwalk`](https://www.npmjs.com/package/@kubstack/appwalk), in the exact version that belongs to this version of the plugin. The package is open source and published by the same authors, from [this repository](https://github.com/kubstack/appwalk). It opens your app in Chromium. Where no browser starts, on Linux, it also installs the npm package `@sparticuz/chromium`.

- **To the authors of Appwalk: nothing.** There is no telemetry.
- **To your assistant:** what the pages of the tested app show, because it decides the next step from that.
- **To the tested app, and to the sites its pages load from:** what any browser sends when somebody uses the app.
- **Where the assistant runs code:** the setup of the walk, with a login if you gave one, is kept in `~/.appwalk` and removed by the first new walk after a day without use. The report and the tests are in the folder `appwalk-output`.

More in the [privacy page](https://appwalk.dev/privacy) and in [Where your data goes](https://github.com/kubstack/appwalk/blob/main/docs/reports.md#where-your-data-goes).

## Help

- [Documentation](https://github.com/kubstack/appwalk/blob/main/docs/chat.md)
- [Report a problem](https://github.com/kubstack/appwalk/issues)
- [Report a security issue](https://github.com/kubstack/appwalk/blob/main/.github/SECURITY.md)
