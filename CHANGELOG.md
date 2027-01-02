# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). This project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html); while the version is below `1.0.0`, a breaking change is released as a `minor` bump rather than a `major` one.

Entries below are generated and maintained by [release-please](https://github.com/googleapis/release-please) from Conventional Commits PR titles. See [CONTRIBUTING.md](.github/CONTRIBUTING.md).

## [0.12.0](https://github.com/kubstack/appwalk/compare/v0.11.0...v0.12.0) (2027-01-02)


### Features

* restore the data before every flow ([#180](https://github.com/kubstack/appwalk/issues/180)) ([054032b](https://github.com/kubstack/appwalk/commit/054032b7a6ee4bdf848f290d67517ba98ba646f2)), refs [#178](https://github.com/kubstack/appwalk/issues/178)


### Bug Fixes

* give the right command when a browser is missing, and in a chat before the setup ([#204](https://github.com/kubstack/appwalk/issues/204)) ([38353e2](https://github.com/kubstack/appwalk/commit/38353e21706affba5f97992e7ffb5e4f47477fc3))
* keep the permissions of the Playwright config in generated tests ([#206](https://github.com/kubstack/appwalk/issues/206)) ([a402341](https://github.com/kubstack/appwalk/commit/a40234145d7cef1a8d84a3cd727682f654481916))
* say in the log that coverage is incomplete only when the report does ([#205](https://github.com/kubstack/appwalk/issues/205)) ([2f1d52d](https://github.com/kubstack/appwalk/commit/2f1d52de513e0840dbdfbc5dc03b1f484871e7e0))
* tell that a button is covered when a fixed bar never leaves it ([#199](https://github.com/kubstack/appwalk/issues/199)) ([95e1896](https://github.com/kubstack/appwalk/commit/95e1896c9ac4d6d1c65bbaeed3bdc63e94183186))

## [0.11.0](https://github.com/kubstack/appwalk/compare/v0.10.3...v0.11.0) (2027-01-02)


### Changed behaviour

* The generated tests are in two files instead of `discovered.spec.ts`: `working.spec.ts` has the tests of what worked, `broken.spec.ts` those of the problems, which fail until the problem is fixed. To run both at once, add `--workers=1`. In `report.json` they are in `artifacts.tests`, which replaces `artifacts.testSuite`. See [Two files with tests](https://github.com/kubstack/appwalk/blob/main/docs/reports.md#two-files-with-tests).
* A persona that finished everything the scope asked for no longer counts as unfinished because it could not start one more flow. A run that ended with exit code `3` only because of that now ends with `0`.


### Features

* check a walk again without a model, and keep tests of problems apart ([#192](https://github.com/kubstack/appwalk/issues/192), [#197](https://github.com/kubstack/appwalk/issues/197)) ([3ef34db](https://github.com/kubstack/appwalk/commit/3ef34db6344512eaaab2c1a45d02d97f9ff491d5))
* show the plugin in ChatGPT with its icon, and attach it to each release as a zip ([#194](https://github.com/kubstack/appwalk/issues/194)) ([1434dab](https://github.com/kubstack/appwalk/commit/1434dabdd9c528851177689e28a894751c711d2c))


### Bug Fixes

* count a persona that finished the whole scope as finished ([#196](https://github.com/kubstack/appwalk/issues/196)) ([98ec126](https://github.com/kubstack/appwalk/commit/98ec1262768698435777e63f3a52c9f6a35a1f63))

## [0.10.3](https://github.com/kubstack/appwalk/compare/v0.10.2...v0.10.3) (2027-01-01)


### Changed behaviour

* A confirmed problem that the application should have refused, such as another customer's order that opens, now gets a generated test too. It fails until the problem is fixed, so a suite you generate again may have more failing tests than before. See [Reports](https://github.com/kubstack/appwalk/blob/main/docs/reports.md).
* Generated tests of one account sign in once and go on from that login, instead of signing in for every test. They sign in again when the application asks for it.
* A key in the address, such as `?access=...`, is no longer written into the generated tests. They read it from `.secrets.json` beside them, or from `APPWALK_ADDRESS_<PARAMETER>` in CI. See [A key in the address](https://github.com/kubstack/appwalk/blob/main/docs/configuration.md#a-key-in-the-address).
* Errors on a page of another site, such as one that a link opened, no longer count against the application, so a run that used to end as inconclusive because of them may now pass.


### Bug Fixes

* judge a login only after the application has answered it ([#170](https://github.com/kubstack/appwalk/issues/170)) ([ad28bbc](https://github.com/kubstack/appwalk/commit/ad28bbca502b1136303ecefc490a23b5a33ed8da))
* leave errors of another site's page out of the application's results ([#189](https://github.com/kubstack/appwalk/issues/189)) ([552a5a6](https://github.com/kubstack/appwalk/commit/552a5a6bec832a91f9b7c280cf706ecffad542e6)), refs [#187](https://github.com/kubstack/appwalk/issues/187)
* let a page settle after it opens and press keys in a generated test as the run did ([#177](https://github.com/kubstack/appwalk/issues/177)) ([5a79bae](https://github.com/kubstack/appwalk/commit/5a79bae6a32484a75c2458365529512c4a5d7cf3))
* notice an application with one address also when pages are opened ([#176](https://github.com/kubstack/appwalk/issues/176)) ([fe8dd5c](https://github.com/kubstack/appwalk/commit/fe8dd5c146f32044bee173f1ba221612819608a7))
* open the given address first in every test and keep a key in it out of the files ([#171](https://github.com/kubstack/appwalk/issues/171)) ([8e1819c](https://github.com/kubstack/appwalk/commit/8e1819cbf0f5bcd6a36b23e775ae1c9afc91ec84))
* see what a page shows in an element without a box of its own ([#168](https://github.com/kubstack/appwalk/issues/168)) ([782f78c](https://github.com/kubstack/appwalk/commit/782f78c368a4e9dd4bb2c14195b0952361150243))
* sign in once for the generated tests of an account ([#174](https://github.com/kubstack/appwalk/issues/174)) ([d7557ea](https://github.com/kubstack/appwalk/commit/d7557eac0e080a602ba4d68534df951b54d51537))
* write a test for a confirmed problem the application should have refused ([#190](https://github.com/kubstack/appwalk/issues/190)) ([b267f10](https://github.com/kubstack/appwalk/commit/b267f10fc1745f6327528918272486409c4540b2)), refs [#188](https://github.com/kubstack/appwalk/issues/188)

## [0.10.2](https://github.com/kubstack/appwalk/compare/v0.10.1...v0.10.2) (2027-01-01)


### Changed behaviour

* A run that left a part of the scope unfinished, or an expectation that nobody verified, now ends as inconclusive with exit code `3`. It used to end with `0`, so a CI job that passed until now may fail. See [Exit codes](https://github.com/kubstack/appwalk/blob/main/docs/reports.md#exit-codes).
* Appwalk signs in, types and uploads only on the site of the application. When your login or another part of it is on a different site, name that site in `safety.allowOrigins` or `--allow-origin`. See [Safety](https://github.com/kubstack/appwalk/blob/main/docs/configuration.md#safety).
* In a chat, the login is deleted once the walk has finished with a result. Another walk needs it again.


### Bug Fixes

* check that a count changed, not its exact number ([#157](https://github.com/kubstack/appwalk/issues/157)) ([e8f630d](https://github.com/kubstack/appwalk/commit/e8f630d076efd657c6cbd96d1a4559746c6f654e))
* confirm only problems that repeat, and test what a flow really showed ([#151](https://github.com/kubstack/appwalk/issues/151)) ([15c9893](https://github.com/kubstack/appwalk/commit/15c9893f881f8b9f0c71ca254900f7245372e298))
* confirm response variants of flows that go on in another tab, and give each part of the engine one place ([#152](https://github.com/kubstack/appwalk/issues/152)) ([77d4a07](https://github.com/kubstack/appwalk/commit/77d4a07dcb730d20ec62d8f90f62f67f17486864))
* find a button whose name holds a count after the count has changed ([#155](https://github.com/kubstack/appwalk/issues/155)) ([7025b7e](https://github.com/kubstack/appwalk/commit/7025b7e45e18903c153e35c393ffb8d16cb1c79c))
* find a text that goes over several elements ([#154](https://github.com/kubstack/appwalk/issues/154)) ([c683854](https://github.com/kubstack/appwalk/commit/c683854e60f7be5b448aa4f10119a8a7602cb13f))
* hold the safety rules, logins and page content to stricter limits ([#150](https://github.com/kubstack/appwalk/issues/150)) ([18ae306](https://github.com/kubstack/appwalk/commit/18ae306238a49d9deb0bbebd98a8e92d4b99d458))
* let generated tests run in CommonJS projects too ([#146](https://github.com/kubstack/appwalk/issues/146)) ([add9ae1](https://github.com/kubstack/appwalk/commit/add9ae150fa396590dd5e0a4f23f3e4c76112ad2))
* report pages that crash or freeze, and keep a run's results when something breaks ([#153](https://github.com/kubstack/appwalk/issues/153)) ([bfe85c5](https://github.com/kubstack/appwalk/commit/bfe85c55667a25c9368d1f3c27d15ae629534771))
* say how to allow a site in the chat before a walk is prepared ([#145](https://github.com/kubstack/appwalk/issues/145)) ([dcacfaa](https://github.com/kubstack/appwalk/commit/dcacfaa7d3ebaab184784c56ff5791d1c0d04e76))
* say what a walk that only reads did not try ([#149](https://github.com/kubstack/appwalk/issues/149)) ([75b4527](https://github.com/kubstack/appwalk/commit/75b4527d625958595c3d43496423f369fcb48384))
* say what of the request a walk did not finish or verify ([#156](https://github.com/kubstack/appwalk/issues/156)) ([f15e1f5](https://github.com/kubstack/appwalk/commit/f15e1f5c6ef02b2574e2bde7141e238ac09e1241))
* tell the user at once what they can decide about a walk ([#148](https://github.com/kubstack/appwalk/issues/148)) ([81980c8](https://github.com/kubstack/appwalk/commit/81980c82b61ecfc02d83297a162a165aecf9e153))
* wait for a search that starts late after a text was filled in ([#160](https://github.com/kubstack/appwalk/issues/160)) ([e3b5b7a](https://github.com/kubstack/appwalk/commit/e3b5b7af8f4c5f468f736593f40dfd7145e62c9f))

## [0.10.1](https://github.com/kubstack/appwalk/compare/v0.10.0...v0.10.1) (2026-12-31)


### Bug Fixes

* ask before personas that test access, and say in the plugin what happens with a login ([#143](https://github.com/kubstack/appwalk/issues/143)) ([688b572](https://github.com/kubstack/appwalk/commit/688b572c705b548bcae9adb684942e19d4600941))

## [0.10.0](https://github.com/kubstack/appwalk/compare/v0.9.0...v0.10.0) (2026-12-31)


### Features

* a plugin that brings Appwalk to Claude ([#133](https://github.com/kubstack/appwalk/issues/133)) ([d4cedfe](https://github.com/kubstack/appwalk/commit/d4cedfe41cf757b8ccb65d66e0d98aa5102f6e92))
* check what is in a downloaded text file ([#140](https://github.com/kubstack/appwalk/issues/140)) ([120efd7](https://github.com/kubstack/appwalk/commit/120efd7e48b0db198ce2b29192a7cc4f1f658fa4))
* read what the iframes of a page show ([#130](https://github.com/kubstack/appwalk/issues/130)) ([8faaff1](https://github.com/kubstack/appwalk/commit/8faaff174f74a8338d0dcb998b8834bbd948e453))
* say what the checks of an expectation looked at instead of calling it met ([#128](https://github.com/kubstack/appwalk/issues/128)) ([783720f](https://github.com/kubstack/appwalk/commit/783720f47aed6d1968f8d1b0cc0f7ae4349270ef))
* show each problem as a picture in the report when screenshots are on ([#125](https://github.com/kubstack/appwalk/issues/125)) ([27cf1c1](https://github.com/kubstack/appwalk/commit/27cf1c183dd7322894758b3617c7e15439b3a2bc))
* sign in on a login page of its own with loginUrl ([#124](https://github.com/kubstack/appwalk/issues/124)) ([0de633e](https://github.com/kubstack/appwalk/commit/0de633ee9ba5221dba866f338a71da49dd3a8c97))
* tell what browser dialogs say, answer prompts and check their text ([#121](https://github.com/kubstack/appwalk/issues/121)) ([0b44e9b](https://github.com/kubstack/appwalk/commit/0b44e9bc4dd4fff9aaf92fb14e482e7283a4bc4f))
* upload through the control that opens the file window ([#138](https://github.com/kubstack/appwalk/issues/138)) ([1950e7d](https://github.com/kubstack/appwalk/commit/1950e7dfe0f813ea2747a9620a629f6be1038487))


### Bug Fixes

* begin the next flow with the action sent after an unfinished ending ([#137](https://github.com/kubstack/appwalk/issues/137)) ([aa63b7c](https://github.com/kubstack/appwalk/commit/aa63b7c8cc458727918403f9809ea1f8e0fbbe4f))
* **chat:** do not take a detailed request for the user's yes ([#136](https://github.com/kubstack/appwalk/issues/136)) ([f9f6124](https://github.com/kubstack/appwalk/commit/f9f612440d6c487724d801b914eb72eb30e5b2bb))
* keep long toolbars from filling the list of controls ([#139](https://github.com/kubstack/appwalk/issues/139)) ([4804080](https://github.com/kubstack/appwalk/commit/480408084225906c3f31424b9f35e43a1d040942))
* let generated tests of a problem look at the settled page ([#141](https://github.com/kubstack/appwalk/issues/141)) ([fd92798](https://github.com/kubstack/appwalk/commit/fd92798822e91e546076c817825561d88a83167d))
* measure the look of pages with list items without text ([#117](https://github.com/kubstack/appwalk/issues/117)) ([9e2a6cf](https://github.com/kubstack/appwalk/commit/9e2a6cf187eaed233692773d3f74edd4d5e9386c))
* notice a covered button or field that shows no text ([#129](https://github.com/kubstack/appwalk/issues/129)) ([7eac5cd](https://github.com/kubstack/appwalk/commit/7eac5cd0d33202ceedf977ded906416442cde657))
* notice content that is cut off on a phone or scrolled out of sight ([#122](https://github.com/kubstack/appwalk/issues/122)) ([d950b4e](https://github.com/kubstack/appwalk/commit/d950b4e7430048dc6fadaa8876569d7426ac88cb))
* record no flow in which nothing was done, and refuse checks of expectations that do not exist ([#132](https://github.com/kubstack/appwalk/issues/132)) ([6febde3](https://github.com/kubstack/appwalk/commit/6febde3b6464497b204756158d2393dfcc72ab60))
* say truthfully which expectations hold, and do not confirm a problem by a mistaken check ([#119](https://github.com/kubstack/appwalk/issues/119)) ([7f5bc9d](https://github.com/kubstack/appwalk/commit/7f5bc9dd4c6588f1c7dc840e373302925b04cfec))
* show what is selected in screenshots, and cover typed text in frames too ([#123](https://github.com/kubstack/appwalk/issues/123)) ([2703fd7](https://github.com/kubstack/appwalk/commit/2703fd7fdf5dba057008ab3b2dc1efd73a4cf5b0))
* sign in for every flow when the login lasts only as long as the page ([#127](https://github.com/kubstack/appwalk/issues/127)) ([ff3af37](https://github.com/kubstack/appwalk/commit/ff3af37b18878c3f85d1d5ef974decb282a3db77))
* tell where to allow the tested site in ChatGPT ([#134](https://github.com/kubstack/appwalk/issues/134)) ([acf4bd3](https://github.com/kubstack/appwalk/commit/acf4bd3da9d5adbbedfe59044c200716fe0a1edd))
* use the new number of a created record when a flow runs again ([#126](https://github.com/kubstack/appwalk/issues/126)) ([51c63ab](https://github.com/kubstack/appwalk/commit/51c63abdf0c02f3557148b0e39f347156828c1cd))
* write no report when the application does not open ([#131](https://github.com/kubstack/appwalk/issues/131)) ([3262dde](https://github.com/kubstack/appwalk/commit/3262ddee4506c60c513683694acaf8b237f2ad64))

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
