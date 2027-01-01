import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listen, runCli, scriptedModel, type ScriptedStep } from '../scripted-model.js';

/** An application with one protected order, one it exposes, a fare it holds once per click, and a form whose field gets
 * another id on every load. */
function application() {
  let loads = 0;
  return createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    if (req.url === '/orders/1') {
      res.statusCode = 403;
      return res.end('<main><h1>Not allowed</h1><p>Access denied.</p></main>');
    }
    if (req.url === '/orders/2') return res.end('<main><h1>Order of Jane Roe</h1><p>12 Elm Street</p></main>');
    if (req.url === '/fare') {
      return res.end(
        `<main><h1>Fare</h1><button onclick="document.querySelector('ul').innerHTML += '<li>Held fare</li>'">Hold</button><ul></ul></main>`,
      );
    }
    if (req.url === '/share') {
      return res.end(
        `<main><h1>Share</h1><button onclick="navigator.clipboard.writeText('link').then(() => (this.textContent = 'Copied'), () => (this.textContent = 'Not copied'))">Copy</button></main>`,
      );
    }
    if (req.url === '/shop') {
      return res.end(
        `<main style="background: #111"><h1 style="color: #fff">Shop</h1><p style="color: #222">Iron axe</p><button>Buy</button></main>`,
      );
    }
    if (req.url === '/labels') {
      return res.end(
        `<main><h1>Labels</h1><button onclick="document.querySelector('p').textContent = 'long'.repeat(900)">Add</button><p></p></main>`,
      );
    }
    if (req.url === '/plans') {
      return res.end(
        `<main><h1>Plans</h1><button onclick="this.closest('main').querySelector('div').innerHTML = '<button onclick=&quot;this.remove()&quot;>Close</button>'">Tour</button><div></div>
        <table style="width: 1500px"><caption>What each plan includes</caption><tr><td>Basic</td></tr></table></main>`,
      );
    }
    if (req.url === '/photos') {
      return res.end(
        `<main><h1>Photos</h1><button onclick="const main = this.parentElement; main.insertAdjacentHTML('beforeend', '<p role=status>Processing</p>'); setTimeout(() => main.querySelector('[role=status]').remove(), 1500)">Process</button><button>Crop</button></main>`,
      );
    }
    if (req.url === '/benefit') {
      return res.end(
        `<main><h1>Benefit</h1><input aria-label="Income"><button onclick="document.querySelector('p').textContent = '$' + parseFloat(document.querySelector('input').value)">Calculate</button><p></p></main>`,
      );
    }
    if (req.url === '/rent') {
      return res.end(
        `<nav style="width: 5ch; font: 16px monospace; overflow-wrap: anywhere">$1,200</nav>
        <main><h1>Rent</h1></main>`,
      );
    }
    if (req.url === '/meetings') {
      res.statusCode = 500;
      return res.end('<main><h1>Something went wrong</h1><p>Please try again later.</p></main>');
    }
    if (req.url === '/api/projects/9') {
      res.statusCode = 404;
      return res.end('{}');
    }
    if (req.url === '/projects/9' || req.url === '/projects/8') {
      // Both answer a project that does not exist with a notification; only the first leaves nothing behind it.
      const explains =
        req.url === '/projects/8' ? `document.querySelector('main').textContent = 'No such project.';` : '';
      return res.end(
        `<nav>Projects</nav><main></main><div role="status">The project does not exist.</div>
        <script>fetch('/api/projects/9').then(() => { ${explains} setTimeout(() => document.querySelector('[role=status]').remove(), 1500); });</script>`,
      );
    }
    loads += 1;
    const id = `note-${(0x5f3a9c1b7 + loads * 7919).toString(36)}q7x`;
    return res.end(
      `<main><h1>Notes</h1><input id="${id}" placeholder="Add a note"><button onclick="document.querySelector('p').textContent = document.querySelector('input').value">Add</button><p></p></main>`,
    );
  });
}

export async function report(
  persona: string,
  script: (base: string) => ScriptedStep[],
  maxSteps: number,
  options: string[] = [],
) {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-problems-'));
  const app = application();
  const base = `http://127.0.0.1:${await listen(app)}`;
  const model = scriptedModel(script(base));
  try {
    const output = join(directory, 'out');
    const { code, log } = await runCli(
      [
        ...['run', `${base}/`, '--provider', 'anthropic', '--model', 'test-model', '--persona', persona],
        ...['--output', output, '--max-steps', String(maxSteps), ...options],
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(output, readdirSync(output)[0]!);
    const specs = ['working.spec.ts', 'broken.spec.ts'].map((file) => join(execution, file)).filter(existsSync);
    const screenshots = join(execution, 'screenshots');
    return {
      code,
      log,
      json: JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8')),
      html: readFileSync(join(execution, 'report.html'), 'utf8'),
      screenshots: existsSync(screenshots) ? readdirSync(screenshots).sort() : [],
      tests: specs.length > 0 ? specs.map((spec) => readFileSync(spec, 'utf8')).join('\n') : undefined,
    };
  } finally {
    app.closeAllConnections();
    model.closeAllConnections();
    app.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

export const call = (name: string, input: Record<string, unknown>): ScriptedStep => ({ type: 'tool_use', name, input });
