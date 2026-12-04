import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildPages } from '../scripts/build-pages.mjs';
import { createDemoAPI } from '../web/demo-api.js';

async function setup(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'labflow-static-test-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await buildPages(root);const fixture=JSON.parse(await fs.readFile(path.join(root,'demo-fixture.json'),'utf8'));
  return{root,fixture,api:createDemoAPI(fixture)};
}
const reviewer={author:'Browser demo test',reason:'Synthetic software test, not a research approval',outcome:'APPROVED'};
const nodeURL=(run,kind,id)=>`/api/node?run=${run.id}&kind=${kind}&id=${id}`;

test('Pages package is isolated, synthetic, uses relative assets and renders every node detail',async t=>{
  const{root,fixture,api}=await setup(t);
  const html=await fs.readFile(path.join(root,'index.html'),'utf8');
  assert.match(html,/name="labflow-mode" content="demo"/);
  assert.match(html,/href="\.\/style.css"/);assert.match(html,/src="\.\/app.js"/);
  assert.doesNotMatch(html,/(?:href|src)="\/(?:style|app)/);
  assert.deepEqual((await fs.readdir(root)).sort(),['.nojekyll','app.js','demo-api.js','demo-fixture.json','index.html','style.css']);
  assert.equal(fixture.synthetic,true);const state=await api.request('/api/state');
  assert.equal(state.runs.length,2);assert.equal(state.artifacts.length,2);
  for(const run of state.runs){
    for(const slot of Object.keys(run.workflow.artifacts)){
      const detail=await api.request(nodeURL(run,'artifact',slot));assert.equal(detail.kind,'artifact');assert.ok(detail.diagnostics.some(d=>d.code==='BROWSER_DEMO'));
    }
    for(const step of run.workflow.steps){const detail=await api.request(nodeURL(run,'process',step.id));assert.equal(detail.kind,'process');assert.ok(detail.execution);}
  }
  assert.equal(state.artifacts.find(a=>a.semantic_type==='single_cell.raw_counts').metadata.cell_count,8);
  await assert.rejects(api.request('/api/import',{samplesheet:'/private/path'}),/不导入真实数据/);
});

test('Pages demo supports review, actual synthetic filtering, reuse, reports and persisted refresh',async t=>{
  const{fixture}=await setup(t),saved=new Map(),storage={getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)};
  const api=createDemoAPI(fixture,{storage});let state=await api.request('/api/state');
  const qc=state.runs.find(r=>r.workflow.id==='single_cell_qc'),summary=state.runs.find(r=>r.workflow.id==='sample_qc_summary');
  await api.request('/api/review',{run_id:qc.id,...reviewer});
  const run=await api.request('/api/run',{run_id:qc.id});assert.equal(run.status,'COMPLETED');
  const filtered=await api.request(nodeURL(run,'artifact','filtered_counts'));assert.equal(filtered.status,'READY');assert.equal(filtered.artifact.metadata.cell_count,4);
  await assert.rejects(api.request('/api/bind',{run_id:summary.id,slot:'filtered_counts',artifact_id:run.bindings.raw_counts}),/类型不兼容/);
  await api.request('/api/bind',{run_id:summary.id,slot:'filtered_counts',artifact_id:run.bindings.filtered_counts});
  const downstream=await api.request('/api/run',{run_id:summary.id});assert.equal(downstream.status,'COMPLETED');
  const detail=await api.request(nodeURL(downstream,'artifact','sample_summary'));assert.deepEqual(detail.preview.samples.map(s=>s.cells),[2,2]);assert.deepEqual(detail.preview.samples.map(s=>s.total_umis),[15,20]);
  const file=api.fileURL(detail.artifact.id,'report.html');assert.match(await(await fetch(file)).text(),/浏览器演示/);
  assert.equal((await createDemoAPI(fixture,{storage}).request('/api/state')).runs.find(r=>r.id===qc.id).status,'COMPLETED');
  await api.request('/api/demo',{});state=await api.request('/api/state');assert.equal(state.runs.find(r=>r.id===qc.id).status,'WAITING_FOR_REVIEW');assert.equal(state.artifacts.length,2);
});

test('Pages demo preserves failure diagnostics and blocks rejected runs',async t=>{
  const{api}=await setup(t);let state=await api.request('/api/state');let run=state.runs.find(r=>r.workflow.id==='single_cell_qc');
  await api.request('/api/review',{run_id:run.id,...reviewer,thresholds:{min_genes:500,max_genes:6000,min_counts:3,max_pct_mito:20}});
  await assert.rejects(api.request('/api/run',{run_id:run.id}),/没有细胞通过/);
  const output=await api.request(nodeURL(run,'artifact','filtered_counts'));assert.equal(output.status,'EMPTY');assert.ok(output.diagnostics.some(d=>d.code==='PRODUCER_FAILED'));
  const process=await api.request(nodeURL(run,'process','filter'));assert.equal(process.status,'FAILED');assert.ok(process.diagnostics.some(d=>d.code==='EXECUTION_FAILED'));
  await api.request('/api/demo',{});state=await api.request('/api/state');run=state.runs.find(r=>r.workflow.id==='single_cell_qc');
  await api.request('/api/review',{run_id:run.id,...reviewer,outcome:'REJECTED'});await assert.rejects(api.request('/api/run',{run_id:run.id}),/审核已拒绝/);
});

test('Pages demo creates empty workflow inputs, calculates QC and reports storage corruption',async t=>{
  const{fixture}=await setup(t);let value;const storage={getItem:()=>value,setItem:(_,v)=>{value=v;}};
  const api=createDemoAPI(fixture,{storage});const state=await api.request('/api/state');
  const raw=state.artifacts.find(a=>a.semantic_type==='single_cell.raw_counts');
  let run=await api.request('/api/create',{template:'qc',params:{qc:{min_genes:2,max_genes:6000,min_counts:3,max_pct_mito:20}}});
  run=await api.request('/api/run',{run_id:run.id});assert.equal(run.status,'WAITING_FOR_INPUT');
  await api.request('/api/bind',{run_id:run.id,slot:'raw_counts',artifact_id:raw.id});run=await api.request('/api/run',{run_id:run.id});assert.equal(run.status,'WAITING_FOR_REVIEW');
  const metrics=await api.request(nodeURL(run,'artifact','qc_metrics'));assert.equal(metrics.preview.total_cells,8);assert.equal(metrics.preview.cells.filter(c=>c.proposed_keep).length,4);
  const record=JSON.parse(value);record.files[raw.id]['bundle.json']='tampered';value=JSON.stringify(record);
  const invalid=await createDemoAPI(fixture,{storage}).request(nodeURL(run,'artifact','raw_counts'));assert.equal(invalid.status,'INVALID');
  assert.ok(invalid.diagnostics.some(d=>d.code==='ARTIFACT_VALIDATION_FAILED'));
  const blocked=createDemoAPI(fixture,{storage:{getItem(){throw Error('blocked');},setItem(){throw Error('blocked');}}});assert.equal((await blocked.request('/api/state')).runs.length,2);
});
