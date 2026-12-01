import fs from 'node:fs/promises';
import path from 'node:path';
import { id, now, inventory, digest, readJSON, writeJSON, requireThat, checkedId } from './io.mjs';
import { loadBundle, validateThresholds } from './counts.mjs';

export const TYPES = new Set(['single_cell.raw_counts', 'single_cell.filtered_counts', 'single_cell.qc_metrics', 'decision.qc', 'summary.sample_qc']);
export class Store {
  constructor(root) { this.root = path.resolve(root); }
  objectDir(artifactId) { return path.join(this.root, 'artifacts', checkedId(artifactId, 'art')); }
  runFile(runId) { return path.join(this.root, 'runs', `${checkedId(runId, 'run')}.json`); }
  async saveRun(run) { await writeJSON(this.runFile(run.id), run); }
  async run(runId) { return readJSON(this.runFile(runId)); }
  async artifact(artifactId) { return readJSON(path.join(this.objectDir(artifactId), 'artifact.json')); }
  async verify(artifactId, expectedType) {
    const artifact = await this.artifact(artifactId);
    requireThat(artifact.id === artifactId && TYPES.has(artifact.semantic_type), 'Invalid artifact manifest');
    if (expectedType) requireThat(artifact.semantic_type === expectedType, `Type mismatch: expected ${expectedType}, got ${artifact.semantic_type}`);
    const actual = await inventory(path.join(this.objectDir(artifactId), 'data'));
    requireThat(digest(JSON.stringify(actual)) === artifact.content_hash, `Artifact modified or unavailable: ${artifactId}`);
    requireThat(digest(JSON.stringify(artifact.files)) === artifact.content_hash, 'Manifest inventory mismatch');
    return artifact;
  }
  async publish(semanticType, build, provenance = {}) {
    requireThat(TYPES.has(semanticType), `Unknown semantic type ${semanticType}`);
    const artifactId = id('art');
    const destination = this.objectDir(artifactId), stage = `${destination}.staging`;
    await fs.mkdir(path.join(stage, 'data'), { recursive: true });
    try {
      await build(path.join(stage, 'data'));
      const metadata = await validatePayload(semanticType, path.join(stage, 'data'));
      const files = await inventory(path.join(stage, 'data'));
      const artifact = { schema_version: 1, id: artifactId, semantic_type: semanticType, representation: 'directory', created_at: now(), files, content_hash: digest(JSON.stringify(files)), metadata, provenance };
      await writeJSON(path.join(stage, 'artifact.json'), artifact);
      await fs.rename(stage, destination);
      return artifact;
    } catch (error) { await fs.rm(stage, { recursive: true, force: true }); throw error; }
  }
  data(artifactId) { return path.join(this.objectDir(artifactId), 'data'); }
}
export async function validatePayload(type, root) {
  if (type.endsWith('raw_counts') || type.endsWith('filtered_counts')) {
    const { bundle, matrices } = await loadBundle(root);
    return { species: bundle.species, reference: bundle.reference, value_type: 'raw_counts', sample_count: matrices.length, cell_count: matrices.reduce((n, x) => n + x.matrix.barcodes.length, 0), mitochondrial_rule: 'gene symbol /^MT-/i; verify suitability for your annotation' };
  }
  if (type === 'decision.qc') {
    const decision = await readJSON(path.join(root, 'decision.json'));
    requireThat(['APPROVED', 'REJECTED'].includes(decision.outcome) && decision.author?.trim() && decision.reason?.trim() && decision.evidence_id, 'Invalid decision');
    validateThresholds(decision.thresholds);
    return { outcome: decision.outcome, evidence_id: decision.evidence_id };
  }
  if (type === 'single_cell.qc_metrics') {
    const data = await readJSON(path.join(root, 'metrics.json'));
    requireThat(Array.isArray(data.cells) && data.cells.length > 0 && data.input_id, 'Invalid QC metrics');
    requireThat(data.cells.every(c => Number.isSafeInteger(c.n_counts) && c.n_counts >= 0 && Number.isSafeInteger(c.n_genes) && c.n_genes >= 0 && Number.isFinite(c.pct_mito) && c.pct_mito >= 0 && c.pct_mito <= 100), 'Invalid cell QC values');
    return { cell_count: data.cells.length, input_id: data.input_id };
  }
  const summary = await readJSON(path.join(root, 'summary.json'));
  requireThat(Array.isArray(summary.samples) && summary.samples.length > 0, 'Invalid sample summary');
  return { sample_count: summary.samples.length };
}
