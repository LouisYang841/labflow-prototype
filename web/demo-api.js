// Static Pages transport. Only the generated synthetic fixture is accepted.
// This adapter is an interaction demo, not a remote analysis backend.
const copy=value=>structuredClone(value);
const check=(condition,message)=>{if(!condition)throw new Error(message);};
const timestamp=()=>new Date().toISOString();
const identifier=prefix=>`${prefix}_${crypto.randomUUID().replaceAll('-','')}`;
const escaped=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const encode=value=>JSON.stringify(value,null,2)+'\n';
async function hash(text){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))].map(byte=>byte.toString(16).padStart(2,'0')).join('');}
function thresholdsValid(t){check(t&&Number.isSafeInteger(t.min_genes)&&t.min_genes>=0&&Number.isSafeInteger(t.max_genes)&&t.max_genes>=t.min_genes&&Number.isSafeInteger(t.min_counts)&&t.min_counts>=1&&Number.isFinite(t.max_pct_mito)&&t.max_pct_mito>=0&&t.max_pct_mito<=100,'质控阈值不合法：min_counts≥1，min_genes≤max_genes，线粒体比例在0–100之间。');}
const passes=(c,t)=>c.n_genes>=t.min_genes&&c.n_genes<=t.max_genes&&c.n_counts>=t.min_counts&&c.pct_mito<=t.max_pct_mito;
function report(title,data){return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escaped(title)}</title><style>body{font:16px/1.7 system-ui;padding:20px;color:#234737}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f0f6f2;padding:16px;border-radius:8px}p{color:#597765}</style><h1>${escaped(title)}</h1><p>浏览器演示 · 仅使用合成数据 · 没有运行远程分析后端</p><pre>${escaped(encode(data))}</pre></html>`;}

export function createDemoAPI(fixture,{storage=null}={}) {
  check(fixture.synthetic===true&&fixture.schema_version===1,'Only a synthetic Pages fixture is allowed');
  const key='labflow-pages-demo-v1',fixtureKey=fixture.snapshot.runs[0]?.implementation_hash;
  let state=copy(fixture.snapshot),files=copy(fixture.files);
  const urls=new Map();
  try{
    const saved=JSON.parse(storage?.getItem(key)??'null');
    if(saved?.fixture_key===fixtureKey&&Array.isArray(saved.state?.runs)&&Array.isArray(saved.state?.artifacts)&&saved.files){state=saved.state;files=saved.files;}
  }catch{/* Blocked storage or old data must not prevent the preview from opening. */}
  function persist(){try{storage?.setItem(key,JSON.stringify({fixture_key:fixtureKey,state,files}));}catch{state.workspace='浏览器演示 · 当前页面内存（存储不可用）';}}
  const findRun=runId=>{const run=state.runs.find(r=>r.id===runId);check(run,'找不到演示运行');return run;};
  const findArtifact=artifactId=>{const artifact=state.artifacts.find(a=>a.id===artifactId);check(artifact,'找不到演示产物');return artifact;};
  const event=(run,event,detail={})=>run.events.push({at:timestamp(),event,...detail});
  function matrixData(artifactId){
    const data=files[artifactId],bundle=JSON.parse(data['bundle.json']);
    return {bundle,samples:bundle.samples.map(sample=>{
      const base=sample.matrix_dir+'/',features=data[base+'features.tsv'].trim().split('\n').map(l=>l.split('\t'));
      const barcodes=data[base+'barcodes.tsv'].trim().split('\n');
      const records=data[base+'matrix.mtx'].split('\n').filter(l=>l.trim()&&!l.startsWith('%')).map(l=>l.trim().split(/\s+/).map(Number));
      const [dimensions,...entries]=records;
      check(dimensions[0]===features.length&&dimensions[1]===barcodes.length&&dimensions[2]===entries.length,'演示矩阵维度不匹配');
      const counts=barcodes.map(()=>0),mito=barcodes.map(()=>0),genes=barcodes.map(()=>new Set());
      for(const [row,col,value]of entries){counts[col-1]+=value;if(value>0)genes[col-1].add(row);if(/^MT-/i.test(features[row-1][1]))mito[col-1]+=value;}
      const metrics=barcodes.map((barcode,i)=>({barcode,cell_id:`${sample.sample_id}:${barcode}`,sample_id:sample.sample_id,donor_id:sample.donor_id,condition:sample.condition,batch:sample.batch,n_counts:counts[i],n_genes:genes[i].size,pct_mito:counts[i]?100*mito[i]/counts[i]:0}));
      return {sample,features,barcodes,entries,metrics};
    })};
  }
  async function verify(artifactId,type){
    const a=findArtifact(artifactId);check(!type||a.semantic_type===type,`类型不兼容：需要 ${type}`);
    check(files[a.id]&&Object.keys(files[a.id]).length===Object.keys(a.files).length,'产物文件清单不一致');
    for(const [file,expected]of Object.entries(a.files))check(typeof files[a.id][file]==='string'&&await hash(files[a.id][file])===expected,`演示文件内容校验失败：${file}`);
    return a;
  }
  async function publish(type,data,metadata,provenance){
    const artifactId=identifier('art'),inventory={};
    for(const file of Object.keys(data).sort())inventory[file]=await hash(data[file]);
    const artifact={schema_version:1,id:artifactId,semantic_type:type,representation:'directory',created_at:timestamp(),files:inventory,content_hash:await hash(JSON.stringify(inventory)),metadata,provenance:{...provenance,executor:'browser-demo',synthetic:true}};
    files[artifactId]=data;state.artifacts.push(artifact);return artifact;
  }
  async function bind(run,slot,artifactId){
    check(['DRAFT','WAITING_FOR_INPUT'].includes(run.status)&&Object.values(run.steps).every(s=>!s.attempts.length),'执行开始后不可更换输入，请新建运行');
    const contract=run.workflow.artifacts[slot];check(contract?.role==='input','只能绑定声明的输入产物');
    check(!run.bindings[slot]||run.bindings[slot]===artifactId,'此输入已有绑定，请新建运行');
    const a=await verify(artifactId,contract.semantic_type);
    for(const[k,v]of Object.entries(contract.constraints??{}))check(a.metadata[k]===v,`产物约束不匹配：${k}`);
    run.bindings[slot]=artifactId;event(run,'ARTIFACT_BOUND',{slot,artifact_id:artifactId});
  }
  async function create(data){
    const workflow=copy(fixture.templates[data.template]);check(workflow,'未知演示模板');
    if(data.template==='qc')thresholdsValid(data.params?.qc);
    const run={schema_version:1,id:identifier('run'),workflow,workflow_hash:await hash(JSON.stringify(workflow)),params:copy(data.params??{}),params_hash:await hash(JSON.stringify(data.params??{})),implementation_hash:'browser-demo-v1',engine_version:'0.1.0',demo:true,created_at:timestamp(),status:'DRAFT',bindings:Object.fromEntries(Object.keys(workflow.artifacts).map(id=>[id,null])),steps:Object.fromEntries(workflow.steps.map(s=>[s.id,{status:'PENDING',attempts:[]}])),events:[]};
    if(data.artifact_id)await bind(run,data.template==='qc'?'raw_counts':'filtered_counts',data.artifact_id);
    event(run,'RUN_CREATED');state.runs.unshift(run);return run;
  }
  async function execute(run){
    check(run.status!=='REJECTED','审核已拒绝，请新建运行');
    for(const[slot,id]of Object.entries(run.bindings))if(id)await verify(id,run.workflow.artifacts[slot].semantic_type);
    if(run.status==='COMPLETED')return run;
    if(Object.entries(run.workflow.artifacts).some(([slot,d])=>d.role==='input'&&!run.bindings[slot])){run.status='WAITING_FOR_INPUT';event(run,'INPUT_REQUIRED');return run;}
    for(const step of run.workflow.steps){
      const s=run.steps[step.id];if(s.status==='COMPLETED')continue;
      if(!Object.values(step.inputs).every(slot=>run.bindings[slot]))continue;
      if(step.kind==='human'){s.status='WAITING_FOR_REVIEW';run.status='WAITING_FOR_REVIEW';event(run,'WAITING_FOR_REVIEW');return run;}
      const attempt={id:identifier('attempt'),started_at:timestamp(),status:'RUNNING',input_ids:Object.fromEntries(Object.entries(step.inputs).map(([port,slot])=>[port,run.bindings[slot]]))};
      s.attempts.push(attempt);s.status='RUNNING';event(run,'STEP_STARTED',{step_id:step.id,attempt_id:attempt.id});
      try{
        const countsId=attempt.input_ids.counts,{bundle,samples}=matrixData(countsId);
        let output;
        const provenance={run_id:run.id,workflow_id:run.workflow.id,step_id:step.id,attempt_id:attempt.id,input_ids:attempt.input_ids,params:run.params};
        if(step.operation==='counts.qc'){
          thresholdsValid(run.params.qc);
          const metrics={schema_version:1,input_id:countsId,species:bundle.species,reference:bundle.reference,proposed_thresholds:run.params.qc,cells:samples.flatMap(x=>x.metrics.map(c=>({...c,proposed_keep:passes(c,run.params.qc)})))};
          output=await publish('single_cell.qc_metrics',{'metrics.json':encode(metrics),'report.html':report('合成细胞质控',metrics)},{input_id:countsId,cell_count:metrics.cells.length},provenance);
        }else if(step.operation==='counts.filter'){
          const d=JSON.parse(files[attempt.input_ids.decision]['decision.json']);check(d.outcome==='APPROVED'&&d.counts_id===countsId,'审核决定未批准或对应其他输入');thresholdsValid(d.thresholds);
          const data={},kept=[],excluded=[];
          for(const item of samples){
            const remap=new Map();item.metrics.forEach((c,i)=>{if(passes(c,d.thresholds))remap.set(i+1,remap.size+1);});
            if(!remap.size){excluded.push({sample_id:item.sample.sample_id,reason:'No cells pass approved thresholds'});continue;}
            const base=item.sample.matrix_dir+'/',entries=item.entries.filter(([,col])=>remap.has(col));
            data[base+'features.tsv']=item.features.map(f=>f.join('\t')).join('\n')+'\n';
            data[base+'barcodes.tsv']=item.barcodes.filter((_,i)=>remap.has(i+1)).join('\n')+'\n';
            data[base+'matrix.mtx']=`%%MatrixMarket matrix coordinate integer general\n${item.features.length} ${remap.size} ${entries.length}\n`+entries.map(([row,col,value])=>`${row} ${remap.get(col)} ${value}\n`).join('');kept.push(item.sample);
          }
          check(kept.length,'没有细胞通过这些阈值；请新建运行调整配置。');
          data['bundle.json']=encode({...bundle,samples:kept,filtering:{decision_id:attempt.input_ids.decision,input_id:countsId,thresholds:d.thresholds,excluded_samples:excluded}});
          const cellCount=kept.reduce((n,s)=>n+data[s.matrix_dir+'/barcodes.tsv'].trim().split('\n').length,0);
          output=await publish('single_cell.filtered_counts',data,{species:bundle.species,reference:bundle.reference,value_type:'raw_counts',sample_count:kept.length,cell_count:cellCount},provenance);
        }else{
          check(step.operation==='counts.summary','未知演示模块');
          const summary={input_id:countsId,samples:samples.map(x=>({...x.sample,cells:x.metrics.length,total_umis:x.metrics.reduce((n,c)=>n+c.n_counts,0),mean_detected_genes:x.metrics.reduce((n,c)=>n+c.n_genes,0)/x.metrics.length})),excluded_samples:bundle.filtering?.excluded_samples??[]};
          output=await publish('summary.sample_qc',{'summary.json':encode(summary),'report.html':report('合成样本汇总',summary)},{sample_count:summary.samples.length},provenance);
        }
        const[port,slot]=Object.entries(step.outputs)[0];run.bindings[slot]=output.id;s.status='COMPLETED';attempt.status='COMPLETED';attempt.finished_at=timestamp();attempt.output_ids={[port]:output.id};event(run,'STEP_COMPLETED',{step_id:step.id,artifact_id:output.id});
      }catch(error){s.status='FAILED';run.status='FAILED';attempt.status='FAILED';attempt.error=error.message;attempt.finished_at=timestamp();event(run,'STEP_FAILED',{step_id:step.id,error:error.message});throw error;}
    }
    run.status=Object.values(run.steps).every(s=>s.status==='COMPLETED')?'COMPLETED':'WAITING_FOR_INPUT';event(run,run.status);return run;
  }
  async function review(data){
    const run=findRun(data.run_id),step=run.workflow.steps.find(s=>s.id===(data.step_id??'review_qc'));
    check(step?.kind==='human'&&run.status==='WAITING_FOR_REVIEW'&&run.steps[step.id].status==='WAITING_FOR_REVIEW','此节点未在等待审核');
    check(['APPROVED','REJECTED'].includes(data.outcome)&&data.author?.trim()&&data.reason?.trim(),'请填写审核人、理由和决定');
    const thresholds=data.thresholds??run.params.qc;thresholdsValid(thresholds);
    const evidenceId=run.bindings[step.inputs.metrics],evidence=await verify(evidenceId,'single_cell.qc_metrics'),metrics=JSON.parse(files[evidenceId]['metrics.json']);
    await verify(metrics.input_id,'single_cell.raw_counts');check(Object.values(run.bindings).includes(metrics.input_id),'质控依据不属于本次输入');
    const decision={schema_version:1,outcome:data.outcome,author:data.author,reason:data.reason,thresholds,reviewed_at:timestamp(),evidence_id:evidence.id,evidence_hash:evidence.content_hash,counts_id:metrics.input_id,demo:true};
    const output=await publish('decision.qc',{'decision.json':encode(decision)},{outcome:data.outcome,evidence_id:evidenceId},{run_id:run.id,step_id:step.id,input_ids:{evidence:evidenceId},actor:data.author});
    run.bindings[step.outputs.decision]=output.id;run.steps[step.id].status='COMPLETED';run.status=data.outcome==='APPROVED'?'READY':'REJECTED';event(run,'HUMAN_DECISION',{step_id:step.id,outcome:data.outcome,artifact_id:output.id});return run;
  }
  async function inspect(run,kind,nodeId){
    const diagnostics=[{level:'info',code:'BROWSER_DEMO',message:'仅为浏览器前端演示；使用合成数据，没有执行远程后端任务。'}];
    if(kind==='artifact'){
      const definition=run.workflow.artifacts[nodeId];check(definition,'未知产物节点');
      const artifactId=run.bindings[nodeId],producer=run.workflow.steps.find(s=>Object.values(s.outputs).includes(nodeId));
      let artifact=null,preview=null,status='EMPTY';
      if(artifactId){
        artifact=findArtifact(artifactId);
        try{await verify(artifactId,definition.semantic_type);status='READY';diagnostics.push({level:'pass',code:'DEMO_CONTENT_INTEGRITY',message:'浏览器内文件内容与SHA-256清单一致。'});
          const name=artifact.semantic_type==='single_cell.qc_metrics'?'metrics.json':artifact.semantic_type==='decision.qc'?'decision.json':artifact.semantic_type==='summary.sample_qc'?'summary.json':'bundle.json';
          preview=JSON.parse(files[artifactId][name]);if(name==='metrics.json')preview.total_cells=preview.cells.length;
        }catch(error){status='INVALID';diagnostics.push({level:'error',code:'ARTIFACT_VALIDATION_FAILED',message:error.message});}
      }else diagnostics.push({level:'info',code:definition.role==='input'?'UNBOUND_INPUT':'OUTPUT_NOT_PRODUCED',message:definition.role==='input'?'需要绑定一个兼容类型的演示产物。':'产物已声明，等待上游步骤生成实例。'});
      if(producer){for(const attempt of run.steps[producer.id].attempts)if(attempt.error)diagnostics.push({level:'error',code:'PRODUCER_FAILED',message:attempt.error,attempt_id:attempt.id});if(run.steps[producer.id].status==='WAITING_FOR_REVIEW')diagnostics.push({level:'info',code:'WAITING_FOR_REVIEW',message:'需要先提交人工审核决定。'});}
      return{kind,id:nodeId,status,definition,artifact,preview,producer:producer?.id,consumers:run.workflow.steps.filter(s=>Object.values(s.inputs).includes(nodeId)).map(s=>s.id),execution:producer?run.steps[producer.id]:null,diagnostics};
    }
    check(kind==='process','未知节点类型');const step=run.workflow.steps.find(s=>s.id===nodeId);check(step,'未知计算节点');const execution=run.steps[nodeId];
    for(const attempt of execution.attempts)diagnostics.push({level:attempt.error?'error':'pass',code:attempt.error?'EXECUTION_FAILED':'DEMO_EXECUTION_COMPLETED',message:attempt.error??'此步骤已在合成数据演示中完成。',attempt_id:attempt.id});
    for(const[port,slot]of Object.entries(step.inputs)){
      if(!run.bindings[slot])diagnostics.push({level:'info',code:'MISSING_INPUT',message:`${port} 正在等待 ${slot}。`});
      else try{await verify(run.bindings[slot],run.workflow.artifacts[slot].semantic_type);}catch(error){diagnostics.push({level:'error',code:'INVALID_INPUT',message:error.message});}
    }
    if(execution.status==='WAITING_FOR_REVIEW')diagnostics.push({level:'info',code:'HUMAN_ACTION_REQUIRED',message:'请检查质控指标，再填写演示审核决定。'});
    const ports=map=>Object.fromEntries(Object.entries(map).map(([p,s])=>[p,{slot:s,artifact_id:run.bindings[s]}]));
    return{kind,id:nodeId,node_kind:step.kind,status:execution.status,definition:step,params:run.params,execution,decision:step.kind==='human'&&run.bindings[step.outputs.decision]?JSON.parse(files[run.bindings[step.outputs.decision]]['decision.json']):null,inputs:ports(step.inputs),outputs:ports(step.outputs),diagnostics};
  }
  return{
    async request(route,data){
      const url=new URL(route,'https://demo.invalid');let result;
      try{
        if(data===undefined){
          if(url.pathname==='/api/state')result=state;
          else if(url.pathname==='/api/node')result=await inspect(findRun(url.searchParams.get('run')),url.searchParams.get('kind'),url.searchParams.get('id'));
          else throw new Error('未知演示接口');
        }else if(url.pathname==='/api/demo'){
          for(const value of urls.values())URL.revokeObjectURL(value);urls.clear();state=copy(fixture.snapshot);files=copy(fixture.files);result={qc_run:state.runs.find(r=>r.workflow.id==='single_cell_qc').id,synthetic:true};
        }else if(url.pathname==='/api/create')result=await create(data);
        else if(url.pathname==='/api/bind'){const run=findRun(data.run_id);await bind(run,data.slot,data.artifact_id);result=run;}
        else if(url.pathname==='/api/run')result=await execute(findRun(data.run_id));
        else if(url.pathname==='/api/review')result=await review(data);
        else if(url.pathname==='/api/import')throw new Error('静态前端演示不导入真实数据，请运行本地后端。');
        else throw new Error('未知演示操作');
        return copy(result);
      }finally{if(data!==undefined)persist();}
    },
    fileURL(artifactId,file){
      check(Object.hasOwn(files[artifactId]??{},file),'未知演示文件');const key=artifactId+'/'+file;
      if(!urls.has(key))urls.set(key,URL.createObjectURL(new Blob([files[artifactId][file]],{type:file.endsWith('.html')?'text/html':file.endsWith('.json')?'application/json':'text/plain'})));
      return urls.get(key);
    }
  };
}
