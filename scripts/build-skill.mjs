// Packs the skill for chat assistants: its instructions, its script and Appwalk itself in one archive.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const run = (command, args, cwd) =>
  execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

const output = resolve(process.argv[2] ?? 'appwalk-skill.zip');
const work = mkdtempSync(join(tmpdir(), 'appwalk-skill-'));
const skill = join(work, 'appwalk');
cpSync('skill/appwalk', skill, { recursive: true });
mkdirSync(join(skill, 'assets'));
run('npm', ['run', 'build']);
const packed = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', work]));
const [{ filename }] = Array.isArray(packed) ? packed : Object.values(packed);
renameSync(join(work, filename), join(skill, 'assets/appwalk.tgz'));
rmSync(output, { force: true });
run('zip', ['-qr', output, 'appwalk'], work);
rmSync(work, { recursive: true });
console.log(output);
