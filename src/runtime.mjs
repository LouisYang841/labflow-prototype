import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { id, now, digest, inventory, readJSON, writeJSON, requireThat, VERSION } from './io.mjs';
import { validateThresholds } from './counts.mjs';
import { OPERATIONS, htmlPage, escape } from './modules.mjs';

export async function implementationHash() {
  return digest(JSON.stringify(await inventory(path.dirname(fileURLToPath(import.meta.url)))));
}
export function validateDefinition(def) {
  requireThat(def.schema_version === 1 && typeof def.id === 'string' && Array.isArray(def.steps) && def.steps.length && def.artifacts && typeof def.artifacts === 'object', 'Invalid workflow definition');
  requireThat(new Set(def.steps.map(s => s.id)).size === def.steps.length, 'Duplicate step IDs');
  const producers = new Map();
  const artifactIds = Object.keys(def.artifacts);
  requireThat(artifactIds.every(a => /^[A-Za-z][A-Za-z0-9_]*$/.test(a)), 'Invalid artifact definition ID');
  for (const step of def.steps) {
    requireThat(/^[A-Za-z][A-Za-z0-9_]*$/.test(step.id), 'Invalid step ID');
    requireThat(['human', 'analysis', 'tool', 'code'].includes(step.kind), `Unsupported node kind: ${step.kind}`);
    const human = step.kind === 'human';
    const spec = human ? { inputTypes: { metrics: 'single_cell.qc_metrics' }, outputTypes: { decision: 'decision.qc' } } : OPERATIONS[step.operation];
    requireThat(spec, `Unknown operation: ${step.operation}`);
    for (const [ports, types, output] of [[step.inputs, spec.inputTypes, false], [step.outputs, spec.outputTypes, true]]) {
      requireThat(ports && Object.keys(ports).sort().join() === Object.keys(types).sort().join(), `Wrong ports for ${step.id}`);
      for (const [port, a] of Object.entries(ports)) {
        requireThat(def.artifacts[a]?.semantic_type === types[port], `Type mismatch on ${step.id}.${port}`);
        if (output) { requireThat(!producers.has(a), `Multiple producers for ${a}`); producers.set(a, step.id); }
      }
    }
  }
  for (const a of artifactIds) {
    requireThat(['input', 'output'].includes(def.artifacts[a].role), `Invalid role for ${a}`);
    requireThat((def.artifacts[a].role === 'output') === producers.has(a), `Producer/role mismatch for ${a}`);
  }
  const available = new Set(artifactIds.filter(a => def.artifacts[a].role === 'input'));
  let pending = [...def.steps];
  while (pending.length) {
    const ready = pending.filter(s => Object.values(s.inputs).every(a => available.has(a)));
    requireThat(ready.length > 0, 'Workflow has a cycle or unresolved dependency');
    for (const s of ready) Object.values(s.outputs).forEach(a => available.add(a));
    pending = pending.filter(s => !ready.includes(s));
  }
}
export async function createRun(store, definition, params = {}) {
  validateDefinition(definition);
  if (definition.steps.some(s => s.operation === 'counts.qc')) validateThresholds(params.qc);
  const run = { schema_version: 1, id: id('run'), workflow: structuredClone(definition), workflow_hash: digest(JSON.stringify(definition)), implementation_hash: await implementationHash(), engine_version: VERSION, params: structuredClone(params), params_hash: digest(JSON.stringify(params)), created_at: now(), status: 'DRAFT', bindings: Object.fromEntries(Object.keys(definition.artifacts).map(a => [a, null])), steps: Object.fromEntries(definition.steps.map(s => [s.id, { status: 'PENDING', attempts: [] }])), events: [] };
  await save(store, run, 'RUN_CREATED'); return run;
}
async function save(store, run, event, detail = {}) {
  run.events.push({ at: now(), event, ...detail }); await store.saveRun(run);
}
async function checkedRun(store, runId) {
  const run = await store.run(runId);
  requireThat(run.workflow_hash === digest(JSON.stringify(run.workflow)), 'Workflow snapshot changed');
  requireThat(run.params_hash === digest(JSON.stringify(run.params)), 'Parameter snapshot changed');
  return run;
}
export async function bind(store, runId, slot, artifactId) {
  const run = await checkedRun(store, runId);
  requireThat(['DRAFT', 'WAITING_FOR_INPUT'].includes(run.status) && Object.values(run.steps).every(s => !s.attempts.length), 'Input bindings are frozen once execution starts; create another run');
  const contract = run.workflow.artifacts[slot];
  requireThat(contract?.role === 'input', 'Only declared input artifacts can be bound');
  requireThat(!run.bindings[slot] || run.bindings[slot] === artifactId, 'Input already bound; create a new run to replace it');
  const artifact = await store.verify(artifactId, contract.semantic_type);
  for (const [key, expected] of Object.entries(contract.constraints ?? {})) requireThat(artifact.metadata[key] === expected, `Constraint mismatch: ${key}`);
  run.bindings[slot] = artifactId; await save(store, run, 'ARTIFACT_BOUND', { slot, artifact_id: artifactId }); return run;
}
export async function executeRun(store, runId) {
  const run = await checkedRun(store, runId);
  requireThat(run.implementation_hash === await implementationHash(), 'Implementation changed since run creation; create a new run');
  requireThat(run.status !== 'REJECTED', 'Run rejected; create a new run for revised analysis');
  // Verify all existing bindings, including completed results, before skipping completed steps.
  for (const [slot, artifactId] of Object.entries(run.bindings)) if (artifactId) await store.verify(artifactId, run.workflow.artifacts[slot].semantic_type);
  if (run.status === 'COMPLETED') return run;
  if (Object.entries(run.workflow.artifacts).some(([a, d]) => d.role === 'input' && !run.bindings[a])) {
    run.status = 'WAITING_FOR_INPUT'; await save(store, run, 'INPUT_REQUIRED'); return run;
  }
  run.status = 'RUNNING'; await save(store, run, 'RUN_STARTED');
  for (const state of Object.values(run.steps)) {
    for (const attempt of state.attempts) if (attempt.status === 'RUNNING') {
      attempt.status = 'INTERRUPTED'; attempt.finished_at = now();
    }
  }
  let progressed;
  do {
    progressed = false;
    for (const step of run.workflow.steps) {
      const state = run.steps[step.id];
      if (state.status === 'COMPLETED' || !Object.values(step.inputs).every(a => run.bindings[a])) continue;
      if (step.kind === 'human') { state.status = 'WAITING_FOR_REVIEW'; continue; }
      const attempt = { id: id('attempt'), started_at: now(), status: 'RUNNING', input_ids: Object.fromEntries(Object.entries(step.inputs).map(([port, a]) => [port, run.bindings[a]])) };
      state.attempts.push(attempt); state.status = 'RUNNING'; await save(store, run, 'STEP_STARTED', { step_id: step.id, attempt_id: attempt.id });
      try {
        const spec = OPERATIONS[step.operation];
        const inputs = {};
        for (const [port, a] of Object.entries(step.inputs)) {
          const artifact = await store.verify(run.bindings[a], spec.inputTypes[port]);
          inputs[port] = { ...artifact, path: store.data(artifact.id) };
        }
        // v0.1 modules publish one logical artifact which can contain multiple files.
        const [[port, slot]] = Object.entries(step.outputs);
        const artifact = await store.publish(spec.outputTypes[port], output => spec.execute({ inputs, params: run.params, output }), { run_id: run.id, workflow_id: run.workflow.id, step_id: step.id, attempt_id: attempt.id, input_ids: attempt.input_ids, params: run.params, implementation_hash: run.implementation_hash, engine_version: VERSION });
        run.bindings[slot] = artifact.id;
        attempt.output_ids = { [port]: artifact.id }; attempt.status = 'COMPLETED'; attempt.finished_at = now(); state.status = 'COMPLETED';
        await save(store, run, 'STEP_COMPLETED', { step_id: step.id, artifact_id: artifact.id }); progressed = true;
      } catch (error) {
        attempt.status = 'FAILED'; attempt.finished_at = now(); attempt.error = error.message; state.status = 'FAILED'; run.status = 'FAILED';
        await save(store, run, 'STEP_FAILED', { step_id: step.id, error: error.message }); throw error;
      }
    }
  } while (progressed);
  run.status = Object.values(run.steps).every(s => s.status === 'COMPLETED') ? 'COMPLETED' : Object.values(run.steps).some(s => s.status === 'WAITING_FOR_REVIEW') ? 'WAITING_FOR_REVIEW' : 'WAITING_FOR_INPUT';
  await save(store, run, run.status); return run;
}
export async function review(store, runId, stepId, { outcome, author, reason, thresholds }) {
  const run = await checkedRun(store, runId);
  requireThat(run.implementation_hash === await implementationHash(), 'Implementation changed; create a new run');
  const step = run.workflow.steps.find(s => s.id === stepId);
  requireThat(step?.kind === 'human' && run.status === 'WAITING_FOR_REVIEW' && run.steps[stepId].status === 'WAITING_FOR_REVIEW', 'Step is not awaiting review');
  const evidenceId = run.bindings[step.inputs.metrics];
  const evidence = await store.verify(evidenceId, 'single_cell.qc_metrics');
  const metrics = await readJSON(path.join(store.data(evidenceId), 'metrics.json'));
  await store.verify(metrics.input_id, 'single_cell.raw_counts');
  requireThat(Object.values(run.bindings).includes(metrics.input_id), 'QC evidence does not match run counts');
  const decision = { schema_version: 1, outcome, author, reason, reviewed_at: now(), evidence_id: evidence.id, evidence_hash: evidence.content_hash, counts_id: metrics.input_id, thresholds: thresholds ?? run.params.qc };
  const artifact = await store.publish('decision.qc', output => writeJSON(path.join(output, 'decision.json'), decision), { run_id: run.id, step_id: step.id, input_ids: { evidence: evidenceId }, actor: author });
  const slot = step.outputs.decision;
  run.bindings[slot] = artifact.id; run.steps[stepId].status = 'COMPLETED';
  run.status = outcome === 'APPROVED' ? 'READY' : 'REJECTED';
  await save(store, run, 'HUMAN_DECISION', { step_id: step.id, artifact_id: artifact.id, outcome }); return run;
}
export async function reportRun(store, runId, destination) {
  const run = await checkedRun(store, runId);
  const cards = [];
  for (const [slot, definition] of Object.entries(run.workflow.artifacts)) {
    const artifactId = run.bindings[slot];
    let content = '<span class="tag">EMPTY · 尚未绑定</span>';
    if (artifactId) {
      let status = 'READY', error = '';
      try { await store.verify(artifactId, definition.semantic_type); }
      catch (e) { status = 'INVALID / UNAVAILABLE'; error = e.message; }
      const artifact = await store.artifact(artifactId).catch(() => null);
      content = `<span class="tag">${status}</span><p><code>${escape(artifactId)}</code></p><p>${escape(error)}</p>`;
      if (artifact) content += `<p>${escape(JSON.stringify(artifact.metadata))}</p><p>来源：${escape(JSON.stringify(artifact.provenance))}</p>${Object.keys(artifact.files).map(file => `<p><a href="${escape('file://' + path.join(store.data(artifactId), file))}">${escape(file)}</a></p>`).join('')}`;
    }
    cards.push(`<article><h3>${escape(slot)}</h3><p>${escape(definition.semantic_type)}</p>${content}</article>`);
  }
  const graph = run.workflow.steps.map(s => `${Object.values(s.inputs).join(' + ')} → [${s.id}: ${run.steps[s.id].status}] → ${Object.values(s.outputs).join(' + ')}`).join('\n');
  await fs.mkdir(path.dirname(path.resolve(destination)), { recursive: true });
  await fs.writeFile(destination, htmlPage(`工作流 ${run.workflow.id}`, `<p>运行 <code>${escape(run.id)}</code> · ${escape(run.status)}</p><pre>${escape(graph)}</pre><p>关键产物均独立展示；这是只读运行报告，尚未实现拖拽画布。</p><div class="grid">${cards.join('')}</div><details><summary>运行参数</summary><pre>${escape(JSON.stringify(run.params, null, 2))}</pre></details><details><summary>审计事件</summary><pre>${escape(JSON.stringify(run.events, null, 2))}</pre></details>`));
}
