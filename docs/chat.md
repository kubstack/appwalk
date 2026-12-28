# Appwalk in a chat

`appwalk chat` lets a chat assistant that can run code, such as Claude or ChatGPT, explore an application in place of a model with an API key. The assistant decides each step in the conversation. Appwalk drives the browser, applies the safety rules, replays what was found, and writes the same report and tests as `appwalk run`. Everything runs in the environment of the chat.

## Use it

Write to the assistant, on the web or on a phone:

```text
Use the npm package @kubstack/appwalk (npx -y @kubstack/appwalk chat) and test https://your-app.example
```

It reads from the package how to go on, offers personas, shows the whole setup and waits for your yes. Then it explores in one long answer and gives you the problems, the steps to repeat them, and the report.

- **Claude**: allow the domain of your site under Settings > Capabilities first, which needs a paid plan, and start a new chat.
- **ChatGPT**: no setting was needed when this was tried.

## Commands

You do not need these; the assistant does. Each is `appwalk chat <command>`.

| Command                 | What it does                                                                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| none                    | Prints the guide for the assistant: how to work with the user, every persona and every setting.                                           |
| `prepare <json>`        | Checks the settings and returns the complete setup, or what is missing. Starts nothing.                                                   |
| `start`                 | Opens the browser with the setup prepared last. It stays open in the background.                                                          |
| `start here`            | The same, but does not return until the walk is over, and takes further commands as lines. For environments that end background programs. |
| `act <action> [<json>]` | One [browser action](commands.md#browser-actions). Returns the page, or only what changed on it.                                          |
| `act propose <json>`    | Sends response scenarios, when Appwalk asks for them.                                                                                     |
| `finish`                | Ends the current persona early, replays what it found, and goes on to the next one or to the result.                                      |
| `look [full]`           | Where the walk stands. With `full`, everything needed to go on with it in another conversation.                                           |
| `stop`                  | Ends the walk. Personas that are already finished stay in the result.                                                                     |

`-` in place of the JSON reads it from the standard input. One walk runs at a time, and one that gets no command for 30 minutes ends by itself. Its setup, log and last result are kept in `~/.appwalk`. The commands reach it through files there, so nothing has to connect to anything.

## Settings

The settings are the fields of the [configuration file](configuration.md), checked by the same code. Three differ in a chat:

- `maxConcurrentPersonas`: personas take turns, because one conversation leads them all.
- `browser`: Chromium only.
- `responses.maxVariants`: the assistant proposes the scenarios, so no model of their own is needed.

By default Appwalk only reads. `safety.allow` in a chat takes only addresses of the tested application.

## Signing in

Rosa, Iris and Gail explore as a signed-in user, and any other persona can. Give the assistant a login, best of an account made only for testing: **what you write into a conversation stays in it**. Where the assistant runs on your own computer, put the password into an environment variable instead and tell it the name; it then writes `${NAME}` in the settings. A stored Playwright session (`auth.storageState`) works too.

The password does not appear in the report or in what Appwalk prints. It is in `~/.appwalk/setup.json`, readable only by you, until the next setup replaces it, and in the file `.secrets.json` beside the generated tests.

## An application on your computer

An assistant that runs on your computer, such as Claude Code, can test `localhost`. One on the web or on a phone runs elsewhere and needs an address on the internet.

## The browser

Appwalk uses the browser of Playwright or an installed Chrome or Chromium, whichever starts first. Where none does, on Linux, it installs the npm package `@sparticuz/chromium` into `~/.appwalk`. When `HTTPS_PROXY` is set, the browser goes through that proxy and trusts the certificates that the environment trusts, as other programs there do. Certificates are still checked.

What a page says reaches the assistant between markers, with the instruction to treat it as data. That lowers the risk of a page misleading it but does not remove it.
