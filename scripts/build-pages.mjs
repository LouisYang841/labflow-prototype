import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.mjs';
import { seedDemo, state } from '../src/service.mjs';
import { readJSON } from '../src/io.mjs';

const project=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export async function buildPages(destination=path.join(project,'dist')) {
  const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'labflow-pages-'));
  try {
    const store=new Store(temporary);
    await seedDemo(store);
    const snapshot=await state(store),files={};
    // Generate ONLY an isolated synthetic fixture, never export an existing workspace.
    for(const artifact of snapshot.artifacts) {
      files[artifact.id]={};
      for(const file of Object.keys(artifact.files)) files[artifact.id][file]=await fs.readFile(path.join(store.data(artifact.id),file),'utf8');
    }
    snapshot.workspace='浏览器本地演示 · 合成数据';
    for(const run of snapshot.runs) run.demo=true;
    const fixture={schema_version:1,synthetic:true,snapshot,files,templates:{qc:await readJSON(path.join(project,'workflows/qc.json')),summary:await readJSON(path.join(project,'workflows/summary.json'))}};
    await fs.mkdir(destination,{recursive:true});
    for(const file of ['app.js','demo-api.js','style.css'])await fs.copyFile(path.join(project,'web',file),path.join(destination,file));
    const html=(await fs.readFile(path.join(project,'web/index.html'),'utf8')).replace('name="labflow-mode" content="local"','name="labflow-mode" content="demo"');
    await fs.writeFile(path.join(destination,'index.html'),html);
    await fs.writeFile(path.join(destination,'demo-fixture.json'),JSON.stringify(fixture));
    await fs.writeFile(path.join(destination,'.nojekyll'),'');
    return {destination,synthetic:true,runs:snapshot.runs.length,cells:8};
  } finally {await fs.rm(temporary,{recursive:true,force:true});}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))console.log(JSON.stringify(await buildPages(),null,2));
