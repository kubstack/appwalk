import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { SAMPLE_UPLOADS_DIRECTORY, sampleUploadsRoot } from './sample-uploads.js';

/** Where uploads come from unless `--uploads-dir` / `uploads.dir` says otherwise, relative to the working directory. */
export const DEFAULT_UPLOAD_INPUT_DIRECTORY = 'agent-inputs/uploads';

const MAX_UPLOAD_FILES = 10;
const MAX_LISTED_FILES = 100;
const MAX_LISTED_DEPTH = 4;

/** A file the agent is allowed to upload: `relativePath` is what it passes to `uploadFile` (forward slashes). */
export interface ApprovedUpload {
  relativePath: string;
  absolutePath: string;
}

export interface UploadInputFile {
  relativePath: string;
  sizeBytes: number;
}

export interface UploadInputListing {
  files: UploadInputFile[];
  /** Files beyond the listing cap that exist but are not named. */
  omitted: number;
}

function isInside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

/**
 * Validates one upload path as the agent (or a recorded flow) states it: non-empty, relative to the upload
 * directory, no traversal. Pure and filesystem-free, so code generation can apply the same rule to evidence
 * it did not just produce. Returns the path with forward slashes.
 */
export function assertRelativeUploadPath(value: unknown, label = 'uploadFile'): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label}: each file path must be a non-empty path relative to the upload directory.`);
  }
  const path = value.trim();
  if (path.includes('\0') || isAbsolute(path) || /^[A-Za-z]:/.test(path) || path.split(/[\\/]/).includes('..')) {
    throw new Error(
      `${label}: "${path}" must be a relative path inside the upload directory, without traversal or an absolute prefix.`,
    );
  }
  return path.replaceAll('\\', '/');
}

function assertNoSymlink(path: string, root: string): void {
  let current = root;
  for (const part of relative(root, path).split(sep).filter(Boolean)) {
    current = join(current, part);
    if (lstatSync(current).isSymbolicLink()) {
      throw new Error('uploadFile: symbolic links are not allowed in upload input paths.');
    }
  }
}

/**
 * The files an agent may upload into the application under test: whatever the user placed in one
 * directory, and the sample files of Appwalk under `appwalk-samples/`. The agent can only name files relative to it, and every path is re-checked at use time
 * (no traversal, no symlinks, regular files only) so a model cannot reach any other local file.
 */
export class UploadInputPolicy {
  readonly root: string;
  /** How the directory is named in messages — never the absolute path, which is local detail. */
  readonly displayName: string;

  constructor(root: string, displayName: string = DEFAULT_UPLOAD_INPUT_DIRECTORY) {
    this.root = resolve(root);
    this.displayName = displayName;
  }

  resolve(filePaths: readonly unknown[]): ApprovedUpload[] {
    if (!Array.isArray(filePaths) || filePaths.length === 0) {
      throw new Error('uploadFile: filePaths must contain at least one file from the upload directory.');
    }
    if (filePaths.length > MAX_UPLOAD_FILES) {
      throw new Error(`uploadFile: no more than ${MAX_UPLOAD_FILES} files may be uploaded at once.`);
    }

    return filePaths.map((value) => {
      const relativePath = assertRelativeUploadPath(value);
      const root = relativePath.startsWith(`${SAMPLE_UPLOADS_DIRECTORY}/`) ? sampleUploadsRoot() : this.root;
      const realRoot = this.realRoot(root);
      const candidate = resolve(root, relativePath);
      if (!isInside(root, candidate)) {
        throw new Error(`uploadFile: "${relativePath}" must be inside the upload directory.`);
      }
      let realCandidate: string;
      try {
        assertNoSymlink(candidate, root);
        realCandidate = realpathSync(candidate);
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('uploadFile:')) throw error;
        throw new Error(`uploadFile: "${relativePath}" does not exist in the upload directory.`, { cause: error });
      }
      if (!isInside(realRoot, realCandidate)) {
        throw new Error(`uploadFile: "${relativePath}" resolves outside the upload directory.`);
      }
      if (!lstatSync(candidate).isFile()) {
        throw new Error(`uploadFile: "${relativePath}" is not a regular file.`);
      }
      return { relativePath, absolutePath: realCandidate };
    });
  }

  private realRoot(root: string): string {
    try {
      return realpathSync(root);
    } catch {
      throw new Error(
        `uploadFile: the upload input directory "${this.displayName}" does not exist. Create it and add files, or point --uploads-dir at one.`,
      );
    }
  }

  /**
   * Regular files under the directory, sorted, capped — what the agent is told it can upload. A missing directory is
   * empty. The samples come first, when they are asked for.
   */
  list({ withSamples = false } = {}): UploadInputListing {
    const files: UploadInputFile[] = [];
    let omitted = 0;
    const walk = (root: string, directory: string, depth: number): void => {
      let names: string[];
      try {
        names = readdirSync(directory).sort();
      } catch {
        return;
      }
      for (const name of names) {
        const path = join(directory, name);
        let stat;
        try {
          stat = lstatSync(path);
        } catch {
          continue;
        }
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory()) {
          if (depth < MAX_LISTED_DEPTH) walk(root, path, depth + 1);
          continue;
        }
        if (!stat.isFile()) continue;
        if (files.length >= MAX_LISTED_FILES) {
          omitted += 1;
          continue;
        }
        files.push({ relativePath: relative(root, path).split(sep).join('/'), sizeBytes: stat.size });
      }
    };
    if (withSamples) walk(sampleUploadsRoot(), sampleUploadsRoot(), 0);
    walk(this.root, this.root, 0);
    return { files, omitted };
  }
}

/**
 * Builds the policy for a run. A relative `directory` is taken from the working directory; an absolute one
 * (a config-file path already resolved against its file) is shown relative to it, so messages the agent and
 * the report carry never contain a machine-specific absolute path.
 */
export function createUploadInputPolicy(directory?: string, cwd: string = process.cwd()): UploadInputPolicy {
  const root = resolve(cwd, directory ?? DEFAULT_UPLOAD_INPUT_DIRECTORY);
  const displayName =
    directory === undefined
      ? DEFAULT_UPLOAD_INPUT_DIRECTORY
      : isAbsolute(directory)
        ? relative(cwd, root) || '.'
        : directory;
  return new UploadInputPolicy(root, displayName);
}
