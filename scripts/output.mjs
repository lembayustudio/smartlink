import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';

function checkManifest(files) {
  if (!files.size) throw new Error('Empty output');
  for (const name of files.keys()) {
    if (!name.split(sep).every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part))) {
      throw new Error('Invalid output path: ' + name);
    }
  }
}

async function writeFiles(stage, files) {
  await mkdir(stage);
  for (const [name, bytes] of files) {
    const file = join(stage, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes, { flag: 'wx' });
  }
}

// Check the actual directory, including unexpected entries, before promotion.
export async function verifyFiles(stage, files) {
  checkManifest(files);
  const directories = new Set();
  for (const name of files.keys()) {
    for (let dir = dirname(name); dir !== '.'; dir = dirname(dir)) directories.add(dir);
  }
  let count = 0;
  async function walk(relative) {
    for (const entry of await readdir(join(stage, relative), { withFileTypes: true })) {
      const name = join(relative, entry.name);
      if (entry.isDirectory() && directories.has(name)) {
        await walk(name);
      } else if (entry.isFile() && files.has(name)) {
        const bytes = await readFile(join(stage, name));
        if (!bytes.length || !bytes.equals(files.get(name))) throw new Error('Invalid output: ' + name);
        count++;
      } else {
        throw new Error('Unexpected output: ' + name);
      }
    }
  }
  await walk('');
  if (count !== files.size) throw new Error('Missing generated files');
}

export async function promote(stage, dist, backup) {
  const current = await lstat(dist).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (current && !current.isDirectory()) throw new Error('Expected dist to be a regular directory');
  if (current) await rename(dist, backup);
  try {
    await rename(stage, dist);
  } catch (error) {
    if (current) await rename(backup, dist);
    throw error;
  }
}

export async function writeOutput(root, files) {
  // One build owns this directory. Never reuse or delete a previous run's backup.
  checkManifest(files);
  const work = join(root, '.smartlink-build');
  const stage = join(work, 'next');
  const backup = join(work, 'previous');
  await mkdir(work);
  try {
    await writeFiles(stage, files);
    await verifyFiles(stage, files);
    await promote(stage, join(root, 'dist'), backup);
  } catch (error) {
    // If rollback itself failed, leave the original output for manual recovery.
    await rm(stage, { recursive: true, force: true });
    if ((await readdir(work)).length) {
      throw new Error('Build failed. Inspect .smartlink-build/previous before retrying.', { cause: error });
    }
    await rm(work, { recursive: true });
    throw error;
  }
  await rm(work, { recursive: true });
}
