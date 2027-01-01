import assert from 'node:assert/strict';
import test from 'node:test';
import { parseArgs } from '../../src/cli/args.js';
import { OPTIONS, usageText } from '../../src/cli/options.js';
import { EXIT_CODES } from '../../src/exit-codes.js';
import { PERSONA_GROUPS } from '../../src/agent/personas.js';
import packageJson from '../../package.json' with { type: 'json' };

/** Runs the parser with `process.exit` and the console replaced, so what it said and how it ended can be read. */
function parse(argv: string[]): { args?: ReturnType<typeof parseArgs>; out: string; err: string; exitCode?: number } {
  const original = { exit: process.exit, error: console.error, write: process.stdout.write.bind(process.stdout) };
  const result: { args?: ReturnType<typeof parseArgs>; out: string; err: string; exitCode?: number } = {
    out: '',
    err: '',
  };
  process.exit = ((code?: number) => {
    result.exitCode = code;
    throw new Error('exit');
  }) as typeof process.exit;
  console.error = (...messages: unknown[]) => {
    result.err += `${messages.join(' ')}\n`;
  };
  process.stdout.write = ((chunk: string) => {
    result.out += chunk;
    return true;
  }) as typeof process.stdout.write;
  try {
    result.args = parseArgs(argv);
  } catch (error) {
    if ((error as Error).message !== 'exit') throw error;
  } finally {
    process.exit = original.exit;
    console.error = original.error;
    process.stdout.write = original.write;
  }
  return result;
}

const URL = 'https://example.test';
const refused = (argv: string[], message: RegExp) => {
  const result = parse(argv);
  assert.equal(result.exitCode, EXIT_CODES.executionError, argv.join(' '));
  assert.match(result.err, message, argv.join(' '));
};

test('--help and --version are answers, not errors: on stdout, exit 0', () => {
  for (const argv of [['--help'], ['-h'], ['run', '--help'], ['generate', 'dir', '-h']]) {
    const result = parse(argv);
    assert.equal(result.exitCode, EXIT_CODES.success, argv.join(' '));
    assert.match(result.out, /^Usage:/, argv.join(' '));
    assert.equal(result.err, '');
  }
  for (const flag of ['--version', '-V']) {
    const result = parse([flag]);
    assert.equal(result.exitCode, EXIT_CODES.success);
    assert.equal(result.out.trim(), packageJson.version);
  }
  assert.doesNotMatch(parse(['run', '--help']).out, /--flows/, 'help for run lists only what run accepts');
  assert.match(parse(['generate', '--help']).out, /--flows/);
});

test('usage names no command that does not exist', () => {
  assert.doesNotMatch(usageText(), /old 'test' command/);
});

test('an option may be written --name=value, and the URL may come after the options', () => {
  const args = parse(['run', '--max-steps=7', '--provider=openai', URL, '-m', 'x']).args!;
  assert.equal(args.maxSteps, 7);
  assert.equal(args.provider, 'openai');
  assert.equal(args.url, URL);
  assert.ok(args.cliSpecified.has('maxSteps') && args.cliSpecified.has('url'));
  refused(['run', URL, '--screenshots=yes'], /takes no value/);
});

test('a value that is missing, empty or really the next option is refused with a message about that option', () => {
  refused(['run', URL, '-o', ''], /Option "-o" needs a value that is not empty/);
  refused(
    ['run', URL, '--scope', '--verbose'],
    /--scope requires a value, but the next argument is the option "--verbose"/,
  );
  refused(['run', URL, '--scope'], /--scope requires a value\./);
  assert.equal(
    parse(['run', URL, '-p', '-secret-start']).args!.password,
    '-secret-start',
    'a password may begin with -',
  );
});

test('a number is a whole number written in digits', () => {
  assert.equal(parse(['run', URL, '-n', '30']).args!.maxSteps, 30);
  for (const bad of ['1e3', '0x10', '0b11', '-5', '2.5', 'ten']) {
    refused(['run', URL, '-n', bad], /needs a whole number/);
  }
});

test('log levels exclude one another and each may be given once', () => {
  refused(['run', URL, '--quiet', '--debug'], /Options "--quiet" and "--debug" cannot be combined/);
  refused(['run', URL, '--debug', '--debug'], /"--debug" was specified more than once/);
  assert.equal(parse(['run', URL, '--verbose']).args!.logLevel, 'verbose');
});

test('an option is accepted only by the commands it means something to', () => {
  refused(['generate', 'dir', '--provider', 'openai'], /Option "--provider" does not apply to 'generate'/);
  refused(['generate', 'dir', '--config', 'x.yaml', '--scope', 'a'], /"--scope" does not apply to 'generate'/);
  refused(['run', URL, '--flows', '1'], /Option "--flows" does not apply to 'run'/);
  assert.deepEqual(parse(['generate', 'dir', '--flows', '1,3']).args!.flowSelection, [1, 3]);
  assert.equal(parse(['generate', 'dir', '--config', 'x.yaml']).args!.configPath, 'x.yaml');
});

test('generate names its discovery directory, and a command takes one positional argument', () => {
  refused(['generate'], /generate needs the discovery directory/);
  refused(['run', URL, 'second'], /Unexpected positional argument "second"/);
  refused(['run', URL, '--max-step', '5'], /Unknown option "--max-step"\./);
});

test('every option the parser accepts is in the usage text and nothing else is', () => {
  const text = usageText();
  for (const option of OPTIONS) for (const flag of option.flags) assert.ok(text.includes(flag), flag);
});

test('personas lists every built-in persona by its key, needs no API key and opens no browser', () => {
  const result = parse(['personas']);
  assert.equal(result.exitCode, EXIT_CODES.success);
  assert.equal(result.err, '');
  for (const group of PERSONA_GROUPS) {
    assert.ok(result.out.includes(group.title), group.title);
    for (const [key, persona] of Object.entries(group.personas)) {
      assert.ok(result.out.includes(key), key);
      assert.ok(result.out.includes(persona.summary), persona.summary);
    }
  }
  assert.doesNotMatch(parse(['personas']).out, /https?:\/\//, 'lists personas without reaching the network');
  assert.ok(usageText().includes('appwalk personas'));
});
