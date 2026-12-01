#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.mjs';
import { readJSON, requireThat, withLock, writeJSON } from '../src/io.mjs';
import { readSamples, copySamples } from '../src/counts.mjs';
import { createRun, bind, executeRun, review, reportRun } from '../src/runtime.mjs';
import { makeDemo } from '../src/demo.mjs';

const project = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const HELP = `Labflow 0.1.0 — Artifact-first 单细胞工作流原型（Node >=20，无第三方依赖）

node bin/labflow.mjs <command> [options]

所有命令可加 --workspace DIR（默认 .labflow）
  demo                                      创建合成数据与两个工作流，停在人工审核
  import --samples samples.csv --species human|mouse --reference GRCh38
  create --workflow qc|summary|FILE [--params FILE]
  bind --run RUN_ID --slot SLOT --artifact ART_ID
  run --run RUN_ID                          执行/恢复；不会自动批准审核
  review --run RUN_ID --author NAME --reason TEXT --outcome APPROVED|REJECTED
         [--step review_qc] [--thresholds FILE]   thresholds 文件为四个QC阈值对象
  inspect --run RUN_ID                      输出完整运行快照
  inspect --artifact ART_ID                校验并输出产物清单
  report --run RUN_ID --out report.html     生成独立产物卡片与血缘报告

demo 将生成 review-and-continue.txt，其中的示范命令需要你阅读质控报告后手动运行。
第一版执行质控、审核、过滤和样本汇总；未实现聚类、注释、通讯、Agent或画布编辑器。`;

function argumentsOf(argv) {
  const command = argv.shift(), options = {};
  while (argv.length) {
    const key = argv.shift();
    requireThat(key.startsWith('--') && argv.length && !argv[0].startsWith('--'), `Expected --option VALUE, got ${key}`);
    requireThat(!(key.slice(2) in options), `Duplicate option: ${key}`);
    options[key.slice(2)] = argv.shift();
  }
  return { command, options };
}
function required(options, key) { requireThat(options[key]?.trim(), `Missing --${key}`); return options[key]; }
async function definition(name) {
  return readJSON(['qc', 'summary'].includes(name) ? path.join(project, 'workflows', `${name}.json`) : name);
}
const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`;

export async function main(argv) {
  if (!argv.length || ['help', '--help', '-h'].includes(argv[0])) { console.log(HELP); return; }
  const { command, options } = argumentsOf([...argv]);
  const allowed = {
    demo: [], import: ['samples','species','reference'], create: ['workflow','params'], bind: ['run','slot','artifact'], run: ['run'],
    review: ['run','author','reason','outcome','step','thresholds'], inspect: ['run','artifact'], report: ['run','out']
  };
  requireThat(command in allowed, `Unknown command: ${command}`);
  for (const key of Object.keys(options)) requireThat(key === 'workspace' || allowed[command].includes(key), `Unknown option --${key} for ${command}`);
  const store = new Store(options.workspace ?? '.labflow');
  // Conservative single-writer workspace, also preventing inspection of partial commits.
  await withLock(store.root, async () => {
    let result;
    if (command === 'import') {
      const species = required(options, 'species'), reference = required(options, 'reference');
      requireThat(['human','mouse'].includes(species), '--species must be human or mouse');
      const samples = await readSamples(path.resolve(required(options, 'samples')));
      result = await store.publish('single_cell.raw_counts', out => copySamples(samples, out, { species, reference }), { source: 'manual_import', samplesheet: path.resolve(options.samples), reference_annotation: 'user-declared; gene IDs/reference identity are not independently inferred' });
    } else if (command === 'create') {
      const def = await definition(required(options, 'workflow'));
      if (def.id === 'single_cell_qc') required(options, 'params');
      const params = options.params ? await readJSON(options.params) : {};
      result = await createRun(store, def, params);
    } else if (command === 'bind') result = await bind(store, required(options,'run'), required(options,'slot'), required(options,'artifact'));
    else if (command === 'run') result = await executeRun(store, required(options,'run'));
    else if (command === 'review') {
      result = await review(store, required(options,'run'), options.step ?? 'review_qc', { outcome: required(options,'outcome'), author: required(options,'author'), reason: required(options,'reason'), thresholds: options.thresholds ? await readJSON(options.thresholds) : undefined });
    } else if (command === 'inspect') {
      requireThat(Boolean(options.run) !== Boolean(options.artifact), 'Specify exactly one of --run or --artifact');
      result = options.run ? await store.run(options.run) : await store.verify(options.artifact);
    } else if (command === 'report') {
      await reportRun(store, required(options,'run'), required(options,'out')); result = { report: path.resolve(options.out) };
    } else if (command === 'demo') {
      const marker = path.join(store.root, 'demo.json');
      try { await fs.access(marker); throw new Error('Demo already exists here; use another --workspace to create a fresh demo'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      const samplesheet = await makeDemo(path.join(store.root, 'synthetic-input'));
      const samples = await readSamples(samplesheet);
      const artifact = await store.publish('single_cell.raw_counts', out => copySamples(samples, out, { species: 'human', reference: 'SYNTHETIC_DEMO', synthetic: true }), { source: 'synthetic_demo' });
      const params = await readJSON(path.join(project, 'examples/params.json'));
      const a = await createRun(store, await definition('qc'), params);
      const b = await createRun(store, await definition('summary'));
      await bind(store, a.id, 'raw_counts', artifact.id);
      const current = await executeRun(store, a.id);
      await executeRun(store, b.id);
      await reportRun(store, a.id, path.join(store.root, 'qc-run.html'));
      await reportRun(store, b.id, path.join(store.root, 'summary-run.html'));
      const prefix = `${quote(process.execPath)} ${quote(path.join(project, 'bin/labflow.mjs'))}`;
      const workspace = `--workspace ${quote(store.root)}`;
      const instructions = `合成示例已暂停，尚未批准。先打开 qc-run.html 及其中的 report.html 阅读QC结果。\n\n# 确认后手动批准（author请填写实际姓名，reason请填写真实理由）\n${prefix} review ${workspace} --run ${a.id} --author 'YOUR_NAME' --reason 'Reviewed synthetic QC metrics; accept demo thresholds' --outcome APPROVED\n${prefix} run ${workspace} --run ${a.id}\n\n# inspect 查看 bindings.filtered_counts 的 art_... ID，再把它传给下游\n${prefix} inspect ${workspace} --run ${a.id}\n${prefix} bind ${workspace} --run ${b.id} --slot filtered_counts --artifact REPLACE_WITH_FILTERED_ARTIFACT_ID\n${prefix} run ${workspace} --run ${b.id}\n${prefix} report ${workspace} --run ${a.id} --out ${quote(path.join(store.root, 'qc-run.html'))}\n${prefix} report ${workspace} --run ${b.id} --out ${quote(path.join(store.root, 'summary-run.html'))}\n`;
      await fs.writeFile(path.join(store.root, 'review-and-continue.txt'), instructions);
      result = { synthetic: true, qc_run: a.id, qc_status: current.status, summary_run: b.id, summary_status: 'WAITING_FOR_INPUT', workspace: store.root, qc_report: path.join(store.root, 'qc-run.html'), instructions: path.join(store.root, 'review-and-continue.txt') };
      await writeJSON(marker, result);
    }
    console.log(JSON.stringify(result, null, 2));
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(`Error: ${error.message}`); process.exitCode = 1; });
}
