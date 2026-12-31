import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PagePicture } from '../agent/problem-pictures.js';
import type { ReportPicture } from '../report/contract.js';

const DIRECTORY = 'screenshots';

/** The pictures of a report: each one a file next to it, named by the flow it belongs to, and part of report.html. */
export class ReportPictures {
  /** The JPEG data in base64, by path. */
  readonly byPath = new Map<string, string>();

  /** The entry for a picture. The problem of a flow and a faulty page in it can be seen on the same one. */
  add(flowId: string, picture: PagePicture | undefined): ReportPicture | undefined {
    if (!picture) return undefined;
    const { jpeg, step, failedCheck } = picture;
    const path = `${DIRECTORY}/${flowId}-step-${step}.jpg`;
    this.byPath.set(path, jpeg);
    return { path, step, ...(failedCheck ? { failedCheck } : {}) };
  }

  write(output: string): void {
    if (this.byPath.size === 0) return;
    mkdirSync(join(output, DIRECTORY), { recursive: true });
    for (const [path, jpeg] of this.byPath) writeFileSync(join(output, path), Buffer.from(jpeg, 'base64'));
  }
}
