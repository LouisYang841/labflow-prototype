import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { Store } from '../src/store.mjs';
import { readJSON, writeJSON, withLock } from '../src/io.mjs';
import { copySamples, readSamples, loadMatrix, parseCSVLine } from '../src/counts.mjs';
import { makeDemo } from '../src/demo.mjs';
import { builtinWorkflow, seedDemo, inspectNode } from '../src/service.mjs';
import { createRun, bind, executeRun, review, validateDefinition } from '../src/runtime.mjs';
import { createServer } from '../src/server.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'labflow-test-'));
  t.after(() => fs.rm(root, { recursive:true, force:true }));
  return { root, store:new Store(path.join(root,'store')) };
}
const params = { qc:{ min_genes:2, max_genes:6000, min_counts:3, max_pct_mito:20 } };
const approve = { outcome:'APPROVED', author:'Synthetic test reviewer', reason:'Automated software fixture, not a human research approval' };

test('end-to-end: empty input, QC pause, review, filtering, cross-workflow binding and resume', async t => {
  const {store} = await fixture(t);
  const seeded = await seedDemo(store);
  let a = await store.run(seeded.qc_run), b = await store.run(seeded.summary_run);
  assert.equal(a.status,'WAITING_FOR_REVIEW'); assert.equal(b.status,'WAITING_FOR_INPUT');
  assert.equal(a.bindings.qc_decision,null); assert.equal(b.bindings.filtered_counts,null);
  const metrics = await readJSON(path.join(store.data(a.bindings.qc_metrics),'metrics.json'));
  assert.equal(metrics.cells.length,8); assert.equal(metrics.cells.filter(c=>c.proposed_keep).length,4);
  assert.equal(metrics.cells[0].n_counts,8); assert.equal(metrics.cells[0].n_genes,2);
  assert.equal(metrics.cells[1].pct_mito,100/7);
  await executeRun(store,a.id);
  assert.equal((await store.run(a.id)).steps.qc.attempts.length,1);
  await assert.rejects(bind(store,a.id,'raw_counts',a.bindings.raw_counts),/frozen/);
  await review(store,a.id,'review_qc',approve);
  a = await executeRun(store,a.id); assert.equal(a.status,'COMPLETED');
  const filtered = await store.verify(a.bindings.filtered_counts,'single_cell.filtered_counts');
  assert.equal(filtered.metadata.cell_count,4);
  assert.equal(filtered.provenance.input_ids.decision,a.bindings.qc_decision);
  const decision = await readJSON(path.join(store.data(a.bindings.qc_decision),'decision.json'));
  assert.equal(decision.evidence_id,a.bindings.qc_metrics);
  assert.equal(decision.counts_id,a.bindings.raw_counts);
  await assert.rejects(bind(store,b.id,'filtered_counts',a.bindings.raw_counts),/Type mismatch/);
  await bind(store,b.id,'filtered_counts',filtered.id);
  b = await executeRun(store,b.id); assert.equal(b.status,'COMPLETED');
  const summary = await readJSON(path.join(store.data(b.bindings.sample_summary),'summary.json'));
  assert.equal(summary.input_id,filtered.id);
  assert.deepEqual(summary.samples.map(s=>s.cells),[2,2]);
  assert.deepEqual(summary.samples.map(s=>s.total_umis),[15,20]);
  const before = structuredClone(a.bindings);
  a = await executeRun(store,a.id); assert.deepEqual(a.bindings,before); assert.equal(a.steps.filter.attempts.length,1);
});

test('rejection is persisted, does not filter and cannot be overwritten by a second review', async t => {
  const {store} = await fixture(t); const seeded = await seedDemo(store);
  const run = await review(store,seeded.qc_run,'review_qc',{...approve,outcome:'REJECTED'});
  assert.equal(run.status,'REJECTED'); assert.equal(run.bindings.filtered_counts,null);
  await assert.rejects(executeRun(store,run.id),/rejected/);
  await assert.rejects(review(store,run.id,'review_qc',approve),/not awaiting/);
});

test('invalid decisions are rejected; threshold overrides are traceable', async t => {
  const {store} = await fixture(t); const seeded = await seedDemo(store);
  await assert.rejects(review(store,seeded.qc_run,'review_qc',{...approve,author:' '}),/Invalid decision/);
  await assert.rejects(review(store,seeded.qc_run,'review_qc',{...approve,thresholds:{...params.qc,min_counts:0}}),/thresholds/);
  assert.equal((await store.run(seeded.qc_run)).status,'WAITING_FOR_REVIEW');
  await review(store,seeded.qc_run,'review_qc',{...approve,thresholds:{...params.qc,max_pct_mito:0}});
  const run = await executeRun(store,seeded.qc_run);
  assert.equal((await store.verify(run.bindings.filtered_counts)).metadata.cell_count,2);
  assert.equal(run.params.qc.max_pct_mito,20); // Original proposal is preserved.
});

test('failed computation has diagnostic messages on both process and expected artifact', async t => {
  const {store} = await fixture(t); const seeded = await seedDemo(store);
  await review(store,seeded.qc_run,'review_qc',{...approve,thresholds:{...params.qc,min_genes:6000}});
  await assert.rejects(executeRun(store,seeded.qc_run),/No cells pass QC/);
  const run = await store.run(seeded.qc_run);
  assert.equal(run.status,'FAILED'); assert.equal(run.steps.filter.attempts[0].status,'FAILED');
  const process = await inspectNode(store,run.id,'process','filter');
  assert.ok(process.diagnostics.some(d=>d.code==='EXECUTION_FAILED'));
  const artifact = await inspectNode(store,run.id,'artifact','filtered_counts');
  assert.equal(artifact.status,'EMPTY'); assert.ok(artifact.diagnostics.some(d=>d.code==='PRODUCER_FAILED'));
  assert.equal(artifact.artifact,null);
  const qcArtifact = run.bindings.qc_metrics;
  await assert.rejects(executeRun(store,run.id),/No cells pass QC/);
  const retried = await store.run(run.id);
  assert.equal(retried.steps.filter.attempts.length,2);
  assert.equal(retried.steps.qc.attempts.length,1);
  assert.equal(retried.bindings.qc_metrics,qcArtifact);
});

test('sample with zero retained cells is explicitly excluded and remains visible downstream', async t => {
  const {store} = await fixture(t); const seeded = await seedDemo(store);
  await review(store,seeded.qc_run,'review_qc',{...approve,thresholds:{...params.qc,min_counts:9}});
  const run=await executeRun(store,seeded.qc_run);
  const bundle=await readJSON(path.join(store.data(run.bindings.filtered_counts),'bundle.json'));
  assert.deepEqual(bundle.samples.map(s=>s.sample_id),['case_1']);
  assert.equal(bundle.filtering.excluded_samples[0].sample_id,'control_1');
  await bind(store,seeded.summary_run,'filtered_counts',run.bindings.filtered_counts);
  const downstream=await executeRun(store,seeded.summary_run);
  const summary=await readJSON(path.join(store.data(downstream.bindings.sample_summary),'summary.json'));
  assert.equal(summary.samples[0].cells,1);
  assert.equal(summary.excluded_samples[0].sample_id,'control_1');
});

test('tampered payload is detected on node selection and before completed-step reuse', async t => {
  const {store} = await fixture(t); const seeded = await seedDemo(store);
  const run = await store.run(seeded.qc_run);
  const file = path.join(store.data(run.bindings.raw_counts),'samples/control_1/matrix.mtx');
  await fs.appendFile(file,'% mutation\n');
  await assert.rejects(executeRun(store,run.id),/modified/);
  const inspected = await inspectNode(store,run.id,'artifact','raw_counts');
  assert.equal(inspected.status,'INVALID'); assert.ok(inspected.diagnostics.some(d=>d.code==='ARTIFACT_VALIDATION_FAILED'));
  const process = await inspectNode(store,run.id,'process','qc');
  assert.ok(process.diagnostics.some(d=>d.code==='INVALID_INPUT'));
});

test('snapshots, graph cycles, incompatible ports and workspace locks are enforced', async t => {
  const {store} = await fixture(t);
  const def = await builtinWorkflow('qc');
  const run = await createRun(store,def,params);
  def.steps[0].operation='edited.after.creation'; assert.equal(run.workflow.steps[0].operation,'counts.qc');
  const saved=await store.run(run.id); saved.params.qc.min_genes=0; await store.saveRun(saved);
  await assert.rejects(executeRun(store,run.id),/Parameter snapshot changed/);
  const cycle = await builtinWorkflow('qc'); cycle.steps[0].inputs.counts='filtered_counts';
  assert.throws(()=>validateDefinition(cycle),/Type mismatch/);
  const wrong = await builtinWorkflow('qc'); wrong.steps[0].kind='agent';
  assert.throws(()=>validateDefinition(wrong),/Unsupported node/);
  await withLock(store.root,async()=>assert.rejects(withLock(store.root,()=>{}),/busy/));
  await assert.rejects(store.run('../escape'),/Invalid run ID/);
});

test('matrix parsing validates raw counts and dimensions, supports gzip and duplicate coordinates', async t => {
  const {root} = await fixture(t); await makeDemo(root);
  const dir=path.join(root,'control_1');
  const matrix=path.join(dir,'matrix.mtx');
  const original=await fs.readFile(matrix);
  await fs.writeFile(matrix+'.gz',gzipSync(original));await fs.rm(matrix);
  assert.equal((await loadMatrix(dir)).barcodes.length,4);
  await fs.rm(matrix+'.gz');
  await fs.writeFile(matrix,'%%MatrixMarket matrix coordinate integer general\n3 4 2\n1 1 2\n1 1 3\n');
  const duplicate=await loadMatrix(dir);assert.equal(duplicate.metrics[0].n_genes,1);assert.equal(duplicate.metrics[0].n_counts,5);
  await fs.writeFile(matrix,'%%MatrixMarket matrix coordinate integer general\n3 4 1\n1 1 -1\n');
  await assert.rejects(loadMatrix(dir),/negative/);
  await fs.writeFile(matrix,'%%MatrixMarket matrix coordinate integer general\n2 4 1\n1 1 1\n');
  await assert.rejects(loadMatrix(dir),/dimensions/);
  await fs.writeFile(matrix,'%%MatrixMarket matrix coordinate integer general\n3 4 2\n1 1 1\n');
  await assert.rejects(loadMatrix(dir),/Truncated/);
  assert.deepEqual(parseCSVLine('"a,b",c,"d""e"'),['a,b','c','d"e']);
});

test('web API serves frontend and supports complete review/reuse lifecycle with local-origin checks', async t => {
  const {store} = await fixture(t);const server=createServer(store.root);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base=`http://127.0.0.1:${server.address().port}`;
  async function post(route,data,origin=base){return fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify(data)});}
  const page=await fetch(base);assert.equal(page.status,200);assert.match(await page.text(),/节点详情/);
  assert.equal((await fetch(base+'/app.js')).status,200);
  assert.equal((await post('/api/demo',{},'https://unrelated.example')).status,400);
  assert.equal((await post('/api/demo',{},'null')).status,400);
  const seeded=await (await post('/api/demo',{})).json();
  const qc=await (await fetch(`${base}/api/node?run=${seeded.qc_run}&kind=artifact&id=qc_metrics`)).json();
  assert.equal(qc.status,'READY');assert.equal(qc.preview.total_cells,8);
  assert.ok(qc.diagnostics.some(d=>d.level==='pass'));
  const report=await fetch(`${base}/api/file?artifact=${qc.artifact.id}&path=report.html`);
  assert.equal(report.status,200);assert.match(await report.text(),/等待人工审核/);
  assert.equal((await fetch(`${base}/api/file?artifact=${qc.artifact.id}&path=../../package.json`)).status,400);
  assert.equal((await post('/api/review',{run_id:seeded.qc_run,...approve})).status,200);
  const run=await (await post('/api/run',{run_id:seeded.qc_run})).json();assert.equal(run.status,'COMPLETED');
  assert.equal((await post('/api/bind',{run_id:seeded.summary_run,slot:'filtered_counts',artifact_id:run.bindings.filtered_counts})).status,200);
  const summary=await (await post('/api/run',{run_id:seeded.summary_run})).json();assert.equal(summary.status,'COMPLETED');
  const all=await (await fetch(base+'/api/state')).json();assert.equal(all.runs.length,2);assert.equal(all.artifacts.length,5);
});
