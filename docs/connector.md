# Connector (trial)

The connector lets Claude explore an application through Appwalk without an AI API key: Claude decides each step in the conversation, Appwalk drives the browser, replays what was found and writes the report. It runs on a server, so it also works from Claude on the web and on a phone. The command line stays the way to run Appwalk from a project or in CI.

It is in a trial. There is no sign-in yet: anyone who knows the address can start a walk of the sites it may open. Until there is one, list only sites you may test and that need no login.

## In a conversation

Nobody has to know Appwalk or write a configuration file. Claude reads a guide with every persona and setting, asks what is missing, shows the whole setup including the defaults, and starts after a yes. At the end it tells about the problems first: the confirmed ones with the steps to repeat them, then the ones to check by hand. The report is a link. Playwright tests are given when asked for.

| Tool             | What it does                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `guide`          | How to work with the user, every persona, every setting, what each site allows. Written from the code that checks the settings. |
| `prepare_walk`   | Checks the settings and returns the complete setup, or what is missing. Starts nothing.                                         |
| `save_settings`  | Keeps a setup as the settings of its site until the server restarts, and returns it as a configuration file.                    |
| `start_walk`     | Starts a prepared setup.                                                                                                        |
| `act`            | One browser action. Returns the page, or only what changed on it.                                                               |
| `finish_persona` | Ends the current persona early, replays what it found, and goes on to the next one or to the result.                            |
| `stop_walk`      | Stops the whole walk. Personas that are already finished stay in the result.                                                    |
| `get_walk`       | Where a walk stands. With `full`, everything needed to go on with it in another conversation.                                   |
| `get_tests`      | The generated Playwright tests.                                                                                                 |

## Settings

The settings are the fields of the [configuration file](configuration.md), checked by the same code, so they can be taken from one to the other.

| Setting                                                           | In the connector                                                                                                                                                |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`, `runs`                                                     | Required. Any number of personas, in turns. Rosa, Iris and Gail need an account on the tested site and Uma uploads files, so they are on the command line only. |
| `scope`, `expect`, `screenshots`                                  | As on the command line.                                                                                                                                         |
| `maxSteps`                                                        | No upper limit. Each action is a step of the conversation.                                                                                                      |
| `browser`                                                         | Chromium only.                                                                                                                                                  |
| `safety.allow`, `safety.block`, `safety.allowDestructive`         | Only on sites in `APPWALK_WRITABLE_SITES`, and never beyond them.                                                                                               |
| `safety.allowOrigins`                                             | Only sites the server may open.                                                                                                                                 |
| `auth`, `accounts`                                                | Not available yet. Do not give Claude a password in the conversation: it would stay in the chat.                                                                |
| `uploads`, `responses`, `trace`                                   | Command line only.                                                                                                                                              |
| `provider`, `model`, `output`, `persona`, `maxConcurrentPersonas` | Not needed.                                                                                                                                                     |

## Limits

Claude tells the user about these before the first walk, and each refusal says why. What the connector cannot do yet, the command line can.

- One walk of a site at a time, so that no site gets the load of several, and `APPWALK_MAX_ACTIVE_WALKS` walks on the whole server.
- Only public sites, and none in `APPWALK_BLOCKED_SITES`.
- No change on a site, unless the server allows it for that site.

## What a visited site sees

The user agent ends with `Appwalk/<version> (+https://<domain>/about)`. That page tells the owner of the site what Appwalk is and how to have the site blocked.

## What may change on a site

1. **Only read** is the default. Requests that send data are stopped, as on the command line.
2. **Chosen actions**: `safety.allow` lists the addresses that may receive data.
3. **Everything except what is forbidden**: `safety.allowDestructive` with `safety.block`. For a test version of a site.

The second and third need the site in `APPWALK_WRITABLE_SITES`. The [limits of the safety policy](configuration.md#safety) hold here too: a site that writes through a link or a WebSocket can be changed even when only reading.

## Running it

| Variable                   | Required | Meaning                                                                                                                                                                |
| -------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APPWALK_SITES`            | Yes      | The origins that may be tested, separated by commas, for example `https://shop.example.com`. `*` allows every public site; do not use it on a server without sign-in.  |
| `APPWALK_WRITABLE_SITES`   | No       | Those of them that may also be changed. Defaults to none.                                                                                                              |
| `APPWALK_BLOCKED_SITES`    | No       | Hosts that may not be opened, with everything below them, separated by commas, for example `bank.example`. Pages of other sites cannot load anything from them either. |
| `APPWALK_CONTACT`          | No       | The e-mail address on the page for owners of visited sites. Without it, the page points to the issues of the project.                                                  |
| `APPWALK_PROFILES`         | No       | Settings known from the start: a YAML list with one configuration for each site, without passwords.                                                                    |
| `APPWALK_PUBLIC_URL`       | No       | The address of the server, used in links to reports. On Railway it is the domain of the service.                                                                       |
| `APPWALK_ABOUT_URL`        | No       | The page about Appwalk that the browser names to visited sites. By default the server's own `/about`.                                                                  |
| `APPWALK_MAX_ACTIVE_WALKS` | No       | How many walks may hold a browser at once. Defaults to `3`.                                                                                                            |
| `APPWALK_IDLE_MINUTES`     | No       | A walk that Claude leaves for this long ends by itself and is reported as far as it got. Defaults to `10`.                                                             |
| `APPWALK_OUTPUT`           | No       | Where the files of each walk are written. Defaults to `./appwalk-output`, in the Docker image `/tmp/appwalk-output`.                                                   |
| `PORT`                     | No       | Defaults to `3000`.                                                                                                                                                    |

For a server that one person runs for themselves in a closed environment, such as the one where a chat assistant runs code, `*` in `APPWALK_WRITABLE_SITES` lets them change any site, `HOST` sets the address to listen on, `APPWALK_PROXY` the way out of that environment in place of the built-in proxy, and `APPWALK_BROWSER` and `APPWALK_BROWSER_ARGS` the browser to start. `skill/appwalk` does this; `node scripts/build-skill.mjs` packs it into one archive.

The repository has a `Dockerfile`. On Railway, create a separate project from the repository, set `APPWALK_SITES`, use `/health` as the health check and generate a domain. In Claude on the web, add `https://<domain>/connector` as a custom connector without sign-in; it is then available on the phone too. The connector speaks the Model Context Protocol, so `/mcp`, the usual address for it, works as well.

Reports are found by a random id. They and the saved settings are lost when the server restarts.

## Network and page content

Every connection of the browser goes through a proxy inside the server that refuses private, local and reserved addresses, whether they come from a click, a redirect or a script. The same proxy refuses the blocked sites.

What a page says reaches Claude between markers, with the instruction to treat it as data and to use no other tool because a page asks for it. That lowers the risk of a page misleading Claude but does not remove it.
