# Personas and exploration

Appwalk separates _what the agent is looking for_ from _where it is looking_:

```text
persona  = behavior and risk lens
scope    = area or objective to explore
expect   = conditions that should hold inside that scope
```

## Persona intent

Every built-in persona has one of two intents:

| Intent      | Purpose                                                                        | How the result is treated                                                                                                              |
| ----------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `journey`   | Exercise a normal user journey and verify that it completes or remains usable. | A flow must pass discovery and replay verification before it becomes regression coverage.                                              |
| `challenge` | Deliberately exercise a boundary, failure, security, or resilience condition.  | A problem the agent reports becomes a confirmed finding when replay reproduces the unmet condition, and a suspected problem otherwise. |

The agent states an outcome for every flow it completes: the application behaved as expected (which includes correctly refusing an attempt), it has a problem, or the flow did not get far enough to tell. Only a reported problem can become a finding, for either intent.

A flow is **verified** when the page shows the outcome its persona aims for (a confirmation, a refusal, a removal). Pages say that in too many ways to recognize them all, so a flow the agent judged to be as expected is also verified by a passing `verifyExpectation` check of something that was not on the page the flow started on. That holds also for a flow without the action its persona is known for, such as one of `max` that types nothing. Personas that check that nothing was committed (`della`, `blake`, `talia`) or that the application recovered from a failure (`gabe`) keep their stricter rules. A flow the agent ended without being able to tell is never verified, whatever its page shows. When the agent reports a problem, a check that failed shows it, so a journey flow with one is replayed too. An agent that completes a flow without a check of its outcome is asked once to add one, and reminded of your expectations that no flow has checked yet. If it calls a flow as expected although the last check of it failed, it is asked once which of the two is right. The same goes for a flow in which a [`burst`](commands.md) saved the same thing several times and no check shows how much came of it: without such a check it is not verified. When the action budget is spent, it may still take up to five steps for that check; if it goes on to something else instead, the flow ends there, and with actions left that action is the first one of a new flow, which begins on the start page.

A **confirmed** finding needs evidence that replay can check again: a recorded expectation check that held or failed (one recorded as unknown says nothing), a failed request, or a runtime error, of the application: a request to another site, such as an analytics beacon that does not load, says nothing about it, and neither does an error on a page of another site. When an application simply lets an attempt through (it shows another account's record, accepts a second account of the same name), nothing fails by itself, so personas whose correct outcome is a refusal are told to check what should be true instead: that the other customer's name is not there, or that there is one account and not two. That check fails while the problem is there, so replay can repeat it and the problem gets a [test](reports.md#report-interpretation). Without such a check the problem stays a **suspected** one, as does a problem a journey persona reports, unless a check of an expectation you wrote, or one that Appwalk decides by a measurement (`fitsWidth`, `lacksFault`, `keepsFocus`), failed in the flow because of that problem and again in its replay, or the problem is that the page itself is [faulty](reports.md#faulty-pages): it is listed in the report for a person to check, not presented as a bug. A refusal is judged on the page the flow ended on: a flow that is turned away from one protected page and then shown another has not been refused, so the requests the first page failed do not count.

## Built-in personas

Each persona is a full, specific brief, not just a label; the descriptions below are a faithful summary of what it actually does and when it considers itself done. A persona specializes in one kind of problem, not in one kind of application, and the groups follow the question a persona answers. The group is independent of the intent: one group can hold both. Pick personas from the groups whose questions matter for your application.

### Everyday use

Can people do what they came for?

| Persona | Intent  | Focus                                                                                                                                                                                                                                                                                    |
| ------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `noah`  | journey | **The Newcomer.** A first-time visitor taking the most direct, obvious path a normal user would, to find out whether a newcomer reaches the goal at all.                                                                                                                                 |
| `wade`  | journey | **The Wanderer.** An inefficient real user who drifts into the less visited corners of the app, backtracks, and changes approach mid-way, but still completes a real flow by the end.                                                                                                    |
| `clara` | journey | **The Critic.** Looks at how the application is built to be used: text that is hard to read, buttons of one kind in three different looks, icons nobody understands, actions without a visible answer. Appwalk [measures](#what-appwalk-measures-for-clara) what can be measured for it. |
| `rosa`  | journey | **The Regular.** A returning, authenticated user checking that existing history, drafts, and saved state are visible, correct, and usable.                                                                                                                                               |

### Devices and accessibility

Does it work on a phone, without a mouse and without seeing the page?

| Persona | Intent  | Focus                                                                                                                                                                                                                                                                                   |
| ------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mia`   | journey | **The Mobile Baseline.** Runs on a real phone profile (viewport, touch, device identity) and sweeps across several flows checking layout and reachability, then looks at the main pages on a small phone and a tablet.                                                                  |
| `kai`   | journey | **The Keyboard-only.** Completes a real flow using only the keyboard, to catch controls that ignore it, places it cannot leave, and focus that gets lost or goes in a confusing order. `click` and `doubleClick` are withheld from it, and a call to one is refused as a failed action. |
| `hana`  | journey | **The Hoverless.** Finds hover-dependent content (menus, tooltips) and checks whether it's reachable without hovering, for touch/keyboard users.                                                                                                                                        |
| `sam`   | journey | **The Screen Reader User.** Completes a real flow only from what a screen reader would announce (names, roles, headings, messages), to catch controls and errors that make sense only to those who see the page. It is never given screenshots.                                         |

### Correctness

Does the application do and show what it should?

| Persona  | Intent    | Focus                                                                                                                                                                                                                                                                                 |
| -------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tara`   | journey   | **The Tweaker.** Commits to an earlier choice, lets its effect propagate (a total, a summary), then changes that choice and checks whether everything downstream updates instead of going stale.                                                                                      |
| `casey`  | journey   | **The Canceller.** Deliberately seeks out cancel, delete, remove, or unsubscribe actions and carries them through, then verifies that the removal took effect everywhere and that undo or a trash brings everything back.                                                             |
| `della`  | challenge | **The Decliner.** Gets to a real confirmation step for something consequential (delete, checkout, cancel) and backs out at the last moment, checking that nothing was committed anyway.                                                                                               |
| `ezra`   | journey   | **The Exporter.** Triggers a real file download or export, confirms that a real, non-empty file was produced, and compares what is in it with what the page shows.                                                                                                                    |
| `audrey` | journey   | **The Auditor.** Works out the numbers the application shows by itself (sums, shares, taxes, averages, counts) and compares the same number in every place where it appears.                                                                                                          |
| `finn`   | journey   | **The Finder.** Searches, filters, sorts and pages through lists, and checks that the results are exactly the ones they should be: nothing missing, nothing extra, nothing twice.                                                                                                     |
| `theo`   | journey   | **The Timekeeper.** Works from Los Angeles and checks dates and times: that a day stays the same day everywhere, also across the change of the clocks, around midnight and at the end of a month. Its browser is set to that time zone, in the replay and in the generated tests too. |
| `paige`  | journey   | **The Proofreader.** Reads the pages: dead links, placeholder or broken text, two statements that contradict each other, wrong units and mixed languages.                                                                                                                             |

### Input

What does it do with unusual, wrong or extreme data?

| Persona   | Intent    | Focus                                                                                                                                                                                                                                                                                                          |
| --------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `freddie` | challenge | **The Form Breaker.** Submits invalid, malformed, or hostile values (empty fields, bad formats, script/SQL-injection-shaped strings) and records whether the app rejects them, keeps them harmlessly as text, or gets them wrong.                                                                              |
| `max`     | journey   | **The Maximalist.** Pushes legitimate values and data-heavy states to their limit (long text, large numbers, big lists) looking for overflow, truncation, or broken layout.                                                                                                                                    |
| `priya`   | journey   | **The Polyglot.** Enters legitimate international text (non-Latin scripts, right-to-left, diacritics) and locale formats (dates, decimals, currency).                                                                                                                                                          |
| `dana`    | challenge | **The Duplicator.** Creates something that has to be unique (an account, a booking, a short name) a second time, with the same value or one that only looks the same (letter case, spaces, accents), and checks whether the app notices. Two tasks or notes of the same title are not a problem by themselves. |
| `uma`     | challenge | **The Uploader.** Uploads deliberately problematic files (wrong type, empty, damaged, oversized, an unusual name, a repeat) and checks whether validation actually holds and good files arrive whole.                                                                                                          |

### Access

Who can reach what, and for how long?

| Persona | Intent    | Focus                                                                                                                                                                                                                                  |
| ------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owen`  | challenge | **The Outsider.** Never logs in and tries to reach protected pages or API endpoints directly by URL, checking that anonymous access is actually blocked, not just hidden from navigation.                                              |
| `iris`  | challenge | **The ID Swapper.** As an ordinary logged-in user, tries a neighboring resource ID (horizontal/IDOR), an admin-looking URL it was never linked to (vertical/privilege escalation), or the address of a record that does not exist.     |
| `gail`  | challenge | **The Gatecrasher.** As an ordinary logged-in user, tries to reach a plan-gated, trial-expired, or quota-limited feature directly, checking whether the limit is enforced server-side or only hidden in the UI.                        |
| `eli`   | journey   | **The Expirer.** Removes the login mid-flow (a cookie or a stored token) to simulate an expired session, then checks whether the app notices and recovers cleanly instead of silently acting on stale state.                           |
| `logan` | challenge | **The Locksmith.** Registers an account of its own and takes it through its life: a weak password, signing out, signing in again, changing the password and deleting the account, checking that each step really locks what it should. |

### Reliability

Does it survive interruptions, repeated actions and failures?

| Persona | Intent    | Focus                                                                                                                                                                                                                              |
| ------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `blake` | journey   | **The Backtracker.** Disrupts itself mid-flow with back/forward/reload/reopen-browser or a direct deep-link, then checks what survived, was lost, or got duplicated.                                                               |
| `riley` | challenge | **The Rusher.** Fires the same action rapidly back-to-back via the `burst` tool, from a double click to a stuck key, checking for a duplicate, a false error, or a control that stayed active when it should have disabled itself. |
| `talia` | challenge | **The Two-Tabber.** Edits and saves the same record from two open tabs of the same session, checking whether the second save detects the conflict or silently overwrites the first.                                                |
| `gabe`  | challenge | **The Glitch.** Injects a targeted network failure (500, timeout, offline, malformed) or a full connectivity drop before a real request and checks whether the app recovers cleanly or ends up broken or duplicated.               |
| `lena`  | journey   | **The Laggard.** Injects realistic network latency before a real request and checks loading states, duplicate submissions, and whether the result lands exactly once.                                                              |

`rosa`, `iris` and `gail` explore as a signed-in user and need a [login](configuration.md#shared-login-credentials). `owen` and `logan` start signed out even when you give one. Any other persona signs in when there is a login; `account: nobody` in its run keeps it out.

`uma` needs no files from you: Appwalk offers it its own [sample files](commands.md#browser-actions), valid and problematic ones. When your application expects a certain content, such as an import of its own format, put such files into the upload directory (`./agent-inputs/uploads` by default, or `--uploads-dir`). The agent is told which files exist and picks by name and size, so descriptive names such as `empty-import.csv` help.

What holds for your application only, such as the right tax rate, belongs into its [expectations](#expectations), and what is wrong on any page, such as a page wider than the screen, a price broken in the middle or a server error, Appwalk [confirms by itself](reports.md#faulty-pages) whichever persona comes across it.

The persona list is intentionally finite and explicit. A target application does not need to support every persona; a persona should adapt to the application and report when its defining surface does not exist instead of inventing one.

## What Appwalk measures for clara

`clara` does not judge taste, and it does not guess numbers. After an action Appwalk tells it what it measured, when there is something new:

- **On the screen, element by element**: a text whose contrast is below WCAG 2.2 AA (4.5:1, or 3:1 for large text), a text cut off by the edge of a box or lying under something else, a control without a text, such as a button with an icon or a field, of which at least half lies under something else, a control below 24 by 24 pixels right next to another one, and a picture that did not load. Where a measure cannot be sure, such as the contrast of a text on a photo, it reports nothing.
- **On the page**: rows and columns of like elements that are not evenly spaced or not aligned, and, in Chromium, what moved by itself while the page was loading.
- **Over all pages of the run**: the fonts, the text sizes and the looks of buttons (height, corners, colors), each with examples. Sizes are compared only between pages seen at the same screen width.

When a page cannot be measured, Appwalk writes a warning with the reason to the log and tells `clara`, so that no measurements are not taken for no faults.

These numbers are not findings yet. `clara` reports what stops, slows down or misleads a person, and puts everything that lacks one look into a single problem. A fault of one element can be checked again: `clara` records it with the [`lacksFault`](commands.md#browser-actions) check, and when the replay measures the same fault, the problem is confirmed. What it can only judge, such as an unclear icon or buttons in several looks, stays a suspected problem for you to look at. It sees more with screenshots on.

## Scope

Scope is a guide, not a hard URL allowlist. It can point the agent at a feature, section, screen, or business objective without requiring the caller to know the exact route:

```bash
--scope "Explore product browsing, cart, checkout, and order history"
```

This is useful when the route structure is unknown or when several pages make up one feature. Use a URL directly when a known starting point is more useful than a broad objective.

## Expectations

Expectations are attached to a scope and can be repeated:

```bash
--scope "Explore account settings"
--expect "The saved preference is visible after returning to settings"
--expect "The user can leave settings without losing the selected value"
```

An expectation is not a standalone login or journey command. It is a condition Appwalk checks after the current flow has actually performed the behavior described by the expectation. A read-only page or a matching heading from an existing record does not prove that a create, submit, update, complete, or confirm operation happened. A check looks at one thing on the page, so the report does not claim that the whole expectation holds: it says how many checks of it passed and what they looked at, or that it does not hold, that Appwalk could not tell, or that nothing checked it.
