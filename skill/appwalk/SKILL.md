---
name: appwalk
description: Test a website or web application for bugs in a real browser, as different kinds of users. Use when the user wants to try out, check or test a site, find bugs in it, or mentions Appwalk.
---

# Appwalk

Appwalk opens a web application in a real browser in your code environment. You explore it as one or more personas and decide each step; Appwalk carries it out, repeats what you found to confirm it, and writes a report.

Run it with the script of this skill, one command at a time:

```sh
node scripts/appwalk.mjs <command> '<input as JSON>'
```

The first command installs Appwalk, which can take a minute. The browser keeps running in the background between commands, so do everything in the same terminal session. For long input, put `-` in place of the JSON and pass it on standard input.

## Commands

1. `guide` comes first, always. It tells you how to work with the user, and lists every persona and setting. Follow it. Where it speaks of a tool, use the command with the same name.
2. `prepare_walk '{"settings":{"url":"https://shop.example","runs":[{"persona":"noah"}]}}'` checks a setup and returns it in full. Show it to the user and wait for their yes.
3. `start_walk` opens the browser with that setup.
4. `act '{"action":"click","input":{"locator":"text=\"Buy\""}}'` takes one action and returns the page. The actions and their input come with `start_walk`.
5. `finish_persona` ends the current persona early, when nothing worth trying is left. A persona whose actions are used up ends by itself, and the answer shows the next one, or the result after the last.
6. `get_walk` shows where the walk stands; with `'{"full":true}'` it repeats everything. `stop_walk` ends it early. `get_tests` returns Playwright tests, only when the user asks.

Ids of the setup and the walk are remembered, so leave them out.

## In this environment

- Use only this browser for the walk, not another browser tool.
- Do the whole walk, from `start_walk` to the result, in one answer. The environment ends the browser soon after you answer. Asking for the yes before `start_walk` is fine: the setup is kept.
- If a command says the walk is gone, start one long-running `node scripts/appwalk.mjs shell` in a terminal session that stays open, and send it the same commands, one line each: the command, a space and the JSON on one line.
- If the site cannot be opened because the network of this environment does not allow it, say so. In Claude the user can allow the site under Settings > Capabilities on a paid plan, and then has to start a new chat. Do not look for a way around it.
- At the end, give the user the report file as a download.
