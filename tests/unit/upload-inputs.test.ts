import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import {
  assertRelativeUploadPath,
  createUploadInputPolicy,
  DEFAULT_UPLOAD_INPUT_DIRECTORY,
  UploadInputPolicy,
} from '../../src/security/upload-inputs.js';

function withUploadDirectory(run: (root: string, parent: string) => void): void {
  const parent = mkdtempSync(join(tmpdir(), 'appwalk-upload-inputs-'));
  const root = join(parent, 'uploads');
  mkdirSync(root, { recursive: true });
  try {
    run(root, parent);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}

test('resolves paths relative to the upload directory to their real files', () => {
  withUploadDirectory((root) => {
    mkdirSync(join(root, 'images'));
    writeFileSync(join(root, 'images', 'avatar.png'), 'png');
    writeFileSync(join(root, 'plain.txt'), 'text');

    const approved = new UploadInputPolicy(root).resolve(['images/avatar.png', ' plain.txt ']);

    assert.deepEqual(
      approved.map((file) => file.relativePath),
      ['images/avatar.png', 'plain.txt'],
    );
    assert.equal(approved[0]!.absolutePath, realpathSync(join(root, 'images', 'avatar.png')));
  });
});

test('rejects absolute, traversal, and outside-root paths without touching the filesystem', () => {
  withUploadDirectory((root, parent) => {
    writeFileSync(join(parent, 'outside.txt'), 'outside');
    const policy = new UploadInputPolicy(root);

    for (const path of ['/etc/passwd', '../outside.txt', 'a/../../outside.txt', 'C:\\Windows\\win.ini', 'a\0b.txt']) {
      assert.throws(() => policy.resolve([path]), /relative path inside the upload directory/, path);
    }
    for (const path of ['', '   ', 42, null]) {
      assert.throws(() => policy.resolve([path]), /non-empty path relative to the upload directory/);
    }
  });
});

test('rejects missing files, directories, symlinks, an empty request, and too many files', () => {
  withUploadDirectory((root, parent) => {
    writeFileSync(join(root, 'allowed.txt'), 'allowed');
    mkdirSync(join(root, 'directory'));
    writeFileSync(join(parent, 'outside.txt'), 'outside');
    symlinkSync(join(parent, 'outside.txt'), join(root, 'escape.txt'));
    mkdirSync(join(parent, 'outside-dir'));
    writeFileSync(join(parent, 'outside-dir', 'secret.txt'), 'secret');
    symlinkSync(join(parent, 'outside-dir'), join(root, 'linked-dir'));
    const policy = new UploadInputPolicy(root);

    assert.throws(() => policy.resolve(['missing.txt']), /"missing\.txt" does not exist/);
    assert.throws(() => policy.resolve(['directory']), /not a regular file/);
    assert.throws(() => policy.resolve(['escape.txt']), /symbolic links/);
    assert.throws(() => policy.resolve(['linked-dir/secret.txt']), /symbolic links/);
    assert.throws(() => policy.resolve([]), /at least one file/);
    assert.throws(() => policy.resolve(Array.from({ length: 11 }, () => 'allowed.txt')), /no more than 10/);
  });
});

test('names the directory the user can fix, never its absolute path, when it does not exist', () => {
  const policy = createUploadInputPolicy('does/not/exist', tmpdir());

  assert.throws(
    () => policy.resolve(['a.png']),
    (error: Error) => {
      assert.match(error.message, /"does\/not\/exist" does not exist/);
      assert.match(error.message, /--uploads-dir/);
      assert.doesNotMatch(error.message, new RegExp(tmpdir().replaceAll('/', '\\/')));
      return true;
    },
  );
});

test('lists regular files sorted and relative, skips symlinks, and caps the listing', () => {
  withUploadDirectory((root, parent) => {
    mkdirSync(join(root, 'b'));
    writeFileSync(join(root, 'b', 'two.txt'), '22');
    writeFileSync(join(root, 'a.txt'), '1');
    writeFileSync(join(parent, 'outside.txt'), 'outside');
    symlinkSync(join(parent, 'outside.txt'), join(root, 'link.txt'));

    assert.deepEqual(new UploadInputPolicy(root).list(), {
      files: [
        { relativePath: 'a.txt', sizeBytes: 1 },
        { relativePath: 'b/two.txt', sizeBytes: 2 },
      ],
      omitted: 0,
    });

    mkdirSync(join(root, 'many'));
    for (let i = 0; i < 105; i += 1) writeFileSync(join(root, 'many', `f${String(i).padStart(3, '0')}.txt`), '');
    const capped = new UploadInputPolicy(root).list();
    assert.equal(capped.files.length, 100);
    assert.equal(capped.omitted, 7);
  });
});

test('an upload directory that does not exist lists as empty', () => {
  assert.deepEqual(new UploadInputPolicy(join(tmpdir(), 'appwalk-no-such-uploads')).list(), { files: [], omitted: 0 });
});

test('the default directory is resolved against the given working directory', () => {
  const policy = createUploadInputPolicy(undefined, '/work/project');
  assert.equal(policy.root, resolve('/work/project', DEFAULT_UPLOAD_INPUT_DIRECTORY));
  assert.equal(policy.displayName, 'agent-inputs/uploads');

  const custom = createUploadInputPolicy('fixtures/files', '/work/project');
  assert.equal(custom.root, resolve('/work/project', 'fixtures/files'));
  assert.equal(custom.displayName, 'fixtures/files');
});

test('an absolute directory (from a config file) is shown relative to the working directory, never as an absolute path', () => {
  const inside = createUploadInputPolicy('/work/project/test-files', '/work/project');
  assert.equal(inside.root, '/work/project/test-files');
  assert.equal(inside.displayName, 'test-files');

  const outside = createUploadInputPolicy('/shared/uploads', '/work/project');
  assert.equal(outside.displayName, '../../shared/uploads');
  assert.equal(createUploadInputPolicy('/work/project', '/work/project').displayName, '.');
});

test('normalizes recorded upload paths to forward slashes and applies the same traversal rule', () => {
  assert.equal(assertRelativeUploadPath('images\\avatar.png'), 'images/avatar.png');
  assert.throws(
    () => assertRelativeUploadPath('..\\secret.txt', 'Cannot generate uploadFile'),
    /Cannot generate uploadFile/,
  );
});

test('the sample files are offered on request, beside the files of the user, and can be uploaded', () => {
  withUploadDirectory((root) => {
    writeFileSync(join(root, 'mine.txt'), 'mine');
    for (const policy of [new UploadInputPolicy(root), new UploadInputPolicy(join(root, 'missing'))]) {
      const { files } = policy.list({ withSamples: true });
      const size = (name: string) =>
        files.find(({ relativePath }) => relativePath === `appwalk-samples/${name}`)?.sizeBytes;
      assert.equal(size('empty.png'), 0);
      assert.equal(size('large-20-mb.png'), 20 * 1024 * 1024);
      const samples = files.filter(({ relativePath }) => relativePath.startsWith('appwalk-samples/'));
      assert.equal(policy.resolve(samples.slice(0, 10).map(({ relativePath }) => relativePath)).length, 10);
    }
    assert.ok(new UploadInputPolicy(root).list({ withSamples: true }).files.some((f) => f.relativePath === 'mine.txt'));
    assert.throws(() => new UploadInputPolicy(root).resolve(['appwalk-samples/none.png']), /does not exist/);
  });
});
