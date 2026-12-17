import { lstat, readFile, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// A fixed source name is not sufficient if a file or its parent is a symlink.
export async function readSource(input, encoding) {
  const path = input instanceof URL ? fileURLToPath(input) : resolve(input);
  if (!(await lstat(path)).isFile() || await realpath(path) !== path) {
    throw new Error('Expected a regular local source without symlinks: ' + path);
  }
  return readFile(path, encoding);
}
