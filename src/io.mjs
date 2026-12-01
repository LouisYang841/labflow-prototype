import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createGunzip } from 'node:zlib';
import readline from 'node:readline';

export const VERSION = '0.1.0';
export const now = () => new Date().toISOString();
export const id = prefix => `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
export const digest = value => crypto.createHash('sha256').update(value).digest('hex');
export const readJSON = async file => JSON.parse(await fs.readFile(file, 'utf8'));
export function requireThat(test, message) { if (!test) throw new Error(message); }
export async function writeJSON(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
  await fs.rename(temporary, file);
}
export function checkedId(value, prefix) {
  requireThat(new RegExp(`^${prefix}_[a-f0-9]{32}$`).test(value), `Invalid ${prefix} ID`);
  return value;
}
export async function* lines(file) {
  const source = createReadStream(file);
  const stream = file.endsWith('.gz') ? source.pipe(createGunzip()) : source;
  // Forward read errors into the decompression stream and async iterator.
  if (stream !== source) source.on('error', error => stream.destroy(error));
  const reader = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try { for await (const line of reader) yield line; }
  finally { reader.close(); stream.destroy(); source.destroy(); }
}
export async function filesUnder(root) {
  const files = [];
  async function visit(relative) {
    for (const entry of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      requireThat(!entry.isSymbolicLink(), `Symlink not allowed in artifact: ${child}`);
      if (entry.isDirectory()) await visit(child);
      else { requireThat(entry.isFile(), `Not a regular file: ${child}`); files.push(child); }
    }
  }
  await visit('');
  return files.sort();
}
export async function fileHash(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
export async function inventory(root) {
  const result = {};
  for (const file of await filesUnder(root)) result[file] = await fileHash(path.join(root, file));
  return result;
}
export function safeRelative(root, relative) {
  requireThat(typeof relative === 'string' && relative.length > 0 && !path.isAbsolute(relative), 'Expected relative artifact path');
  const resolved = path.resolve(root, relative);
  requireThat(resolved.startsWith(`${path.resolve(root)}${path.sep}`), 'Artifact path escapes its directory');
  return resolved;
}
export async function withLock(root, action) {
  await fs.mkdir(root, { recursive: true });
  const lock = path.join(root, '.write-lock');
  try { await fs.mkdir(lock); }
  catch (error) { if (error.code === 'EEXIST') throw new Error(`Workspace busy: ${lock}. If a process crashed, verify it has stopped before removing this directory.`); throw error; }
  try { return await action(); }
  finally { await fs.rm(lock, { recursive: true, force: true }); }
}
