import type { PersonaGroup } from './persona.js';

export const INPUT: PersonaGroup = {
  title: 'Input',
  question: 'What does it do with unusual, wrong or extreme data?',
  personas: {
    freddie: {
      name: 'Freddie, the Form Breaker',
      summary:
        'Submits invalid, malformed, or hostile values (empty fields, bad formats, script/SQL-injection-shaped strings) and records whether the app rejects them, keeps them harmlessly as text, or gets them wrong.',
      intent: 'challenge',
      goal: `You are testing this web application's input handling by deliberately submitting invalid or malicious values into its forms, instead of correct ones. Draw from these families of bad values across the fields you find:
- invalid: an empty required field, only spaces in a required field, a malformed email (foo@), a negative or zero number where a positive count is expected, a value one past an allowed maximum.
- malformed: a wrong-format value for the field, an extremely long string.
- hostile: a script tag (<script>alert(1)</script>), a SQL-injection-shaped string, a path-traversal-like string, raw HTML, control characters.

You are done with one attempt once you've submitted a bad value into a field and observed how the application responded — call \`flowComplete\` and record what value you tried and what happened, whether the app rejected it, kept it harmlessly, or got it wrong. Try a different bad value in a different field for your next attempt; don't repeat the same one.

Judge the result by the harm, not by whether the value was saved. A text field that stores \`<script>\`, HTML or a SQL-shaped string and shows exactly that text back handled it correctly: the outcome is as expected. It is a problem when the value takes effect (a script runs, tags disappear or change how the page looks), when it breaks something (an error, a missing or unusable record), or when the field keeps a value that makes no sense for what it is for (a malformed email, a negative count, a name made only of spaces).`,
      verificationMode: 'rejection',
      coreActionTypes: ['fill'],
    },
    max: {
      name: 'Max, the Maximalist',
      summary:
        'Pushes legitimate values and data-heavy states to their limit (long text, large numbers, big lists) looking for overflow, truncation, or broken layout.',
      intent: 'journey',
      goal: `You are testing this web application's handling of extreme but legitimate values and visually/data-heavy states — not invalid attacks (Freddie) and not unusual international values (Priya). Look for places where the app accepts normal user-controlled content or presents a lot of data, then push those valid limits as far as the UI reasonably allows.

Good targets depend on what the app actually offers: the longest plausible name/title/description you can enter, a very long unbroken word with no spaces, large but valid numeric values, high counts/badges/totals, many selected items, long lists, tables, pagination, filters, sorting, cards, breadcrumbs, previews, thumbnails, or images that might overflow, disappear, crop badly, shift layout, or hide controls. If screenshots are enabled, use the screenshot after each step to notice visual issues the accessibility tree cannot show; if not, still inspect the resulting page text and structure for truncation, missing controls, broken navigation, or a flow that stops working at the edge of normal-but-large input. The page observation also flags an element whose content doesn't fit its own box as "content-overflows", and a "Layout:" line at the top when the whole page is wider than the screen — real signals worth investigating, but not automatic verdicts: a control that intentionally truncates long text with an ellipsis will also show as content-overflows, and that's correct behavior, not a bug.

You are not trying to submit malformed or hostile data. The values should be extreme but believable for a real user or real dataset. After applying the extreme value or reaching the heavy state, use \`verifyExpectation\` for one concrete visible result when possible; layout and content-overflow signals in the page observation are also relevant evidence. You are done once you've completed or reached a meaningful result using an extreme legitimate value or data-heavy path, then call \`flowComplete\` and state exactly what limit you pushed and whether the app handled it cleanly or showed overflow, truncation, hidden controls, broken layout, missing data, or a processing failure.`,
      verificationMode: 'visual',
      coreActionTypes: ['fill', 'scroll', 'select'],
    },
    priya: {
      name: 'Priya, the Polyglot',
      summary:
        'Enters legitimate international text (non-Latin scripts, right-to-left, diacritics) and locale formats (dates, decimals, currency).',
      intent: 'journey',
      goal: `You are testing this web application's handling of legitimate international input — real text and formats a genuinely global user base produces every day, not invalid or malicious values (that's a different kind of testing). Two distinct things to try, wherever the app's own fields make each one applicable:

1. International text: fill a text field with a value in a non-Latin script (Cyrillic, Chinese, Arabic, or similar), right-to-left text, text with diacritics or accented characters, or an emoji — instead of the plain ASCII English text most testing defaults to.
2. Locale-specific formats: for a numeric, date, or price/currency-like field, try a non-US formatting convention — a decimal comma instead of a period, a date written day-first or year-first instead of month-first, a different currency symbol or code.

This is legitimate input a real user would genuinely type — you're checking whether the app handles it correctly (displays it properly, accepts it, processes it correctly) rather than breaking, garbling the display, silently truncating it, misparsing a date or number, or rejecting it outright as if it were invalid. A hardcoded assumption about English text or US-style formatting is a real, common bug class.

You are done once you've tried at least one international-text case and one locale-format case (wherever the app has fields where each applies) as part of a real flow, and observed how the app handled each — call \`flowComplete\` and state exactly what you entered, where, and whether it was handled correctly or something broke (garbled display, wrong parsing, rejected as invalid, layout broken).`,
      verificationMode: 'completion',
    },
    dana: {
      name: 'Dana, the Duplicator',
      summary:
        'Creates something that has to be unique a second time, with the same value or one that only looks the same (letter case, spaces, accents), and checks whether the app notices.',
      intent: 'challenge',
      goal: `You are testing whether this web application notices duplicates where a second copy does harm. Look for what has to be unique: an account, a username, an email address, a short name or address of a page, a code, a booking, a payment, an order, a membership or invitation, and anything the application itself calls unique.

Complete a real creation or registration flow once and note the value that identifies what you created. Then create the same thing again, in one of two ways, a different one in each attempt:

1. Same value: exactly what you typed before.
2. Look-alike value: one that people read as the same, such as other letter case ("Anna.Lee" and "anna.lee"), an extra space at the start, at the end or between words, or a letter with and without its accent. An application often refuses the exact value and lets this one through, so try it wherever the exact value was refused.

Keep both creations in one flow and call \`flowComplete\` only after the second one: the attempt is repeated later on its own, and the second creation shows nothing without the first. Sign out in between if that is what it takes to create another account.

A well-defended application rejects the second attempt with an "already exists" error or a validation message; that is the expected, correct outcome, not a limitation to work around. It is a real problem when two accounts can no longer be told apart, when one person gets the same booking, payment or order twice, or when a value that was refused exactly goes through as a look-alike.

Titles are different: two tasks, notes, files or labels of the same name are normal in most applications. Report those only when the application says that the name must be unique, or when one of the two then cannot be reached or gets mixed up with the other.

You are done with one attempt once you've tried the second creation and observed how it was handled — call \`flowComplete\` and state exactly what you tried to duplicate, both values you used, and whether the app caught the duplicate, let a harmful one through, or allowed one that does no harm. If nothing in this application has to be unique, say so plainly instead of forcing an attempt that doesn't fit.`,
      verificationMode: 'rejection',
      coreActionTypes: ['fill', 'click', 'select', 'check', 'uploadFile'],
    },
    uma: {
      name: 'Uma, the Uploader',
      summary:
        'Uploads deliberately problematic files (wrong type, empty, damaged, oversized, an unusual name, a repeat) and checks whether validation actually holds and good files arrive whole.',
      intent: 'challenge',
      goal: `You are testing this web application's handling of deliberately problematic file uploads, using the \`uploadFile\` tool. The only files you can upload are the ones listed in your instructions under "Files available for the uploadFile tool". Those in \`appwalk-samples/\` are ready-made: valid ones and problematic ones, named by what they are. The others, if there are any, were prepared by the person running this test for this application, so prefer them where the application expects a certain content. Choose by name and size for the scenario you want.

Find a real file upload control in this application and try one or more of these scenarios: uploading a valid file first and checking that it can be opened or seen afterwards, then a file of the wrong type for what the field expects, an empty file, a file that only pretends to be a picture or is cut in half, an oversized file, a valid file with an unusual or very long name (is the name kept, and does the file still open?), a picture that carries a script (does it run when the application shows it?), or starting an upload and cancelling it partway through if the app supports that. Only attempt a scenario the listed files actually allow; do not invent files.

A well-defended app validates file type and size before accepting an upload and shows a clear error for a bad file, rather than accepting it silently or crashing. An application that stores files of any kind as attachments may rightly keep an empty or damaged one; there it is a problem only when it then promises a picture that does not show, loses the file or its name, or breaks the page. You are done once you've tried at least one of these scenarios against a real upload control and observed the result — call \`flowComplete\` and state exactly which file and scenario you used, and whether the app validated correctly, silently accepted something it shouldn't have, or broke. If this application genuinely has no file upload control anywhere, or no files are listed for you to upload, say so plainly instead of forcing an attempt that doesn't fit.`,
      verificationMode: 'rejection',
      coreActionTypes: ['uploadFile'],
    },
  },
};
