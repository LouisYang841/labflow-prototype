import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJSON, requireThat } from './io.mjs';
import { readSamples, copySamples } from './counts.mjs';
import { validatePayload } from './store.mjs';
import { createRun, bind, executeRun } from './runtime.mjs';
import { makeDemo } from './demo.mjs';

const project = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const builtinWorkflow = name => {
  requireThat(['qc', 'summary'].includes(name), 'Unknown workflow template');
  return readJSON(path.join(project, 'workflows', `${name}.json`));
};
export async function importSamples(store, { samplesheet, species, reference }) {
  requireThat(['human', 'mouse'].includes(species) && typeof reference === 'string' && reference.trim(), 'Specify species and reference');
  requireThat(typeof samplesheet === 'string' && samplesheet.trim(), 'Specify server-side samplesheet path');
  const samples = await readSamples(path.resolve(samplesheet));
  return store.publish('single_cell.raw_counts', out => copySamples(samples, out, { species, reference }), { source: 'manual_import', samplesheet: path.resolve(samplesheet), reference_annotation: 'user-declared, not independently inferred' });
}
export async function seedDemo(store) {
  const root = path.join(store.root, `synthetic-${Date.now()}`);
  const samplesheet = await makeDemo(root);
  const samples = await readSamples(samplesheet);
  const artifact = await store.publish('single_cell.raw_counts', out => copySamples(samples, out, { species: 'human', reference: 'SYNTHETIC_DEMO', synthetic: true }), { source: 'synthetic_demo' });
  const a = await createRun(store, await builtinWorkflow('qc'), await readJSON(path.join(project, 'examples/params.json')));
  const b = await createRun(store, await builtinWorkflow('summary'));
  await bind(store, a.id, 'raw_counts', artifact.id);
  await executeRun(store, a.id);
  await executeRun(store, b.id);
  return { qc_run: a.id, summary_run: b.id, synthetic: true };
}
async function readDirectory(dir) {
  try { return await fs.readdir(dir); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
export async function state(store) {
  const runs = [], artifacts = [];
  for (const file of await readDirectory(path.join(store.root, 'runs'))) if (/^run_[a-f0-9]{32}\.json$/.test(file)) runs.push(await readJSON(path.join(store.root, 'runs', file)));
  for (const entry of await readDirectory(path.join(store.root, 'artifacts'))) if (/^art_[a-f0-9]{32}$/.test(entry)) artifacts.push(await store.artifact(entry));
  runs.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return { workspace: store.root, runs, artifacts, templates: ['qc','summary'] };
}
export async function inspectNode(store, runId, kind, nodeId) {
  const run = await store.run(runId);
  const diagnostics = [];
  if (kind === 'artifact') {
    const definition = run.workflow.artifacts[nodeId];
    requireThat(definition, 'Unknown artifact node');
    const artifactId = run.bindings[nodeId];
    const producer = run.workflow.steps.find(s => Object.values(s.outputs).includes(nodeId));
    const consumers = run.workflow.steps.filter(s => Object.values(s.inputs).includes(nodeId)).map(s => s.id);
    let artifact = null, preview = null, status = 'EMPTY';
    if (artifactId) {
      try {
        artifact = await store.verify(artifactId, definition.semantic_type);
        diagnostics.push({ level: 'pass', code: 'CONTENT_INTEGRITY', message: 'Files match the registered SHA-256 inventory.' });
        const actual = await validatePayload(definition.semantic_type, store.data(artifactId));
        for (const [key, value] of Object.entries(definition.constraints ?? {})) requireThat(actual[key] === value, `Constraint mismatch: ${key}`);
        diagnostics.push({ level: 'pass', code: 'SEMANTIC_VALIDATION', message: 'Payload structure and declared contract validated.', details: actual });
        status = 'READY';
        if (definition.semantic_type === 'single_cell.qc_metrics') {
          const metrics = await readJSON(path.join(store.data(artifactId), 'metrics.json'));
          preview = { ...metrics, cells: metrics.cells.slice(0, 100), total_cells: metrics.cells.length };
        } else if (definition.semantic_type === 'decision.qc') preview = await readJSON(path.join(store.data(artifactId), 'decision.json'));
        else if (definition.semantic_type === 'summary.sample_qc') preview = await readJSON(path.join(store.data(artifactId), 'summary.json'));
        else preview = await readJSON(path.join(store.data(artifactId), 'bundle.json'));
        if (artifact.metadata.reference === 'SYNTHETIC_DEMO') diagnostics.push({ level: 'warning', code: 'SYNTHETIC_DATA', message: 'Synthetic fixture only; cannot support biological conclusions.' });
        if (artifact.metadata.mitochondrial_rule) diagnostics.push({ level: 'warning', code: 'MITO_SYMBOL_RULE', message: artifact.metadata.mitochondrial_rule });
        if (artifact.metadata.reference) diagnostics.push({ level: 'info', code: 'DECLARED_REFERENCE', message: 'Species/reference labels are user-declared; reference identity was not independently verified.' });
      } catch (error) {
        status = 'INVALID';
        artifact ??= await store.artifact(artifactId).catch(() => null);
        diagnostics.push({ level: 'error', code: 'ARTIFACT_VALIDATION_FAILED', message: error.message });
      }
    } else {
      diagnostics.push({ level: 'info', code: definition.role === 'input' ? 'UNBOUND_INPUT' : 'OUTPUT_NOT_PRODUCED', message: definition.role === 'input' ? 'Bind a compatible artifact instance to supply this input.' : 'Logical artifact is declared; no data instance has been produced.' });
    }
    if (producer) {
      const execution = run.steps[producer.id];
      for (const attempt of execution.attempts.filter(a => ['FAILED','INTERRUPTED'].includes(a.status))) diagnostics.push({ level: attempt.status === 'FAILED' ? 'error' : 'warning', code: `PRODUCER_${attempt.status}`, message: attempt.error ?? 'Previous execution was interrupted.', attempt_id: attempt.id });
      if (execution.status === 'WAITING_FOR_REVIEW') diagnostics.push({ level: 'info', code: 'WAITING_FOR_REVIEW', message: 'Human review is required before this artifact can be produced.' });
      if (!artifactId && producer.kind !== 'human' && Object.values(producer.inputs).some(slot => !run.bindings[slot])) diagnostics.push({ level: 'info', code: 'UPSTREAM_NOT_READY', message: 'One or more upstream artifacts are not bound yet.' });
    }
    return { kind, id: nodeId, status, definition, artifact, preview, producer: producer?.id, consumers, execution: producer ? run.steps[producer.id] : null, diagnostics };
  }
  requireThat(kind === 'process', 'Unknown node kind');
  const step = run.workflow.steps.find(s => s.id === nodeId);
  requireThat(step, 'Unknown process node');
  const execution = run.steps[nodeId];
  for (const attempt of execution.attempts) {
    if (attempt.error) diagnostics.push({ level: 'error', code: 'EXECUTION_FAILED', message: attempt.error, attempt_id: attempt.id });
    else if (attempt.status === 'COMPLETED') diagnostics.push({ level: 'pass', code: 'EXECUTION_COMPLETED', message: 'Execution completed and output artifact was validated.', attempt_id: attempt.id });
    else if (attempt.status === 'INTERRUPTED') diagnostics.push({ level: 'warning', code: 'EXECUTION_INTERRUPTED', message: 'Previous execution was interrupted.', attempt_id: attempt.id });
  }
  for (const [port, slot] of Object.entries(step.inputs)) {
    const artifactId = run.bindings[slot];
    if (!artifactId) diagnostics.push({ level: 'info', code: 'MISSING_INPUT', message: `Input ${port} is waiting for ${slot}.` });
    else try { await store.verify(artifactId, run.workflow.artifacts[slot].semantic_type); }
    catch (error) { diagnostics.push({ level: 'error', code: 'INVALID_INPUT', message: `${port}: ${error.message}` }); }
  }
  if (step.kind === 'human' && execution.status === 'WAITING_FOR_REVIEW') diagnostics.push({ level: 'info', code: 'HUMAN_ACTION_REQUIRED', message: 'Review the QC evidence, provide thresholds, identity and reasoning, then approve or reject.' });
  if (step.operation === 'counts.qc') diagnostics.push({ level: 'warning', code: 'METHOD_SCOPE', message: 'Computes library size, detected genes and mitochondrial fraction only; doublets and ambient RNA are not assessed.' });
  let decision = null;
  if (step.kind === 'human' && run.bindings[step.outputs.decision]) decision = await readJSON(path.join(store.data(run.bindings[step.outputs.decision]), 'decision.json'));
  return { kind, id: nodeId, node_kind: step.kind, status: execution.status, definition: step, params: run.params, execution, decision, diagnostics,
    inputs: Object.fromEntries(Object.entries(step.inputs).map(([p,s]) => [p, { slot: s, artifact_id: run.bindings[s] }])),
    outputs: Object.fromEntries(Object.entries(step.outputs).map(([p,s]) => [p, { slot: s, artifact_id: run.bindings[s] }])) };
}
