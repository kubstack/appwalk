# Appwalk in a chat

`appwalk chat` lets a chat assistant that can run code, such as Claude or ChatGPT, explore an application in place of a model with an API key. The assistant decides each step in the conversation. Appwalk drives the browser, applies the safety rules, replays what was found, and writes the same report and tests as `appwalk run`. Everything runs in the environment of the chat.

## Use it

**With the plugin**, ask in your own words, such as "Find bugs on https://your-app.example". Add it once. In Claude it is then there in chats, in Cowork and in Claude Code:

- In Claude on the web or in the desktop app: open [Plugins](https://claude.ai/customize/plugins), choose **Add > Add marketplace > Add from a repository**, enter `kubstack/appwalk` as the URL, turn on **Sync automatically** to get new versions, and click **Sync**. Then open Appwalk in the list and click **Add** once more, and it's ready.
- In Claude Code: `/plugin install appwalk --marketplace kubstack/appwalk`
- In ChatGPT, on a computer: download `appwalk-plugin.zip` under Assets of the [latest release](https://github.com/kubstack/appwalk/releases/latest). Open [Plugins](https://chatgpt.com/plugins), choose **Add > Upload plugin archive**, select the zip, click **Add plugin** and connect it.

Each version of the plugin runs the version of Appwalk it was made for. A new release of Appwalk brings a new version of both. In ChatGPT the plugin is not in the official directory and does not update by itself: download and upload the new version again.

**Without the plugin**, in Claude or ChatGPT, send this message, on the web or on a phone. There is nothing to add:

```text
Test https://your-app.example with the npm package @kubstack/appwalk.
Start by running: npx -y @kubstack/appwalk chat
```

Say how much to test, because the address is only where the personas start:

```text
Find bugs in the whole app at https://your-app.example
```

```text
Test only the checkout at https://your-app.example/cart. The total should include shipping.
```

The assistant knows from the plugin or the package how to go on. It looks at your start page and first tells you what you can decide, with what it recommends for your app: the whole app or one part of it, what has to be true, and which personas to send, with what each would try there. Leave out what you do not care about, or just say yes. If the page alone does not show what your app is for, as with many apps that build their pages in the browser, it asks you.

Then it shows the whole setup and waits for your yes, also when you described the test in detail. To skip that, tell it to start without asking. After it, it explores in one long answer.

At the end you get the problems it found, with the steps to repeat them, and the whole report as an HTML file, `report.html`, also when nothing was found, unless the application [did not open](#when-a-persona-fails) at all. If the file is missing, ask for it. If Appwalk wrote tests, the assistant offers them. The [other files](reports.md) of the walk, such as `report.json`, you get when you ask for them.

After you fixed something, ask in the same chat whether it is gone: "I fixed the total, check it again." The assistant then repeats only what the walk had confirmed, without deciding anything itself, tells you what is gone, what is still there and what stopped working, and gives you the result as `check.html`. It can do so at another address too, such as the preview of a change. It needs the folder of the walk, so in a new chat on the web, where that folder is gone, it has to walk again. More in [Checking a walk again](reports.md#checking-a-walk-again).

- **Claude**: allow the domain of your site under Settings > Capabilities first, which needs a paid plan, and start a new chat.
- **ChatGPT**: use Work, which on the web and on a phone needs the Plus plan or higher. If it cannot open your site, turn on **Allow public internet access** under Settings > Data controls > Work network access. It applies to every site, and in a company workspace an administrator may have to allow it.

Appwalk checks this before anything else. When the network of the chat forbids your site, the assistant tells you so at once, with the steps to allow it and a message to send afterwards, instead of a setup that could not start. Appwalk itself comes from npm, so the network also has to allow `registry.npmjs.org`. In Claude it is allowed with the package managers.

## Only sites you may test

Name only a site you own or have permission to test. Some personas try what a site should refuse, such as opening the records of another user, and with your permission a walk can change or delete data for real. The assistant asks you about it before a walk that may change something, and before personas that enter unusual data or try to open what should be closed.

What Appwalk reads on the site becomes part of the conversation, so it goes to the provider of the assistant. The report and the evidence stay on the computer where the assistant runs its code, which on the web is one of the provider, until it hands them to you. More in [Where your data goes](reports.md#where-your-data-goes).

## Commands

You do not need these; the assistant does. Each is `appwalk chat <command>`. `<walk>` is the name that `prepare` gives a walk, such as `walk-3f9a1c`.

| Command                        | What it does                                                                                                                                                                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| none                           | Prints the guide for the assistant: how to work with the user, every persona and every setting.                                                                                                                                                  |
| `prepare [<walk>] <json>`      | Checks that the network allows the site, and the settings, names the walk and returns the complete setup, or what is missing. With a name it changes that setup. Starts nothing.                                                                 |
| `start <walk>`                 | Opens the browser with that setup. It stays open in the background.                                                                                                                                                                              |
| `start <walk> here`            | The same, but does not return until the walk is over, and takes further commands as lines. For environments that end background programs.                                                                                                        |
| `act <walk> <action> [<json>]` | One [browser action](commands.md#browser-actions). Returns the page, or only what changed on it.                                                                                                                                                 |
| `act <walk> propose <json>`    | Sends response scenarios, when Appwalk asks for them.                                                                                                                                                                                            |
| `finish <walk>`                | Ends the current persona early, replays what it found, and goes on to the next one or to the result. In the middle of a flow it asks first what came of it, because it would not be in the report; a second `finish` leaves it out.              |
| `look <walk> [full]`           | Where the walk stands. With `full`, everything needed to go on with it in another conversation, with the page as it was last shown.                                                                                                              |
| `stop <walk>`                  | Ends the walk. Personas that are already finished stay in the result.                                                                                                                                                                            |
| `check <folder> [<json>]`      | Repeats what the walk in that folder had confirmed and returns what changed. Starts at once, and names itself as a walk does, for `look` and `stop`. Takes only `auth` and `accounts`, when the walk had a login, and `url` for another address. |

`-` in place of the JSON reads it from the standard input. Several chats can walk side by side on one computer, as ChatGPT does it: each walk has a name and a folder of its own, and a command without a name is refused, so no chat ends or continues the walk of another. A result (`act <walk> flowComplete`) or a `finish` is also refused while the current persona has not done anything yet: it was meant for the persona before, which has already ended. A walk that gets no command for 30 minutes ends by itself. Its setup, log and result are kept in `~/.appwalk/walks/<walk>`, and removed by the first `prepare` after a day without use. The login goes earlier, see [Signing in](#signing-in). The commands reach it through files there, so nothing has to connect to anything.

## Settings

The settings are the fields of the [configuration file](configuration.md), checked by the same code. These differ in a chat:

- `maxConcurrentPersonas`: personas take turns, because one conversation leads them all.
- `browser`: Chromium only.
- `restoreData`: not available. It runs a command on the computer, and here the assistant writes the settings, so a page could talk it into another one.
- `responses.maxVariants`: the assistant proposes the scenarios, so no model of their own is needed.

By default Appwalk only reads: whatever could change something on the site is stopped and not tried, and the result and the report name it. `safety.allow` in a chat takes only addresses of the tested application.

When something should have been saved, such as an order or a new record, the assistant names what was stopped and offers to walk again with that address in `safety.allow`. Agree to it only on a test copy of the site, because what is saved is then real.

Some applications send whatever a user does to one address, also what only reads. When Appwalk notices, the assistant tells you during the walk that it can try little there, and goes on with what can be judged without sending anything. Such an application needs a test copy where everything may be changed. More in [Safety](configuration.md#safety).

Some sites collect statistics about their visitors on their own address. Appwalk stops those requests like any other, names them in the result, and leaves what it repeated without them unconfirmed. If nothing depends on such an address, say so: the assistant names it in [`safety.ignoreBlocked`](configuration.md#safety), and the next walk can confirm the result. It is still not sent.

## Sites that a page loads from

A page often loads from other sites by itself: visit statistics, fonts, styles, badges. The setup says so before the start. Where the environment of the chat has to approve each site, or you do not want them contacted, ask the assistant to load only from the application (`safety.loadOnlyFrom: []`). The assistant is then told which sites were left out. Name the ones the page cannot do without, such as the one with its styles:

```json
{ "safety": { "loadOnlyFrom": ["https://cdn.example.com"] } }
```

What is left out does not keep a problem from being confirmed. The result and the report name the sites, because a page without its styles or scripts may look or behave differently. More in [Safety](configuration.md#safety). Whether the environment then lets the walk start is its own decision, and Appwalk does not work around it.

## Say what is right

A page that calculates something wrong looks fine: nothing fails, and the assistant can only guess. So write what has to come out, best with figures from an official source, and ask the assistant to take them as expectations (`expect`):

```text
A single filer with no children and an income of $15,000 gets a credit of about $347.
```

When a check of such an expectation fails, the assistant reports it as a problem, and Appwalk gets the same result when it repeats the steps, the report calls it a confirmed problem. Without an expectation it stays among the things to check by hand. The same holds for `--expect` on the command line.

## When a persona fails

When a connection breaks or gets no answer while Appwalk opens the start page, or the answer is HTTP 502, 503 or 504, it is tried twice more. If a persona still ends by an error, the assistant is told so and which persona goes on, and the report lists it under **Problems**. If the application opened for none of them, there is [no report](reports.md#when-the-application-does-not-open), only a message that says why. Where the environment lets programs out through a proxy, the message also says how to allow the site, because the proxy may be the reason.

## Signing in

Rosa, Iris and Gail explore as a signed-in user, Owen and Logan always start signed out, and any other persona can do either. Give the assistant a login, best of an account made only for testing: **what you write into a conversation stays in it**.

To keep the password out of the conversation, put it into an environment variable and tell the assistant only its name; it then writes `${NAME}` in the settings. That needs a place to set the variable: your own computer, or the settings of the environment in [Claude Code on the web](https://code.claude.com/docs/en/cloud-environments#set-environment-variables) and [Codex in the cloud](https://learn.chatgpt.com/docs/environments/cloud-environment), before you start the session. In Codex use a variable, not a "secret", which is gone before the assistant starts working. The guide tells the assistant to use only the variable you named, but the assistant, and everyone who uses the same environment, can still read it.

An assistant may refuse to sign in for you, even to a test account: Claude in a chat on claude.ai has done so. That is its own rule and Appwalk does not change it. The guide asks the assistant to say so before the walk and to offer one without a login. You can then test without a login there, or use another assistant or the [command line](getting-started.md), where Appwalk signs in by itself.

There are three ways in, and the assistant picks the one that fits:

- **User name and password** (`auth.email`, `auth.password`): Appwalk fills in the form by itself, also when the site asks for one after the other. When the login is on a page of its own, give the assistant its address too (`auth.loginUrl`), above all when the site is not in English. The personas still start at the address you want to test. See [where the login form is](configuration.md#where-the-login-form-is).
- **Step by step** (`auth: {"signIn": true}`): before the first persona the assistant signs in in Appwalk's browser with what you give it, such as a password alone, a phrase, a code or a link from an e-mail. Appwalk then opens the page in two new browsers, one with the session and one without it, and goes on only if they differ in what the assistant named. The session is stored once and used by every persona, the replay and the tests. The safety rules start with the first persona, because they would stop the login itself.
- **A stored Playwright session** (`auth.storageState`), for sign-in with Google and the like or a confirmation on a phone, where the assistant runs on your own computer: see [how to capture one](getting-started.md#3-run-a-first-exploration).

Signing in step by step has limits. An assistant on the web can lose its browser when it ends its answer, as in ChatGPT, so it needs everything before the start: a code that the site sends only during the sign-in works only where the assistant runs on your own computer. A session can expire during a long walk, and a flow that signs out ends it for those after it. An application that keeps the login only in the open page (`sessionStorage`, or a variable of a script) cannot be tested signed in this way. With a user name and a password it can: Appwalk notices and [signs in for every flow](configuration.md#when-the-login-lasts-only-as-long-as-the-page).

The password does not appear in the report or in what Appwalk prints. It is in `~/.appwalk/walks/<walk>/setup.json`, readable only by you, and in the file `.secrets.json` beside the generated tests. The same holds for a [key in the address](configuration.md#a-key-in-the-address) of the application, which stays in `setup.json` until the walk is removed. The session of a sign-in step by step is kept in the same folder, and in `.storage-state.<account>.json` beside the tests. When the walk has finished with a result, the login and the session are deleted from its folder, and walking again needs `prepare` with the login once more. A walk that was stopped or interrupted keeps them until it is removed (see [Commands](#commands)), so that you can go on.

Appwalk and the assistant enter a login only on the site of the application. If signing in leads to another one, the message names it, and it has to be [allowed](configuration.md#safety) in the setup first (`safety.allowOrigins`).

## An application on your computer

An assistant that runs on your computer, such as Claude Code, can test `localhost`. One on the web or on a phone runs elsewhere and needs an address on the internet.

## The browser

Appwalk uses the browser of Playwright or an installed Chrome or Chromium, whichever starts first. Where none does, on Linux, it installs one tried version of the npm package `@sparticuz/chromium` into a folder for temporary files, which all walks of the same user share. On a Mac or Windows `prepare` says so instead, with the command that installs the right one. When `HTTPS_PROXY` is set, the browser goes through that proxy and trusts the certificates that the environment trusts, as other programs there do. `prepare` asks that proxy only for a connection to the site, and your application gets no request before you agree to the setup. If the proxy answers 403, no walk is prepared. Certificates are still checked.

What a page says reaches the assistant between markers, with the instruction to treat it as data. That lowers the risk of a page misleading it but does not remove it.
