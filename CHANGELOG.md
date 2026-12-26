# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). This project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html); while the version is below `1.0.0`, a breaking change is released as a `minor` bump rather than a `major` one.

Entries below are generated and maintained by [release-please](https://github.com/googleapis/release-please) from Conventional Commits PR titles. See [CONTRIBUTING.md](.github/CONTRIBUTING.md).

## [0.4.0](https://github.com/kubstack/appwalk/compare/v0.3.1...v0.4.0) (2026-12-26)


### ⚠ BREAKING CHANGES

* resolve paths in a config file against that file ([#57](https://github.com/kubstack/appwalk/issues/57))
* reject unknown options and URLs with credentials ([#57](https://github.com/kubstack/appwalk/issues/57))
* named accounts for runs ([#57](https://github.com/kubstack/appwalk/issues/57))
* treat a failed or empty download as a failed action ([#57](https://github.com/kubstack/appwalk/issues/57))
* A download that fails, stalls or produces an empty file is a failed action.

### Features

* add `--help`, `--version`, `--name=value` and `--quiet`, and accept the URL anywhere on the command line ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* add `--uploads-dir` / `uploads.dir`; uploaded files are copied next to the generated suite ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* apply URL rules to WebSocket connections, and report a redirect that carried a request past a block rule ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* capture JSON from allowed sibling origins for response scenarios ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* end a run cancelled with Ctrl+C or SIGTERM with a partial report (exit 130 / 143) ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* generate label, placeholder, alt-text and title locators, and use each run's device preset in generated tests ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* limit `navigate` and `apiRequest` to the application's origins, extended with `--allow-origin` / `safety.allowOrigins`, in exploration and in generated tests ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* named accounts for runs ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* only GET, HEAD, OPTIONS and QUERY pass the safety guard by default ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* reject unknown options and URLs with credentials ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* resolve paths in a config file against that file ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* show replay failures, findings and stop reasons in the HTML report, worded the same as the terminal summary ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* start every flow from one baseline taken right after login, in exploration, replay and generated tests ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* store login values as credential references; replay runs the real steps and generated tests call `credentials()` ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* tell the agent after every action how much of its step budget is left ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* treat a failed or empty download as a failed action ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))


### Bug Fixes

* compare a URL rule with the address both without and with its query ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* count a blocked write to another site (analytics, an error tracker) neither against a run nor against its replay; what a URL rule blocks always counts ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* count a failed request once, with its address ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* mark page content so the model never treats it as instructions ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* match response-scenario fixtures by canonical URL and occurrence order ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* offer each control a locator that finds it alone, named by the text it shows ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* one retry policy for every provider (429 and 529, retry-after and reset headers, real timeouts); OpenAI and Grok answer every tool call; Ollama can be cancelled and times out ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* redact encoded secrets, JSON Web Tokens, more sensitive query names and the secret values of a stored session, and strip terminal control characters ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* report a check Playwright cannot make on an element as unknown with the reason, and remember an element a check waited for as seen ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* say when a navigated address starts a file download ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))
* skip a generated test whose steps used a redacted value, also inside an address ([#57](https://github.com/kubstack/appwalk/issues/57)) ([8bfb726](https://github.com/kubstack/appwalk/commit/8bfb72616c2d50fe04c68ff2e0cd7e34be0038ac))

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
