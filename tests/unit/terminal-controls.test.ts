import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import test from 'node:test';
import { Logger } from '../../src/logging/logger.js';
import { summarizeReason } from '../../src/report/html-report-format.js';
import { Redactor } from '../../src/security/redaction.js';
import { stripTerminalControls } from '../../src/security/terminal-controls.js';

const ESC = '\u001b';
const BEL = '\u0007';

test('every kind of terminal control is removed, the text around it stays', () => {
  const cases: Array<[string, string]> = [
    [`a${ESC}[31mred${ESC}[0m b`, 'ared b'],
    [`a${ESC}]52;c;aGFja2Vk${BEL}b`, 'ab'],
    [`a${ESC}]0;title${ESC}\\b`, 'ab'],
    [`a${ESC}Pdevice${ESC}\\b${ESC}_app${BEL}c${ESC}^pm${BEL}d${ESC}Xsos${BEL}e`, 'abcde'],
    [`a${ESC}]52;c;never-ended`, 'a'],
    [`a\u009b31mb`, 'ab'],
    [`a${ESC}cb${ESC}7c`, 'abc'],
    [`x\bx\rY\u0000\u007f\u0085z`, 'xxYz'],
    [`a%1b[31mb`, 'ab'],
    [`line one\n\tline two ${ESC}`, 'line one\n\tline two '],
    ['Příliš žluťoučký kůň — 日本語 🙂', 'Příliš žluťoučký kůň — 日本語 🙂'],
  ];
  for (const [input, expected] of cases) assert.equal(stripTerminalControls(input), expected, JSON.stringify(input));
});

test('the log and the redactor both pass text through it', () => {
  const hostile = `Checkout${ESC}]52;c;aGFja2Vk${BEL} ${ESC}]0;pwned${BEL}ok\rOVERWRITE`;
  let output = '';
  const stream = new Writable({
    write(chunk, _encoding, done) {
      output += chunk.toString();
      done();
    },
  });
  new Logger('normal', stream).info(hostile);
  assert.equal(output, 'Checkout okOVERWRITE\n');
  assert.equal(new Redactor().text(hostile), 'Checkout okOVERWRITE');
});

test('a control in a detail value or key, and in a report reason, does not reach the output either', () => {
  let output = '';
  const stream = new Writable({
    write(chunk, _encoding, done) {
      output += chunk.toString();
      done();
    },
  });
  new Logger('debug', stream).debug('x.y', 'message', { title: `a${ESC}]0;pwned${BEL}b`, [`k${ESC}]0;k${BEL}`]: 1 });
  assert.equal(output.includes(ESC), false);
  assert.equal(output.includes(BEL), false);
  assert.equal(summarizeReason(`Timeout${ESC}]52;c;eA==${BEL}\r\nCall log:\n- x`), 'Timeout');
  assert.equal(summarizeReason('one\r\ntwo\rthree'), 'one\ntwo\nthree');
});
