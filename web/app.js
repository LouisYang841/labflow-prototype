import { createDemoAPI } from './demo-api.js';

const $ = selector => document.querySelector(selector);
const isDemo = $('meta[name="labflow-mode"]')?.content === 'demo';
let demoAPI;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const json = value => `<pre class="json">${esc(JSON.stringify(value, null, 2))}</pre>`;
const labels = { DRAFT:'待配置', WAITING_FOR_INPUT:'等待输入', WAITING_FOR_REVIEW:'等待审核', READY:'准备就绪', RUNNING:'运行中', COMPLETED:'已完成', FAILED:'执行失败', REJECTED:'已拒绝', EMPTY:'尚未绑定', INVALID:'校验未通过', PENDING:'尚未运行', APPROVED:'已批准', INTERRUPTED:'曾中断' };
const names = { raw_counts:'原始计数矩阵', qc_metrics:'细胞质控指标', qc_decision:'质控审核决定', filtered_counts:'过滤后计数矩阵', sample_summary:'样本质控汇总', qc:'计算质控指标', review_qc:'人工审核质控', filter:'按审核决定过滤', summarize:'生成样本汇总' };
const workflowNames = { single_cell_qc:'单细胞质控与审核', sample_qc_summary:'独立样本汇总' };
const pill = status => `<span class="pill ${['WAITING_FOR_INPUT','WAITING_FOR_REVIEW'].includes(status)?'wait':['COMPLETED','READY','APPROVED'].includes(status)?'good':['FAILED','REJECTED','INVALID'].includes(status)?'error':''}">${esc(labels[status] ?? status)}</span>`;
const time = date => new Date(date).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
let state = { runs:[], artifacts:[] }, currentId = null, selected = null, nodeDetail = null, tab = 'overview', busy = false, selectionToken = 0;
const current = () => state.runs.find(run => run.id === currentId);
const artifactFor = id => state.artifacts.find(artifact => artifact.id === id);

async function api(route, data) {
  if (isDemo) return demoAPI.request(route, data);
  const response = await fetch(route, data === undefined ? {} : { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'Request failed');
  return result;
}
function fileURL(artifactId, file) {
  return isDemo ? demoAPI.fileURL(artifactId, file) : `/api/file?artifact=${encodeURIComponent(artifactId)}&path=${encodeURIComponent(file)}`;
}
function notice(message, kind='success') {
  const box = $('#notice'); box.hidden = false; box.className = `notice-${kind}`; box.textContent = message;
}
async function act(action, success) {
  if (busy) return;
  busy = true; document.body.setAttribute('aria-busy','true');
  const disabledStates = new Map([...document.querySelectorAll('button')].map(button => [button, button.disabled]));
  disabledStates.forEach((_,button) => button.disabled = true);
  try { const result = await action(); if (success) notice(success); return result; }
  catch (error) { notice(error.message,'error'); throw error; }
  finally { busy = false; document.body.removeAttribute('aria-busy'); disabledStates.forEach((wasDisabled,button) => {if(button.isConnected)button.disabled=wasDisabled;}); }
}
async function refresh(preferred) {
  state = await api('/api/state');
  if (preferred) currentId = preferred;
  if (!current()) currentId = (state.runs.find(run => run.status === 'WAITING_FOR_REVIEW') ?? state.runs[0])?.id ?? null;
  $('#run-count').textContent = state.runs.length;
  $('#artifact-count').textContent = state.artifacts.length;
  $('#workspace-path').textContent = state.workspace;
  renderRuns(); await renderMain();
  if (selected && current()) await inspect(selected.kind, selected.id, false);
}
function renderRuns() {
  $('#run-list').innerHTML = state.runs.map(run => `<button class="run-item ${run.id === currentId?'selected':''}" data-run="${esc(run.id)}"><strong>${esc(workflowNames[run.workflow.id] ?? run.workflow.id)}</strong><small>${esc(run.id.slice(0,12))} · ${esc(labels[run.status] ?? run.status)}</small></button>`).join('') || '<p class="muted">还没有运行记录</p>';
  $('#run-list').querySelectorAll('[data-run]').forEach(button => button.addEventListener('click', () => selectRun(button.dataset.run)));
}
async function selectRun(runId) {
  currentId = runId; selected = null; nodeDetail = null; tab = 'overview'; selectionToken++;
  renderRuns(); await renderMain();
  const run = current();
  const human = run.workflow.steps.find(step => step.kind === 'human' && run.steps[step.id].status === 'WAITING_FOR_REVIEW');
  await inspect(human ? 'process':'artifact', human?.id ?? Object.keys(run.workflow.artifacts)[0]);
}
function drawGraph(run) {
  const positions = new Map(), edges = [], nodes = [];
  const addArtifact = (id, x, y) => {
    if (positions.has(`artifact:${id}`)) return;
    const artifactId = run.bindings[id], artifact = artifactFor(artifactId);
    const status = artifactId ? 'READY':'EMPTY';
    const item = { kind:'artifact', id, x, y, status, detail:artifact ? `${artifact.metadata.cell_count ?? artifact.metadata.sample_count ?? ''} ${artifact.metadata.cell_count!==undefined?'cells':artifact.metadata.sample_count!==undefined?'samples':'instance'}` : '声明已创建，等待数据' };
    positions.set(`artifact:${id}`, item); nodes.push(item);
  };
  Object.entries(run.workflow.artifacts).filter(([,definition]) => definition.role==='input').forEach(([id],i) => addArtifact(id,26,28+i*172));
  run.workflow.steps.forEach((step,i) => {
    const y = 28+i*172;
    const item = {kind:'process',id:step.id,x:270,y,status:run.steps[step.id].status,subkind:step.kind,detail:step.kind==='human'?'查看依据 · 保存人工决定':step.operation};
    positions.set(`process:${step.id}`,item); nodes.push(item);
    Object.values(step.outputs).forEach((id,j) => addArtifact(id,514,y+j*135));
    Object.values(step.inputs).forEach(id => edges.push([`artifact:${id}`,`process:${step.id}`]));
    Object.values(step.outputs).forEach(id => edges.push([`process:${step.id}`,`artifact:${id}`]));
  });
  const height = Math.max(260,28+run.workflow.steps.length*172);
  const paths = edges.map(([from,to]) => {
    const a=positions.get(from),b=positions.get(to); if (!a||!b) return '';
    let d;
    if (a.y===b.y) d=`M ${a.x+205} ${a.y+64} L ${b.x} ${b.y+64}`;
    else if (a.x===26) d=`M ${a.x+103} ${a.y+128} L ${a.x+103} ${b.y+64} L ${b.x} ${b.y+64}`;
    else d=`M ${a.x+103} ${a.y+128} C ${a.x+103} ${a.y+150}, ${b.x+103} ${a.y+150}, ${b.x+103} ${b.y}`;
    return `<path d="${d}" fill="none" stroke="#b8ccbf" stroke-width="1.6" marker-end="url(#arrow)"/>`;
  }).join('');
  return `<div class="canvas-wrap"><div class="canvas" style="height:${height}px"><svg width="758" height="${height}" aria-hidden="true"><defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#a7bfb0"/></marker></defs>${paths}</svg>${nodes.map(n=>`<button class="node ${n.kind==='process'?'process':''} ${n.subkind==='human'?'human':''} ${selected?.kind===n.kind&&selected.id===n.id?'selected':''}" style="left:${n.x}px;top:${n.y}px" data-node-kind="${n.kind}" data-node-id="${esc(n.id)}" aria-label="查看${esc(names[n.id]??n.id)}详情"><span class="node-type"><i>${n.kind==='artifact'?'▧':n.subkind==='human'?'◎':'◇'}</i>${n.kind==='artifact'?'ARTIFACT':n.subkind==='human'?'HUMAN REVIEW':'ANALYSIS'}</span><strong>${esc(names[n.id]??n.id)}</strong><div>${n.kind==='artifact'?pill(n.status==='READY'?'BOUND':n.status):pill(n.status)}</div><span class="node-detail">${esc(n.detail)}</span></button>`).join('')}</div></div>`;
}
labels.BOUND='已绑定 · 可检查';
async function renderMain() {
  const run = current();
  if (!run) {
    $('#main-content').innerHTML = `<div class="empty-main"><div class="empty-art"><span>▧</span><b>+</b><span>◇</span><b>+</b><span>◎</span></div><h2>从一次可复现的运行开始</h2><p>计算、产物与人工判断，在同一条流程中连接。<br>先用合成数据体验质控、审核与跨工作流复用。</p><div class="onboarding-buttons"><button class="button primary" id="seed-demo">创建可运行示例</button><button class="button secondary" id="empty-import">导入自己的10x数据</button></div><p class="scope-note">示例包含8个合成细胞，不代表真实生物学结果。<br>点击任意节点，可在右侧查看诊断、参数和执行记录。</p></div>`;
    $('#seed-demo').onclick = () => demo().catch(()=>{});
    $('#empty-import').onclick = () => $('#import-dialog').showModal();
    return;
  }
  const artifacts = Object.values(run.bindings).filter(Boolean).map(artifactFor).filter(Boolean);
  const input = artifacts.find(a => a.semantic_type.endsWith('raw_counts') || a.semantic_type.endsWith('filtered_counts'));
  const completed = Object.values(run.steps).filter(s => s.status==='COMPLETED').length;
  const waiting = run.status==='WAITING_FOR_REVIEW';
  const disabled = run.status==='REJECTED';
  $('#main-content').innerHTML = `<div class="stats"><div class="stat"><small>输入细胞</small><strong>${input?.metadata.cell_count?.toLocaleString()??'—'}</strong><span class="stat-unit">cells</span></div><div class="stat"><small>已绑定产物</small><strong>${artifacts.length}<span class="stat-unit">/ ${Object.keys(run.bindings).length}</span></strong></div><div class="stat"><small>完成步骤</small><strong>${completed}<span class="stat-unit">/ ${run.workflow.steps.length}</span></strong></div></div><section class="panel"><div class="panel-heading"><div><div class="panel-title"><h2>${esc(workflowNames[run.workflow.id]??run.workflow.id)}</h2>${pill(run.status)}</div><p>${esc(run.id)} · ${esc(run.workflow.version)}</p></div><button class="button secondary small" id="main-refresh">刷新</button></div>${drawGraph(run)}<div class="canvas-caption"><span><i class="legend-dot"></i>产物</span><span><i class="legend-dot purple"></i>计算</span><span><i class="legend-dot amber"></i>人工审核</span><span>选择任意节点查看详情</span></div><div class="run-actions"><span>${waiting?'质控已完成。请选择人工审核节点检查结果。':run.status==='COMPLETED'?'结果已登记，可绑定到另一个工作流。':run.status==='REJECTED'?'本次运行已拒绝，请新建运行调整方案。':'输入与参数就绪后，可执行或恢复本次运行。'}</span><button class="button primary small" id="execute-run" ${disabled?'disabled':''}>${waiting?'查看审核':run.status==='COMPLETED'?'校验结果':'执行 / 继续'}</button></div></section><div id="qc-summary"></div><section class="panel"><div class="panel-heading"><h2>运行记录</h2><span class="muted">最近6条</span></div>${run.events.slice(-6).reverse().map(e=>`<div class="event"><time>${esc(time(e.at))}</time><span>${esc(e.event)} ${e.step_id?`· ${esc(names[e.step_id]??e.step_id)}`:''}</span></div>`).join('')}</section><p class="scope-note">本版本执行真实的矩阵质控与过滤；尚未接入聚类、注释、通讯分析和AI建议。参考基因组标签由导入者声明。</p>`;
  document.querySelectorAll('[data-node-id]').forEach(button => button.onclick = () => inspect(button.dataset.nodeKind,button.dataset.nodeId).catch(error=>notice(error.message,'error')));
  $('#main-refresh').onclick=()=>refresh().catch(error=>notice(error.message,'error'));
  $('#execute-run').onclick=()=> {
    if(waiting) return inspect('process',run.workflow.steps.find(s=>s.kind==='human').id).catch(error=>notice(error.message,'error'));
    act(async()=>{try{await api('/api/run',{run_id:run.id});}finally{await refresh();}},'运行状态已更新。').catch(()=>{});
  };
  const metricsSlot = Object.entries(run.workflow.artifacts).find(([,d])=>d.semantic_type==='single_cell.qc_metrics')?.[0];
  if(metricsSlot&&run.bindings[metricsSlot]) {
    try {
      const detail=await api(`/api/node?run=${run.id}&kind=artifact&id=${metricsSlot}`);
      if (currentId!==run.id) return;
      if(detail.status==='INVALID') { $('#qc-summary').innerHTML=`<div class="notice-error">质控产物校验失败。请选择该节点查看诊断。</div>`;return; }
      const cells=detail.preview?.cells??[], groups=new Map();
      for(const cell of cells) { if(!groups.has(cell.sample_id))groups.set(cell.sample_id,{donor:cell.donor_id,condition:cell.condition,n:0,keep:0});const s=groups.get(cell.sample_id);s.n++;s.keep+=Number(cell.proposed_keep); }
      $('#qc-summary').innerHTML=`<section class="panel"><div class="panel-heading"><h2>质控预览</h2><span class="pill">${detail.preview?.total_cells>100?'前100个细胞':'全部细胞'}</span></div><div class="table-scroll"><table><thead><tr><th>样本</th><th>患者</th><th>分组</th><th>细胞数</th><th>建议保留</th></tr></thead><tbody>${[...groups].map(([id,s])=>`<tr><td>${esc(id)}</td><td>${esc(s.donor)}</td><td>${esc(s.condition)}</td><td>${s.n}</td><td>${s.keep}</td></tr>`).join('')}</tbody></table></div></section>`;
    } catch(error) { if(currentId===run.id)$('#qc-summary').innerHTML=`<p class="scope-note">无法加载质控预览：${esc(error.message)}</p>`; }
  }
}
async function inspect(kind,id,reset=true) {
  const run=current(); if(!run)return;
  const token=++selectionToken; selected={kind,id};if(reset)tab='overview';
  document.querySelectorAll('[data-node-id]').forEach(button=>button.classList.toggle('selected',button.dataset.nodeKind===kind&&button.dataset.nodeId===id));
  $('#inspector').innerHTML='<div class="loading">正在检查节点及产物内容…</div>';
  const detail=await api(`/api/node?run=${encodeURIComponent(run.id)}&kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`);
  if(token!==selectionToken||currentId!==run.id)return;
  nodeDetail=detail; renderInspector();
}
function diagnosticHTML(diagnostics) {
  return diagnostics.length?diagnostics.map(d=>`<div class="diag ${esc(d.level)}"><strong>${esc(d.code)}</strong>${esc(d.message)}${d.attempt_id?`<small><br>${esc(d.attempt_id)}</small>`:''}${d.details?json(d.details):''}</div>`).join(''):'<p class="muted">暂无诊断消息。此状态不代表节点已经执行。</p>';
}
function portsHTML(ports) {
  return Object.entries(ports??{}).map(([port,ref])=>`<button class="port" data-inspect-artifact="${esc(ref.slot)}">${esc(port)} · ${esc(names[ref.slot]??ref.slot)}<small>${esc(ref.artifact_id??'EMPTY')}</small></button>`).join('');
}
function reviewForm(detail,run) {
  const t=run.params.qc;
  return `<form id="review-form" class="review-form"><h3>提交审核决定</h3><p class="muted">请先选择“细胞质控指标”节点阅读诊断与报告。阈值调整、身份和理由会保存为独立产物。</p><div class="field-grid"><label>最少基因<input name="min_genes" type="number" min="0" value="${esc(t.min_genes)}" required></label><label>最多基因<input name="max_genes" type="number" min="0" value="${esc(t.max_genes)}" required></label><label>最少UMI<input name="min_counts" type="number" min="1" value="${esc(t.min_counts)}" required></label><label>线粒体上限 %<input name="max_pct_mito" type="number" min="0" max="100" step="0.1" value="${esc(t.max_pct_mito)}" required></label></div><label>审核人<input name="author" placeholder="填写实际姓名" required></label><label>审核理由<textarea name="reason" placeholder="说明保留/调整这些阈值的依据" required></textarea></label><p class="muted">批准只保存决定；随后点击“执行 / 继续”运行过滤。</p><div class="form-error" role="alert"></div><div class="review-actions"><button type="submit" name="outcome" value="REJECTED" class="button danger">拒绝</button><button type="submit" name="outcome" value="APPROVED" class="button primary">批准阈值</button></div></form>`;
}
function renderInspector() {
  const d=nodeDetail,run=current();if(!d||!run)return;
  const title=names[d.id]??d.id,errors=d.diagnostics.filter(x=>x.level==='error').length;
  let content='';
  if(tab==='overview') {
    content=`<div class="section"><h3>节点信息</h3><dl class="kv"><dt>节点角色</dt><dd>${esc(d.kind==='artifact'?'产物':d.node_kind==='human'?'人工审核':'计算')}</dd><dt>当前状态</dt><dd>${esc(labels[d.status]??d.status)}</dd><dt>节点标识</dt><dd><code>${esc(d.id)}</code></dd></dl></div><div class="section"><h3>诊断摘要</h3>${diagnosticHTML(d.diagnostics.slice(0,2))}${d.diagnostics.length>2?'<button class="details-toggle" id="all-diagnostics">查看全部诊断</button>':''}</div>`;
    if(d.kind==='artifact') {
      content+=`<div class="section"><h3>产物契约</h3><dl class="kv"><dt>语义类型</dt><dd>${esc(d.definition.semantic_type)}</dd><dt>实例ID</dt><dd><code>${esc(d.artifact?.id??'尚未绑定')}</code></dd><dt>生成节点</dt><dd>${esc(names[d.producer]??d.producer??'手动导入 / 其他流程')}</dd></dl></div>`;
      if(!d.artifact&&d.definition.role==='input'&&['DRAFT','WAITING_FOR_INPUT'].includes(run.status)) {
        const matches=state.artifacts.filter(a=>a.semantic_type===d.definition.semantic_type);
        content+=`<form id="bind-form" class="binding-form"><h3>绑定已有产物</h3><select name="artifact_id" required><option value="">选择兼容类型的实例</option>${matches.map(a=>`<option value="${esc(a.id)}">${esc(a.id.slice(0,13))} · ${a.metadata.cell_count??'—'} cells · ${esc(a.provenance.workflow_id??a.provenance.source??'import')}</option>`).join('')}</select><button class="button primary" type="submit">校验并绑定</button><div class="form-error" role="alert"></div></form>`;
      }
      if(d.preview)content+=`<div class="section"><h3>数据预览</h3><details><summary class="muted">展开结构化内容${d.preview.total_cells>100?'（前100细胞）':''}</summary>${json(d.preview)}</details></div>`;
      if(d.artifact?.semantic_type==='single_cell.filtered_counts')content+='<button class="button secondary full" id="reuse-artifact">用此产物新建下游汇总</button>';
    } else {
      content+=`<div class="section"><h3>输入</h3>${portsHTML(d.inputs)}<h3>输出</h3>${portsHTML(d.outputs)}</div>`;
      if(d.node_kind==='human'&&d.status==='WAITING_FOR_REVIEW')content+=reviewForm(d,run);
      if(d.decision)content+=`<h3>已保存的决定</h3>${json(d.decision)}`;
    }
  } else if(tab==='diagnostics') {
    content=`<h3>诊断与校验</h3><p class="muted">校验在选择节点时执行。历史失败保留在记录中，可能早于当前成功的执行。</p>${diagnosticHTML(d.diagnostics)}${d.execution?`<h3>执行尝试</h3>${json(d.execution)}`:''}`;
  } else if(tab==='params') {
    content=d.kind==='artifact'?`<h3>类型约束</h3>${json(d.definition)}<h3>生成参数</h3>${json(d.artifact?.provenance.params??d.preview?.thresholds??{})}`:`<h3>运行参数快照</h3>${json(d.params)}<h3>模块定义</h3>${json(d.definition)}`;
  } else if(tab==='files') {
    const artifacts=d.kind==='artifact'?(d.artifact?[d.artifact]:[]):Object.values(d.outputs??{}).map(ref=>artifactFor(ref.artifact_id)).filter(Boolean);
    content=artifacts.length?artifacts.map(a=>`<h3>${esc(a.semantic_type)}</h3>${Object.entries(a.files).map(([file,hash])=>`<div class="file"><a href="${esc(fileURL(a.id,file))}" target="_blank" rel="noopener">${esc(file)}</a><small>SHA-256 ${esc(hash)}</small></div>`).join('')}`).join(''):'<p class="muted">此节点尚未产生可查看的文件。</p>';
    const report=artifacts.find(a=>Object.hasOwn(a.files,'report.html'));
    if(report)content+=`<h3>报告预览</h3><iframe class="detail-preview" title="产物报告预览" sandbox src="${esc(fileURL(report.id,'report.html'))}"></iframe>`;
    content+='<p class="muted">文件预览上限2 MiB；较大文件在后端机器检查。</p>';
  } else {
    content=`<h3>来源与依赖</h3>${json(d.kind==='artifact'?{instance_id:d.artifact?.id,content_hash:d.artifact?.content_hash,producer:d.producer,consumers:d.consumers,provenance:d.artifact?.provenance}:{inputs:d.inputs,outputs:d.outputs,attempts:d.execution.attempts})}<h3>运行版本</h3>${json({run_id:run.id,workflow_hash:run.workflow_hash,implementation_hash:run.implementation_hash,params_hash:run.params_hash,created_at:run.created_at})}`;
  }
  $('#inspector').innerHTML=`<div class="inspector-title"><p class="eyebrow">${d.kind==='artifact'?'ARTIFACT':d.node_kind==='human'?'HUMAN REVIEW':'ANALYSIS'} / NODE INSPECTOR</p><h2>${esc(title)}</h2>${pill(d.status)}<p class="muted">${esc(d.kind==='artifact'?d.definition.semantic_type:d.definition.operation??'structured human decision')}</p></div><div class="inspector-tabs" role="tablist" aria-label="节点详情">${[['overview','概览'],['diagnostics',`诊断${errors?` (${errors})`:''}`],['params','参数'],['files','文件'],['provenance','溯源']].map(([id,label])=>`<button role="tab" aria-selected="${tab===id}" class="${tab===id?'active':''}" data-tab="${id}">${esc(label)}</button>`).join('')}</div><div class="inspector-body" role="tabpanel">${content}</div>`;
  document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{tab=b.dataset.tab;renderInspector();});
  document.querySelectorAll('[data-inspect-artifact]').forEach(b=>b.onclick=()=>inspect('artifact',b.dataset.inspectArtifact).catch(e=>notice(e.message,'error')));
  if($('#all-diagnostics'))$('#all-diagnostics').onclick=()=>{tab='diagnostics';renderInspector();};
  if($('#bind-form'))$('#bind-form').onsubmit=event=>{
    event.preventDefault();const form=event.currentTarget,data=Object.fromEntries(new FormData(form));
    act(async()=>{await api('/api/bind',{run_id:run.id,slot:d.id,artifact_id:data.artifact_id});await refresh();},'产物已通过校验并绑定。').catch(e=>{form.querySelector('.form-error').textContent=e.message;});
  };
  if($('#review-form'))$('#review-form').onsubmit=event=>{
    event.preventDefault();const form=event.currentTarget,data=Object.fromEntries(new FormData(form)),outcome=event.submitter.value;
    act(async()=>{await api('/api/review',{run_id:run.id,step_id:d.id,author:data.author,reason:data.reason,outcome,thresholds:thresholdsOf(data)});await refresh();},outcome==='APPROVED'?'审核决定已保存。点击“执行 / 继续”进行过滤。':'拒绝决定已保存，本次运行已停止。').catch(e=>{form.querySelector('.form-error').textContent=e.message;});
  };
  if($('#reuse-artifact'))$('#reuse-artifact').onclick=()=>openCreate('summary',d.artifact.id);
}
function thresholdsOf(data){return Object.fromEntries(['min_genes','max_genes','min_counts','max_pct_mito'].map(k=>[k,Number(data[k])]));}
function updateArtifactChoices(preselected) {
  const template=$('#template-select').value,type=template==='qc'?'single_cell.raw_counts':'single_cell.filtered_counts';
  $('#create-thresholds').hidden=template!=='qc';
  $('#create-thresholds').disabled=template!=='qc';
  $('#input-artifact-select').innerHTML='<option value="">暂不绑定 · 稍后提供输入</option>'+state.artifacts.filter(a=>a.semantic_type===type).map(a=>`<option value="${esc(a.id)}">${esc(a.id.slice(0,15))} · ${a.metadata.cell_count} cells · ${esc(a.metadata.reference)}</option>`).join('');
  if(preselected)$('#input-artifact-select').value=preselected;
}
function openCreate(template='qc',artifactId){$('#create-form').reset();if(isDemo){$('#create-form [name="min_genes"]').value=2;$('#create-form [name="min_counts"]').value=3;}$('#template-select').value=template;updateArtifactChoices(artifactId);$('#create-form .form-error').textContent='';$('#create-dialog').showModal();}
async function demo(){
  await act(async()=>{const result=await api('/api/demo',{});selected=null;await refresh(result.qc_run);await selectRun(result.qc_run);},'合成示例已创建，当前停在人工审核。请选择质控指标查看证据，再填写审核决定。');
}
$('#open-create').onclick=()=>openCreate();
$('#open-import').onclick=()=>$('#import-dialog').showModal();
$('#template-select').onchange=()=>updateArtifactChoices();
$('#refresh').onclick=()=>refresh().catch(e=>notice(e.message,'error'));
$('#nav-runs').onclick=()=>refresh().catch(e=>notice(e.message,'error'));
$('#nav-library').onclick=()=>{
  $('#library-content').innerHTML=state.artifacts.length?state.artifacts.map(a=>`<article class="library-entry"><strong>${esc(a.semantic_type)}</strong><code>${esc(a.id)}</code><p>${esc(a.metadata.reference??'')} ${a.metadata.cell_count!==undefined?`· ${a.metadata.cell_count} cells`:''}</p><p class="muted">来源：${esc(a.provenance.workflow_id??a.provenance.source??'manual')} · ${esc(time(a.created_at))}</p>${a.semantic_type==='single_cell.filtered_counts'?`<button class="button secondary small" data-reuse="${esc(a.id)}">创建下游汇总</button>`:''}</article>`).join(''):'<p class="muted">尚无产物。导入数据或创建合成示例。</p>';
  $('#library-dialog').showModal();
  document.querySelectorAll('[data-reuse]').forEach(b=>b.onclick=()=>{$('#library-dialog').close();openCreate('summary',b.dataset.reuse);});
};
document.querySelectorAll('.close-dialog').forEach(button=>button.onclick=()=>button.closest('dialog').close());
$('#create-form').onsubmit=event=>{
  event.preventDefault();const form=event.currentTarget,data=Object.fromEntries(new FormData(form));
  act(async()=>{const run=await api('/api/create',{template:data.template,artifact_id:data.artifact_id||null,params:data.template==='qc'?{qc:thresholdsOf(data)}:{}});$('#create-dialog').close();selected=null;await refresh(run.id);await selectRun(run.id);},'运行已创建。确认输入和参数后点击“执行 / 继续”。').catch(e=>{form.querySelector('.form-error').textContent=e.message;});
};
$('#import-form').onsubmit=event=>{
  event.preventDefault();const form=event.currentTarget,data=Object.fromEntries(new FormData(form));
  act(async()=>{await api('/api/import',data);$('#import-dialog').close();await refresh();},'数据已校验并导入产物库。现在可以新建质控运行。').catch(e=>{form.querySelector('.form-error').textContent=e.message;});
};
async function bootstrap() {
  if(isDemo) {
    const response=await fetch(new URL('./demo-fixture.json',import.meta.url));
    if(!response.ok)throw new Error('无法载入演示数据');
    let storage=null;try{storage=globalThis.localStorage;}catch{/* Preview can run without browser storage. */}
    demoAPI=createDemoAPI(await response.json(),{storage});
    $('#demo-banner').hidden=false;
    $('.version').textContent='前端演示';
    $('#runtime-label').textContent='浏览器演示 · 合成数据';
    $('.workspace-label small').textContent='BROWSER DEMO / v0.1';
    $('#open-import').textContent='查看数据说明';
    $('#open-import').onclick=()=>notice('GitHub Pages仅演示前端，不能读取服务器路径。请通过本地Node后端导入真实10x数据；本页面不会上传你的数据。','info');
    $('#reset-demo').onclick=()=>demo().catch(()=>{});
  }
  await refresh();if(currentId)await selectRun(currentId);
}
bootstrap().catch(e=>notice(`${isDemo?'演示载入失败':'无法连接本地后端'}：${e.message}`,'error'));
