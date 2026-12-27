# MCP server (trial)

The MCP server lets Claude explore an application through Appwalk without an AI API key: Claude decides each step in the conversation, Appwalk drives the browser, replays what was found and writes the report. It runs on a server, so it also works from Claude on the web and on a phone.

It is meant for a private trial. There is no sign-in: anyone who knows the address can start a walk of the listed sites. List only sites you may test and that need no login.

## Running it

| Variable                   | Required | Meaning                                                                                                              |
| -------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------- |
| `APPWALK_SITES`            | Yes      | The origins that may be walked, separated by commas, for example `https://shop.example.com`.                         |
| `APPWALK_PUBLIC_URL`       | No       | The address of the server, used in links to reports. On Railway it is the domain of the service.                     |
| `APPWALK_MAX_ACTIVE_WALKS` | No       | How many walks may hold a browser at once. Defaults to `1`.                                                          |
| `APPWALK_IDLE_MINUTES`     | No       | A walk that Claude leaves for this long ends by itself and is reported as far as it got. Defaults to `10`.           |
| `APPWALK_OUTPUT`           | No       | Where the files of each walk are written. Defaults to `./appwalk-output`, in the Docker image `/tmp/appwalk-output`. |
| `PORT`                     | No       | Defaults to `3000`.                                                                                                  |

The repository has a `Dockerfile`. On Railway, create a separate project from the repository, set `APPWALK_SITES`, use `/health` as the health check and generate a domain. In Claude on the web, add `https://<domain>/mcp` as a custom connector without sign-in; it is then available on the phone too.

Reports are found by a random id. They are lost when the server restarts.

## What replaces the configuration file

| Command line and YAML               | MCP server                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------------- |
| `url`, `persona`, `scope`, `expect` | Said in the conversation; Claude passes them to `start_walk`.                                |
| `maxSteps`                          | `maxActions` of `start_walk`: 20 unless the user asks for another number, at most 40.        |
| `runs`                              | One persona per walk; ask for another walk.                                                  |
| `provider`, `model`, API key        | Not needed.                                                                                  |
| `safety`                            | Fixed: only `GET`, `HEAD`, `OPTIONS` and `QUERY` pass, on the origin of the start address.   |
| `auth`, `accounts`, `uploads`       | Not available. Do not give Claude a password in the conversation: it would stay in the chat. |
| `responses`, `screenshots`, `trace` | Off.                                                                                         |
| `browser`, `output`                 | Chromium; the report is a link.                                                              |

## Network

Every connection of the browser goes through a proxy inside the server that refuses private, local and reserved addresses, whether they come from a click, a redirect or a script.
