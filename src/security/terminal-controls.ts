// What a terminal acts on instead of printing: escape sequences (colors and cursor moves, but also a write to the
// clipboard or a new window title), and single control characters (backspace and carriage return overwrite what was
// already printed). Text that came from a page or a model must not carry any of it.

/* eslint-disable no-control-regex -- the patterns below match control characters on purpose */
// A string sequence (operating system command, device control, application command, privacy message, start of
// string) runs to its terminator; one that never ends runs to the end of the text.
const STRING_SEQUENCE = /\u001b[\]P_^X][^\u0007\u001b]*(?:\u0007|\u001b\\|$)/g;
// A control sequence, written with the escape character or with its single-character form.
const CONTROL_SEQUENCE = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g;
// Any other escape, with its intermediate and final characters (`ESC c` resets the terminal).
const SIMPLE_ESCAPE = /\u001b[ -/]*[0-~]?/g;
// The same sequence a URL carries with the escape character percent-encoded.
const ENCODED_CONTROL_SEQUENCE = /%1b\[[0-?]*[ -/]*[@-~]/gi;
// What is left: every control character but the line break and the tab, and the C1 range.
const CONTROL_CHARACTER = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
/* eslint-enable no-control-regex */

export function stripTerminalControls(value: string): string {
  return value
    .replace(STRING_SEQUENCE, '')
    .replace(CONTROL_SEQUENCE, '')
    .replace(SIMPLE_ESCAPE, '')
    .replace(ENCODED_CONTROL_SEQUENCE, '')
    .replace(CONTROL_CHARACTER, '');
}
