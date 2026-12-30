# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). This project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html); while the version is below `1.0.0`, a breaking change is released as a `minor` bump rather than a `major` one.

Entries below are generated and maintained by [release-please](https://github.com/googleapis/release-please) from Conventional Commits PR titles. See [CONTRIBUTING.md](.github/CONTRIBUTING.md).

## [0.9.0](https://github.com/kubstack/appwalk/compare/v0.8.0...v0.9.0) (2026-12-30)


### Features

* add the persona clara, who judges how the application looks and feels to use ([#83](https://github.com/kubstack/appwalk/issues/83)) ([8fe14f7](https://github.com/kubstack/appwalk/commit/8fe14f7af157418674cc9a6f27e05cd8faab6637))
* add the persona theo, who checks dates and times ([e19aa31](https://github.com/kubstack/appwalk/commit/e19aa313453a90c0c75f5461aa1b9d6b3f5bb230))
* check that a key keeps the keyboard focus ([#89](https://github.com/kubstack/appwalk/issues/89)) ([e9521b7](https://github.com/kubstack/appwalk/commit/e9521b7d5f31685985ea937a48079621c7b7a155))
* have Freddie try only spaces in a required field ([#86](https://github.com/kubstack/appwalk/issues/86)) ([cafa60a](https://github.com/kubstack/appwalk/commit/cafa60a8390907d804c44c04048ba41b201bb253)), refs [#85](https://github.com/kubstack/appwalk/issues/85)
* let the assistant of a chat sign in step by step ([#90](https://github.com/kubstack/appwalk/issues/90)) ([7dbbe49](https://github.com/kubstack/appwalk/commit/7dbbe491cd870b0d9b61d8556f3833a71d2d4814))
* make report.html easier to read ([#100](https://github.com/kubstack/appwalk/issues/100)) ([09fb3dd](https://github.com/kubstack/appwalk/commit/09fb3ddd5380e4990731fa99fe2ffdc157051f17))
* name what the safety policy stopped, and let `safety.ignoreBlocked` list addresses nothing depends on ([#82](https://github.com/kubstack/appwalk/issues/82)) ([910b84d](https://github.com/kubstack/appwalk/commit/910b84d0db94bd1fc282b1ecb450d356ede4550e))
* repeat the browser's own message when it refuses a form ([#82](https://github.com/kubstack/appwalk/issues/82)) ([910b84d](https://github.com/kubstack/appwalk/commit/910b84d0db94bd1fc282b1ecb450d356ede4550e))
* report words and numbers broken in the middle ([#107](https://github.com/kubstack/appwalk/issues/107)) ([7aef66d](https://github.com/kubstack/appwalk/commit/7aef66dc64d765809773a873ea6233212a752e6f))
* say in the report when a replay failed because the data had already changed ([#91](https://github.com/kubstack/appwalk/issues/91)) ([17d8b7b](https://github.com/kubstack/appwalk/commit/17d8b7b706d37e0225b3a7156ead779ff2552718))
* sign in where the username and the password are asked one after the other ([#90](https://github.com/kubstack/appwalk/issues/90)) ([7dbbe49](https://github.com/kubstack/appwalk/commit/7dbbe491cd870b0d9b61d8556f3833a71d2d4814))


### Bug Fixes

* accept quoted JSON in commands typed into a chat walk ([#90](https://github.com/kubstack/appwalk/issues/90)) ([7dbbe49](https://github.com/kubstack/appwalk/commit/7dbbe491cd870b0d9b61d8556f3833a71d2d4814))
* always hand over the original report of a walk in a chat and offer its tests ([#82](https://github.com/kubstack/appwalk/issues/82)) ([910b84d](https://github.com/kubstack/appwalk/commit/910b84d0db94bd1fc282b1ecb450d356ede4550e))
* ask about a flow that is said to be fine although its last check failed ([e19aa31](https://github.com/kubstack/appwalk/commit/e19aa313453a90c0c75f5461aa1b9d6b3f5bb230))
* check an SVG image like any other element ([#82](https://github.com/kubstack/appwalk/issues/82)) ([910b84d](https://github.com/kubstack/appwalk/commit/910b84d0db94bd1fc282b1ecb450d356ede4550e))
* confirm a page that answers with a server error as a problem ([4c5335c](https://github.com/kubstack/appwalk/commit/4c5335cff988023e00c48640c0673c617c187055))
* do not call a status that was shown and is gone a failed expectation ([#94](https://github.com/kubstack/appwalk/issues/94)) ([4fb091e](https://github.com/kubstack/appwalk/commit/4fb091e9e346526286ee46a9419f9082978488d7))
* do not confirm a flow in which the persona could not test anything ([4c5335c](https://github.com/kubstack/appwalk/commit/4c5335cff988023e00c48640c0673c617c187055))
* do not report a fault when a page was only too slow to be measured ([#101](https://github.com/kubstack/appwalk/issues/101)) ([bfe825d](https://github.com/kubstack/appwalk/commit/bfe825d6c3e472afc0e3c4eee6b353ebe969093d))
* do not take a page that asks for a code for a completed login ([#90](https://github.com/kubstack/appwalk/issues/90)) ([7dbbe49](https://github.com/kubstack/appwalk/commit/7dbbe491cd870b0d9b61d8556f3833a71d2d4814))
* do not take an action for failed while the page is busy with it ([#112](https://github.com/kubstack/appwalk/issues/112)) ([44eada3](https://github.com/kubstack/appwalk/commit/44eada3606b29ce0cc2de0752d63e09dd27f37d4))
* find elements named by a relative time again in replay and generated tests ([e19aa31](https://github.com/kubstack/appwalk/commit/e19aa313453a90c0c75f5461aa1b9d6b3f5bb230))
* keep a mistaken check of a user's expectation out of the test ([#95](https://github.com/kubstack/appwalk/issues/95)) ([a27d978](https://github.com/kubstack/appwalk/commit/a27d9784ca2894173317ae9d9a050a564d461eb4))
* keep late commands for one persona from ending the next one ([#97](https://github.com/kubstack/appwalk/issues/97)) ([8201f70](https://github.com/kubstack/appwalk/commit/8201f70865d956fb8422cd8276d68323149ebe4e))
* keep only the checks that show the problem in its generated test ([#89](https://github.com/kubstack/appwalk/issues/89)) ([e9521b7](https://github.com/kubstack/appwalk/commit/e9521b7d5f31685985ea937a48079621c7b7a155))
* keep the login name in start addresses and notice a refused login ([#114](https://github.com/kubstack/appwalk/issues/114)) ([ea5d822](https://github.com/kubstack/appwalk/commit/ea5d82207a2b9985bac5d5c24d32beaa883db2a2))
* leave numbers open in a test when its flow only opened pages ([#99](https://github.com/kubstack/appwalk/issues/99)) ([77d49a3](https://github.com/kubstack/appwalk/commit/77d49a3b3308b40defebb1c8d7da6755485f6266))
* list elements under the role Playwright finds them by ([#89](https://github.com/kubstack/appwalk/issues/89)) ([e9521b7](https://github.com/kubstack/appwalk/commit/e9521b7d5f31685985ea937a48079621c7b7a155))
* list the elements nearest to what the screen shows on long pages ([#89](https://github.com/kubstack/appwalk/issues/89)) ([e9521b7](https://github.com/kubstack/appwalk/commit/e9521b7d5f31685985ea937a48079621c7b7a155))
* make the installed package five times smaller ([#106](https://github.com/kubstack/appwalk/issues/106)) ([30d6a9a](https://github.com/kubstack/appwalk/commit/30d6a9af82e16b95a9dd750982fd5ffa2d8eca0f))
* read Gemini's answers, and update the dependencies ([#102](https://github.com/kubstack/appwalk/issues/102)) ([7dd4f2d](https://github.com/kubstack/appwalk/commit/7dd4f2d1021f449faabb3b19d1d47b8569fbfe94))
* read long pages with repeated buttons up to four times faster ([#103](https://github.com/kubstack/appwalk/issues/103)) ([217a15e](https://github.com/kubstack/appwalk/commit/217a15ed732505cd622e12bc804ca6368e31ad36))
* report a faulty page once, with the screen width and what sticks out ([#89](https://github.com/kubstack/appwalk/issues/89)) ([e9521b7](https://github.com/kubstack/appwalk/commit/e9521b7d5f31685985ea937a48079621c7b7a155))
* say how to let through what the safety policy stopped ([#93](https://github.com/kubstack/appwalk/issues/93)) ([41e7ea0](https://github.com/kubstack/appwalk/commit/41e7ea06d405675ddb07dacd9b9b0014e139f9a0))
* wait for new tabs in generated tests, and repeat the page after a failed action ([#108](https://github.com/kubstack/appwalk/issues/108)) ([34dd59e](https://github.com/kubstack/appwalk/commit/34dd59e3319a45d7cb3e2a163c34cd2e02aa5e2a))


### Performance Improvements

* load only what a chat command needs ([#104](https://github.com/kubstack/appwalk/issues/104)) ([f0e6628](https://github.com/kubstack/appwalk/commit/f0e6628bd479f63c166c9074d04c54f132ddb880))

## [0.8.0](https://github.com/kubstack/appwalk/compare/v0.7.0...v0.8.0) (2026-12-28)


### Features

* add the personas audrey, finn, logan, paige and sam ([c752a42](https://github.com/kubstack/appwalk/commit/c752a422077cdd02e1a0e0a085c1433b1faef6f6))
* check that a page does not scroll sideways with `fitsWidth` ([ce4cd6c](https://github.com/kubstack/appwalk/commit/ce4cd6c796587832778be5b586bf97c5d2daf072))
* give each chat its own walk and let pages load only from named sites with `safety.loadOnlyFrom` ([ce4cd6c](https://github.com/kubstack/appwalk/commit/ce4cd6c796587832778be5b586bf97c5d2daf072))
* let a run explore signed out with `account: nobody` ([c752a42](https://github.com/kubstack/appwalk/commit/c752a422077cdd02e1a0e0a085c1433b1faef6f6))
* show in the report what was reproduced, what has a test and that the test was not run yet ([ce4cd6c](https://github.com/kubstack/appwalk/commit/ce4cd6c796587832778be5b586bf97c5d2daf072))


### Bug Fixes

* confirm a checked flow even without the action its persona is known for ([ce4cd6c](https://github.com/kubstack/appwalk/commit/ce4cd6c796587832778be5b586bf97c5d2daf072))
* do not report a key pressed on the page itself as an unreachable control ([ce4cd6c](https://github.com/kubstack/appwalk/commit/ce4cd6c796587832778be5b586bf97c5d2daf072))
* give a replayed step the time the application had while it was explored ([ce4cd6c](https://github.com/kubstack/appwalk/commit/ce4cd6c796587832778be5b586bf97c5d2daf072))
* keep owen signed out when a login is given ([c752a42](https://github.com/kubstack/appwalk/commit/c752a422077cdd02e1a0e0a085c1433b1faef6f6))
* let the test of a problem check only the problem ([ce4cd6c](https://github.com/kubstack/appwalk/commit/ce4cd6c796587832778be5b586bf97c5d2daf072))
* let two walks install the browser at the same time ([ce4cd6c](https://github.com/kubstack/appwalk/commit/ce4cd6c796587832778be5b586bf97c5d2daf072))
* open a page that never finishes loading ([ce4cd6c](https://github.com/kubstack/appwalk/commit/ce4cd6c796587832778be5b586bf97c5d2daf072))
* read a page only once the data and code it asked for have arrived ([ce4cd6c](https://github.com/kubstack/appwalk/commit/ce4cd6c796587832778be5b586bf97c5d2daf072))
* record a flow that ends early or uses up its actions, and list steps without a result in the report ([ce4cd6c](https://github.com/kubstack/appwalk/commit/ce4cd6c796587832778be5b586bf97c5d2daf072))

## [0.7.0](https://github.com/kubstack/appwalk/compare/v0.6.2...v0.7.0) (2026-12-28)


### Features

* confirm pages that show NaN, [object Object] or Invalid Date ([#76](https://github.com/kubstack/appwalk/issues/76)) ([668b11a](https://github.com/kubstack/appwalk/commit/668b11a664b99d7d4b5ab6ac7f81fac0f4091a54))
* confirm results that break an expectation of the user ([#77](https://github.com/kubstack/appwalk/issues/77)) ([f6446ab](https://github.com/kubstack/appwalk/commit/f6446ab4120bcf9fda46100e62e9c908389f234d))
* group the personas by the question they answer and sharpen their briefs ([#78](https://github.com/kubstack/appwalk/issues/78)) ([5d93ddb](https://github.com/kubstack/appwalk/commit/5d93ddb82828de3bb93e570447ba30311d7ce00c))


### Bug Fixes

* confirm pages that are too wide or empty and make generated tests hold on a fresh app ([#73](https://github.com/kubstack/appwalk/issues/73)) ([e45ec01](https://github.com/kubstack/appwalk/commit/e45ec017f0aff69f8405ac8b3846040f3978ba19))
* repeat flows across slow logins, sign-outs and texts shown in pieces ([#75](https://github.com/kubstack/appwalk/issues/75)) ([d8f9682](https://github.com/kubstack/appwalk/commit/d8f9682549c64a696e5da6df649a29ef8759c238))

## [0.6.2](https://github.com/kubstack/appwalk/compare/v0.6.1...v0.6.2) (2026-12-28)


### Bug Fixes

* let copy buttons work in runs and generated tests ([1ffbc43](https://github.com/kubstack/appwalk/commit/1ffbc436b5889c180cb9749f751a9d0029500258))
* repeat problems shown by a failed check and keep their steps apart ([1ffbc43](https://github.com/kubstack/appwalk/commit/1ffbc436b5889c180cb9749f751a9d0029500258))

## [0.6.1](https://github.com/kubstack/appwalk/compare/v0.6.0...v0.6.1) (2026-12-28)


### Bug Fixes

* make a walk in ChatGPT start and correct what the first walk in Claude found ([#68](https://github.com/kubstack/appwalk/issues/68)) ([6939a10](https://github.com/kubstack/appwalk/commit/6939a100f24548ffdbeba942f0d2aae903db8073))

## [0.6.0](https://github.com/kubstack/appwalk/compare/v0.5.2...v0.6.0) (2026-12-28)


### Features

* explore from a chat without an API key ([#66](https://github.com/kubstack/appwalk/issues/66)) ([233dbf8](https://github.com/kubstack/appwalk/commit/233dbf83b08915cc5fb63ea48173bfc0d66d2213))

## [0.5.2](https://github.com/kubstack/appwalk/compare/v0.5.1...v0.5.2) (2026-12-27)


### Bug Fixes

* make report verdicts agree and let tests catch reported problems ([#64](https://github.com/kubstack/appwalk/issues/64)) ([3befedd](https://github.com/kubstack/appwalk/commit/3befedd50d4a14d9cf1240cbf0d7f8d558efeb1d))

## [0.5.1](https://github.com/kubstack/appwalk/compare/v0.5.0...v0.5.1) (2026-12-27)


### Bug Fixes

* add each flow's generated test, the persona descriptions and the details of response variants to report.json ([4a13b7f](https://github.com/kubstack/appwalk/commit/4a13b7fe0c23510cb163ff89034270aa288be859))
* redesign report.html, with separate pages for problems, personas, tests, response variants and coverage ([4a13b7f](https://github.com/kubstack/appwalk/commit/4a13b7fe0c23510cb163ff89034270aa288be859))

## [0.5.0](https://github.com/kubstack/appwalk/compare/v0.4.0...v0.5.0) (2026-12-27)


### ⚠ BREAKING CHANGES

* report suspected problems and stop reporting correct refusals ([#59](https://github.com/kubstack/appwalk/issues/59))

### Features

* report suspected problems and stop reporting correct refusals ([#59](https://github.com/kubstack/appwalk/issues/59)) ([9fc8cbd](https://github.com/kubstack/appwalk/commit/9fc8cbd6019895e194b1ddf590646532ba00d304))

## [0.4.0](https://github.com/kubstack/appwalk/compare/v0.3.1...v0.4.0) (2026-12-26)

A broad hardening release: safer defaults, replay that reproduces what exploration did, and a stricter command line. All changes landed in [#57](https://github.com/kubstack/appwalk/issues/57) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac)).

### ⚠ BREAKING CHANGES

* Only `GET`, `HEAD`, `OPTIONS` and `QUERY` pass the safety guard by default. `--block-methods` and `safety.blockMethods` are removed: set `allowDestructive`, or let one address through with a URL `allow` rule.
* Paths written in a config file (`output`, `storageState`, `safety.config`, `uploads.dir`) resolve against the config file, not the working directory.
* Unknown options, options a command does not take, empty values, and URLs containing a username or password are errors.
* A `${VAR}` reference in a config file must name an environment variable that is set; `$${VAR}` writes the text literally.
* Per-run `email`, `password` and `storageState` under `runs` are replaced by named `accounts` and `runs[].account`.
* The discovery manifest is version 3 and no longer stores a storage-state path, so `generate` needs `--storage-state` or `accounts` again.
* A download that fails, stalls or produces an empty file is a failed action.

### Features

* **Allowed origins:** `navigate` and `apiRequest` are limited to the application's origin and the ones in `--allow-origin` / `safety.allowOrigins`, in exploration and in generated tests. Response scenarios capture JSON from those origins too, so a sibling API can be varied.
* **Accounts:** named `accounts`, each a login or a stored session, and `runs[].account` to run personas side by side.
* **Credentials:** login values are stored as references; replay runs the real steps and generated tests call `credentials()`.
* **One starting point:** every flow starts from one baseline taken right after login, in exploration, replay and generated tests.
* **Uploads:** `--uploads-dir` / `uploads.dir`; uploaded files are copied next to the generated suite.
* **Safety rules:** URL rules apply to WebSocket connections, and a redirect that carried a request past a block rule is reported.
* **Agent:** after every action the agent is told how much of its step budget is left; personas can withhold tools (Kai gets no click).
* **Cancelling:** Ctrl+C or SIGTERM ends the run as cancelled with a partial report (exit 130 / 143).
* **CLI:** `--help`, `--version`, `--name=value` and `--quiet`; the URL may appear anywhere on the command line.
* **Generated tests:** label, placeholder, alt-text and title locators, and each run's device preset.
* **Report:** the HTML report shows replay failures, findings and stop reasons, worded the same as the terminal summary.

### Bug Fixes

* **Blocked requests:** a blocked write to another site (analytics, an error tracker) is still stopped but no longer counts against a run or keeps its replay from being confirmed; what a URL rule blocks always counts.
* **URL rules:** a rule matches the address without its query or with it.
* **Prompt injection:** page content is marked so the model never treats it as instructions.
* **Redaction:** encoded secrets, JSON Web Tokens, more sensitive query names and the secret values of a stored session are redacted, without blanking the application's ordinary stored data; terminal control characters are stripped.
* **Checks:** a check Playwright cannot make on an element is reported as unknown with the reason, and an element a check waited for counts as seen for a later absence check.
* **Locators:** each control is offered a locator that finds it alone, named by the text it shows, not by stylesheet or script source.
* **Evidence:** a failed request is counted once, with its address.
* **Providers:** one retry policy (429 and 529, retry-after and reset headers, real timeouts); OpenAI and Grok answer every tool call; Ollama can be cancelled and times out.
* **Response scenarios:** fixtures are matched by canonical URL and occurrence order.
* **Code generation:** a test whose steps used a redacted value, also inside an address, is generated as `test.fixme`; a repeated test title is numbered.
* **Navigation:** an address that starts a file download says so instead of failing silently.

## [0.3.1](https://github.com/kubstack/appwalk/compare/v0.3.0...v0.3.1) (2026-11-27)


### Bug Fixes

* **deps:** update dependencies ([#42](https://github.com/kubstack/appwalk/issues/42)) ([dd94937](https://github.com/kubstack/appwalk/commit/dd94937262d397d873e752217dc6e4b83d185340))

## [0.3.0](https://github.com/kubstack/appwalk/compare/v0.2.3...v0.3.0) (2026-09-08)


### Features

* harden replay-based regression coverage and split large source files ([#27](https://github.com/kubstack/appwalk/issues/27)) ([ad712b5](https://github.com/kubstack/appwalk/commit/ad712b5813250b72b523d47545e49a3455861647))

## [0.2.3](https://github.com/kubstack/appwalk/compare/v0.2.2...v0.2.3) (2026-09-08)


### Bug Fixes

* clarify npm package usage ([#25](https://github.com/kubstack/appwalk/issues/25)) ([ff53971](https://github.com/kubstack/appwalk/commit/ff53971ad3d26b6a07e50a965241fc1f8282ffb0))

## [0.2.2](https://github.com/kubstack/appwalk/compare/v0.2.1...v0.2.2) (2026-09-07)


### Bug Fixes

* align blocked-methods list in the Coverage tab's safety note ([#21](https://github.com/kubstack/appwalk/issues/21)) ([6e6383b](https://github.com/kubstack/appwalk/commit/6e6383bb406910a04746495242f95852d76d4aa0))

## [0.2.1](https://github.com/kubstack/appwalk/compare/v0.2.0...v0.2.1) (2026-09-07)


### Bug Fixes

* align documented browser install command with appwalk's playwright version ([#19](https://github.com/kubstack/appwalk/issues/19)) ([fd66fb7](https://github.com/kubstack/appwalk/commit/fd66fb717f69960b8acbe8d296358929921d95a8))

## [0.2.0](https://github.com/kubstack/appwalk/compare/v0.1.0...v0.2.0) (2026-09-07)


### Features

* switch npm publish to trusted publishing (OIDC) ([#14](https://github.com/kubstack/appwalk/issues/14)) ([34411fa](https://github.com/kubstack/appwalk/commit/34411fa09ffde6b8d24ba8ff916c404e4ebc943b))

## [0.1.0](https://github.com/kubstack/appwalk/releases/tag/appwalk-v0.1.0) (2026-09-07)

Initial public release.

Appwalk is a BYOK CLI that drives a real browser through your app with an AI agent, verifies what it finds, and generates Playwright regression tests from the confirmed flows.

### Highlights

* AI-driven exploration of a running app via Playwright, with configurable personas for different user behaviors and device presets
* Concurrent, multi-persona coverage runs, including per-run authentication overrides and shared or per-persona credentials
* Verified flow generation: expectations, network evidence, and visual/consistency checks are confirmed before a flow becomes a test
* Generated Playwright test suites with shared fixtures and credential helpers
* HTML reporting with flow summaries, report metadata, and a coverage view
* Support for Anthropic, OpenAI, and Google Gemini as providers
* Safety guardrails for destructive actions, request redaction, and upload/URL validation
* Rate limit handling with retries and `AbortSignal` support for provider requests

## [Unreleased]
