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

A flow is **verified** when the page shows the outcome its persona aims for (a confirmation, a refusal, a removal). Pages say that in too many ways to recognize them all, so a flow the agent judged to be as expected is also verified by a passing `verifyExpectation` check of something that was not on the page the flow started on. That holds also for a flow without the action its persona is known for, such as one of `max` that types nothing. Personas that check that nothing was committed (`della`, `blake`, `talia`) or that the application recovered from a failure (`gabe`) keep their stricter rules. When the agent reports a problem, a check that failed shows it, so a journey flow with one is replayed too. An agent that completes a flow without a check of its outcome is asked once to add one, and reminded of your expectations that no flow has checked yet. When the action budget is spent, it may still take up to five steps for that check; if it goes on to something else instead, the flow ends there and a new one starts.

A **confirmed** finding needs evidence that replay can check again: a recorded expectation check that held or failed (one recorded as unknown says nothing), a failed request, or a runtime error, of the application: a request to another site, such as an analytics beacon that does not load, says nothing about it. When an application simply lets an attempt through (it shows another account's record, accepts a second account of the same name), nothing fails, so personas whose correct outcome is a refusal are told to record what got through as an affirmative `verifyExpectation` check of that content. Without such a check the problem stays a **suspected** one, as does a problem a journey persona reports, unless a check of an expectation you wrote failed in the flow and again in its replay, or the page itself is [faulty](reports.md#faulty-pages): it is listed in the report for a person to check, not presented as a bug. A refusal is judged on the page the flow ended on: a flow that is turned away from one protected page and then shown another has not been refused, so the requests the first page failed do not count.

## Built-in personas

Each persona is a full, specific brief, not just a label; the descriptions below are a faithful summary of what it actually does and when it considers itself done. A persona specializes in one kind of problem, not in one kind of application, and the groups follow the question a persona answers. The group is independent of the intent: one group can hold both. Pick personas from the groups whose questions matter for your application.

### Everyday use

Can people do what they came for?

| Persona | Intent  | Focus                                                                                                                                                                                 |
| ------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `noah`  | journey | **The Newcomer.** A first-time visitor taking the most direct, obvious path a normal user would; a confusing control is a usability finding, not something to push through.           |
| `wade`  | journey | **The Wanderer.** An inefficient real user who drifts into the less visited corners of the app, backtracks, and changes approach mid-way, but still completes a real flow by the end. |
| `rosa`  | journey | **The Regular.** A returning, authenticated user checking that existing history, drafts, and saved state are visible, correct, and usable.                                            |

### Devices and accessibility

Does it work on a phone, without a mouse and without hovering?

| Persona | Intent  | Focus                                                                                                                                                                                                                                                                                   |
| ------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mia`   | journey | **The Mobile Baseline.** Runs on a real phone profile (viewport, touch, device identity) and sweeps across several flows checking layout and reachability, then looks at the main pages on a small phone and a tablet.                                                                  |
| `kai`   | journey | **The Keyboard-only.** Completes a real flow using only the keyboard, to catch controls that ignore it, places it cannot leave, and focus that gets lost or goes in a confusing order. `click` and `doubleClick` are withheld from it, and a call to one is refused as a failed action. |
| `hana`  | journey | **The Hoverless.** Finds hover-dependent content (menus, tooltips) and checks whether it's reachable without hovering, for touch/keyboard users.                                                                                                                                        |

### Correctness

Does the application do and show what it should?

| Persona | Intent    | Focus                                                                                                                                                                                                                     |
| ------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tara`  | journey   | **The Tweaker.** Commits to an earlier choice, lets its effect propagate (a total, a summary), then changes that choice and checks whether everything downstream updates instead of going stale.                          |
| `casey` | journey   | **The Canceller.** Deliberately seeks out cancel, delete, remove, or unsubscribe actions and carries them through, then verifies that the removal took effect everywhere and that undo or a trash brings everything back. |
| `della` | challenge | **The Decliner.** Gets to a real confirmation step for something consequential (delete, checkout, cancel) and backs out at the last moment, checking that nothing was committed anyway.                                   |
| `ezra`  | journey   | **The Exporter.** Triggers a real file download or export, confirms that a real, non-empty file was produced, and compares what is in it with what the page shows.                                                        |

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

| Persona | Intent    | Focus                                                                                                                                                                                                                              |
| ------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owen`  | challenge | **The Outsider.** Never logs in and tries to reach protected pages or API endpoints directly by URL, checking that anonymous access is actually blocked, not just hidden from navigation.                                          |
| `iris`  | challenge | **The ID Swapper.** As an ordinary logged-in user, tries a neighboring resource ID (horizontal/IDOR), an admin-looking URL it was never linked to (vertical/privilege escalation), or the address of a record that does not exist. |
| `gail`  | challenge | **The Gatecrasher.** As an ordinary logged-in user, tries to reach a plan-gated, trial-expired, or quota-limited feature directly, checking whether the limit is enforced server-side or only hidden in the UI.                    |
| `eli`   | journey   | **The Expirer.** Removes the login mid-flow (a cookie or a stored token) to simulate an expired session, then checks whether the app notices and recovers cleanly instead of silently acting on stale state.                       |

### Reliability

Does it survive interruptions, repeated actions and failures?

| Persona | Intent    | Focus                                                                                                                                                                                                                              |
| ------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `blake` | journey   | **The Backtracker.** Disrupts itself mid-flow with back/forward/reload/reopen-browser or a direct deep-link, then checks what survived, was lost, or got duplicated.                                                               |
| `riley` | challenge | **The Rusher.** Fires the same action rapidly back-to-back via the `burst` tool, from a double click to a stuck key, checking for a duplicate, a false error, or a control that stayed active when it should have disabled itself. |
| `talia` | challenge | **The Two-Tabber.** Edits and saves the same record from two open tabs of the same session, checking whether the second save detects the conflict or silently overwrites the first.                                                |
| `gabe`  | challenge | **The Glitch.** Injects a targeted network failure (500, timeout, offline, malformed) or a full connectivity drop before a real request and checks whether the app recovers cleanly or ends up broken or duplicated.               |
| `lena`  | journey   | **The Laggard.** Injects realistic network latency before a real request and checks loading states, duplicate submissions, and whether the result lands exactly once.                                                              |

`uma` needs no files from you: Appwalk offers it its own [sample files](commands.md#browser-actions), valid and problematic ones. When your application expects a certain content, such as an import of its own format, put such files into the upload directory (`./agent-inputs/uploads` by default, or `--uploads-dir`). The agent is told which files exist and picks by name and size, so descriptive names such as `empty-import.csv` help.

What holds for your application only, such as the right tax rate, belongs into its [expectations](#expectations), and what is wrong on any page, such as a page wider than the screen, Appwalk [confirms by itself](reports.md#faulty-pages) whichever persona comes across it.

The persona list is intentionally finite and explicit. A target application does not need to support every persona; a persona should adapt to the application and report when its defining surface does not exist instead of inventing one.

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

An expectation is not a standalone login or journey command. It is a condition Appwalk checks after the current flow has actually performed the behavior described by the expectation. A read-only page or a matching heading from an existing record does not prove that a create, submit, update, complete, or confirm operation happened. The report records whether each expectation was `met`, `violated`, or `unknown`, and where it was observed.
