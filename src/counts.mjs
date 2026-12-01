import fs from 'node:fs/promises';
import path from 'node:path';
import { lines, readJSON, writeJSON, requireThat, safeRelative } from './io.mjs';

const MAX_ENTRIES = 2_000_000;
export const REQUIRED_COLUMNS = ['sample_id', 'donor_id', 'condition', 'batch', 'matrix_dir'];

// CSV parser supports quoted commas and escaped quotes; multiline fields are deliberately rejected.
export function parseCSVLine(line) {
  const fields = []; let field = '', quoted = false, closed = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') { quoted = false; closed = true; }
      else field += char;
    } else if (char === ',') { fields.push(field); field = ''; closed = false; }
    else if (char === '"') { requireThat(field === '' && !closed, 'Malformed CSV quote'); quoted = true; }
    else { requireThat(!closed, 'Unexpected text after CSV quote'); field += char; }
  }
  requireThat(!quoted, 'Unclosed CSV quote (multiline fields unsupported)');
  fields.push(field); return fields;
}
export async function readSamples(file) {
  const rows = []; for await (const line of lines(file)) if (line.trim()) rows.push(parseCSVLine(line.replace(/^\uFEFF/, '')));
  requireThat(rows.length > 1, 'Sample sheet must contain a header and at least one sample');
  const header = rows.shift();
  requireThat(new Set(header).size === header.length, 'Duplicate sample sheet columns');
  requireThat(REQUIRED_COLUMNS.every(key => header.includes(key)), `Required columns: ${REQUIRED_COLUMNS.join(', ')}`);
  const samples = rows.map(row => {
    requireThat(row.length === header.length, 'CSV column count mismatch');
    const sample = Object.fromEntries(header.map((key, i) => [key, row[i]]));
    requireThat(REQUIRED_COLUMNS.every(key => sample[key].trim()), 'Empty required sample field');
    requireThat(/^[A-Za-z0-9_-]+$/.test(sample.sample_id), 'sample_id must use letters, digits, _ or -');
    sample.matrix_dir = path.resolve(path.dirname(file), sample.matrix_dir);
    return sample;
  });
  requireThat(new Set(samples.map(s => s.sample_id)).size === samples.length, 'Duplicate sample_id');
  return samples;
}
async function findInput(dir, name) {
  for (const suffix of ['', '.gz']) {
    try { await fs.access(path.join(dir, name + suffix)); return path.join(dir, name + suffix); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  throw new Error(`Missing ${name}[.gz] in ${dir}`);
}
export async function copySamples(samples, target, metadata) {
  await fs.mkdir(target, { recursive: true });
  const output = [];
  for (const sample of samples) {
    const relative = `samples/${sample.sample_id}`;
    const destination = path.join(target, relative);
    await fs.mkdir(destination, { recursive: true });
    for (const name of ['matrix.mtx', 'features.tsv', 'barcodes.tsv']) {
      const input = await findInput(sample.matrix_dir, name);
      await fs.copyFile(input, path.join(destination, path.basename(input)));
    }
    output.push({ ...sample, matrix_dir: relative });
  }
  await writeJSON(path.join(target, 'bundle.json'), { schema_version: 1, ...metadata, samples: output });
}
export async function loadMatrix(dir) {
  const features = [], barcodes = [];
  for await (const line of lines(await findInput(dir, 'features.tsv'))) {
    const f = line.split('\t');
    requireThat(f.length >= 2 && f[0] && f[1], 'features.tsv requires gene ID and gene name');
    requireThat(f.length < 3 || f[2] === 'Gene Expression', 'v0.1 only supports Gene Expression features');
    features.push(f);
  }
  for await (const line of lines(await findInput(dir, 'barcodes.tsv'))) {
    requireThat(line.length > 0 && !/[\t ]/.test(line), 'Invalid barcode'); barcodes.push(line);
  }
  requireThat(features.length > 0 && barcodes.length > 0, 'Empty features or barcodes');
  requireThat(new Set(features.map(f => f[0])).size === features.length, 'Duplicate feature IDs');
  requireThat(new Set(barcodes).size === barcodes.length, 'Duplicate cell barcodes');
  let header = false, dimensions = false, expected = 0, seen = 0;
  const entries = [];
  const genes = barcodes.map(() => new Set());
  const totals = barcodes.map(() => 0), mitochondrial = barcodes.map(() => 0);
  for await (const line of lines(await findInput(dir, 'matrix.mtx'))) {
    if (!header) { requireThat(line.trim() === '%%MatrixMarket matrix coordinate integer general', 'Requires Matrix Market coordinate integer general raw counts'); header = true; continue; }
    if (!line.trim() || line.startsWith('%')) continue;
    const values = line.trim().split(/\s+/).map(Number);
    requireThat(values.length === 3 && values.every(Number.isSafeInteger), 'Invalid integer Matrix Market record');
    if (!dimensions) {
      const [rows, columns, nnz] = values;
      requireThat(rows === features.length && columns === barcodes.length, 'Matrix dimensions disagree with features/barcodes');
      requireThat(nnz >= 0 && nnz <= MAX_ENTRIES, `Prototype limit: ${MAX_ENTRIES} sparse entries per sample; use a production adapter for larger matrices`);
      expected = nnz; dimensions = true; continue;
    }
    const [row, column, count] = values;
    requireThat(row >= 1 && row <= features.length && column >= 1 && column <= barcodes.length && count >= 0, 'Out-of-range index or negative count');
    requireThat(++seen <= expected, 'More matrix entries than declared');
    entries.push(values);
    if (count > 0) {
      genes[column - 1].add(row);
      totals[column - 1] += count;
      if (/^MT-/i.test(features[row - 1][1])) mitochondrial[column - 1] += count;
      requireThat(Number.isSafeInteger(totals[column - 1]), 'Cell count exceeds safe integer range');
    }
  }
  requireThat(header && dimensions && seen === expected, 'Truncated matrix or incorrect entry count');
  return { features, barcodes, entries, metrics: barcodes.map((barcode, i) => ({ barcode, n_counts: totals[i], n_genes: genes[i].size, pct_mito: totals[i] ? 100 * mitochondrial[i] / totals[i] : 0 })) };
}
export async function loadBundle(root) {
  const bundle = await readJSON(path.join(root, 'bundle.json'));
  requireThat(bundle.schema_version === 1 && ['human', 'mouse'].includes(bundle.species) && typeof bundle.reference === 'string' && bundle.reference.trim(), 'Invalid bundle species/reference/schema');
  requireThat(Array.isArray(bundle.samples) && bundle.samples.length > 0, 'Bundle has no samples');
  requireThat(new Set(bundle.samples.map(s => s.sample_id)).size === bundle.samples.length, 'Duplicate bundle sample_id');
  const matrices = [];
  for (const sample of bundle.samples) {
    requireThat(['sample_id', 'donor_id', 'condition', 'batch', 'matrix_dir'].every(k => typeof sample[k] === 'string' && sample[k].trim()), 'Missing sample metadata');
    matrices.push({ sample, matrix: await loadMatrix(safeRelative(root, sample.matrix_dir)) });
  }
  return { bundle, matrices };
}
export function validateThresholds(t) {
  requireThat(t && Number.isSafeInteger(t.min_genes) && t.min_genes >= 0 && Number.isSafeInteger(t.min_counts) && t.min_counts >= 1 && Number.isSafeInteger(t.max_genes) && t.max_genes >= t.min_genes && Number.isFinite(t.max_pct_mito) && t.max_pct_mito >= 0 && t.max_pct_mito <= 100, 'Invalid QC thresholds: min_counts >=1; 0<=min_genes<=max_genes; 0<=max_pct_mito<=100');
}
export const keepCell = (cell, t) => cell.n_genes >= t.min_genes && cell.n_genes <= t.max_genes && cell.n_counts >= t.min_counts && cell.pct_mito <= t.max_pct_mito;
export async function writeFiltered(matrix, keep, destination) {
  await fs.mkdir(destination, { recursive: true });
  const remap = new Map();
  matrix.barcodes.forEach((_, i) => { if (keep[i]) remap.set(i + 1, remap.size + 1); });
  const entries = matrix.entries.filter(([, column]) => remap.has(column));
  await fs.writeFile(path.join(destination, 'features.tsv'), matrix.features.map(f => f.join('\t')).join('\n') + '\n');
  await fs.writeFile(path.join(destination, 'barcodes.tsv'), matrix.barcodes.filter((_, i) => keep[i]).join('\n') + '\n');
  await fs.writeFile(path.join(destination, 'matrix.mtx'), `%%MatrixMarket matrix coordinate integer general\n% labflow filtered raw counts\n${matrix.features.length} ${remap.size} ${entries.length}\n` + entries.map(([row, column, value]) => `${row} ${remap.get(column)} ${value}\n`).join(''));
}
