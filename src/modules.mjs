import fs from 'node:fs/promises';
import path from 'node:path';
import { readJSON, writeJSON, requireThat, VERSION } from './io.mjs';
import { loadBundle, keepCell, validateThresholds, writeFiltered } from './counts.mjs';

export const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function htmlPage(title, content) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>body{font:16px/1.65 system-ui,sans-serif;max-width:1150px;margin:36px auto;padding:0 24px;color:#193d38;background:#f5f7f4}h1{font-size:28px}table{border-collapse:collapse;width:100%;background:white}td,th{padding:12px;text-align:left;border-bottom:1px solid #d5dfda}code{overflow-wrap:anywhere}article{background:white;border:1px solid #d5dfda;border-radius:12px;padding:18px;margin:12px 0}.muted{color:#59706b}.tag{font-size:13px;background:#dcebe5;padding:3px 8px;border-radius:6px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}a{color:#087c67}pre{overflow:auto}button{padding:6px 12px}</style><body><p class="muted">LABFLOW / ${VERSION} / 本地研究原型</p><h1>${escape(title)}</h1>${content}</body></html>`;
}
function table(headers, rows) {
  return `<table><thead><tr>${headers.map(h => `<th>${escape(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(c => `<td>${escape(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
export const OPERATIONS = {
  'counts.qc': {
    inputTypes: { counts: 'single_cell.raw_counts' }, outputTypes: { metrics: 'single_cell.qc_metrics' },
    async execute({ inputs, params, output }) {
      validateThresholds(params.qc);
      const { bundle, matrices } = await loadBundle(inputs.counts.path);
      const cells = matrices.flatMap(({ sample, matrix }) => matrix.metrics.map(cell => ({ ...cell, cell_id: `${sample.sample_id}:${cell.barcode}`, sample_id: sample.sample_id, donor_id: sample.donor_id, condition: sample.condition, batch: sample.batch, proposed_keep: keepCell(cell, params.qc) })));
      await writeJSON(path.join(output, 'metrics.json'), { schema_version: 1, input_id: inputs.counts.id, species: bundle.species, reference: bundle.reference, proposed_thresholds: params.qc, cells });
      const rows = matrices.map(({ sample, matrix }) => [sample.sample_id, sample.donor_id, sample.condition, sample.batch, matrix.barcodes.length, matrix.metrics.filter(c => keepCell(c, params.qc)).length]);
      await fs.writeFile(path.join(output, 'report.html'), htmlPage('单细胞质控 · 等待人工审核', `<p>当前阈值仅为待审核配置。线粒体基因按基因名称 /^MT-/i 识别；需确认注释适用性。本模块不执行双细胞或环境RNA检测。</p>${table(['样本','患者','分组','批次','输入细胞','建议保留'], rows)}<pre>${escape(JSON.stringify(params.qc, null, 2))}</pre>`));
    }
  },
  'counts.filter': {
    inputTypes: { counts: 'single_cell.raw_counts', decision: 'decision.qc' }, outputTypes: { filtered: 'single_cell.filtered_counts' },
    async execute({ inputs, output }) {
      const decision = await readJSON(path.join(inputs.decision.path, 'decision.json'));
      requireThat(decision.outcome === 'APPROVED', 'Filtering requires an approved decision');
      requireThat(decision.counts_id === inputs.counts.id, 'Decision refers to different counts');
      validateThresholds(decision.thresholds);
      const { bundle, matrices } = await loadBundle(inputs.counts.path);
      const keptSamples = [], excludedSamples = [];
      for (const { sample, matrix } of matrices) {
        const keep = matrix.metrics.map(cell => keepCell(cell, decision.thresholds));
        if (!keep.some(Boolean)) { excludedSamples.push({ sample_id: sample.sample_id, reason: 'No cells pass approved thresholds' }); continue; }
        const relative = `samples/${sample.sample_id}`;
        await writeFiltered(matrix, keep, path.join(output, relative));
        keptSamples.push({ ...sample, matrix_dir: relative });
      }
      requireThat(keptSamples.length > 0, 'No cells pass QC; create a new run to review a different configuration');
      await writeJSON(path.join(output, 'bundle.json'), { ...bundle, samples: keptSamples, filtering: { decision_id: inputs.decision.id, input_id: inputs.counts.id, thresholds: decision.thresholds, excluded_samples: excludedSamples } });
    }
  },
  'counts.summary': {
    inputTypes: { counts: 'single_cell.filtered_counts' }, outputTypes: { summary: 'summary.sample_qc' },
    async execute({ inputs, output }) {
      const { bundle, matrices } = await loadBundle(inputs.counts.path);
      const samples = matrices.map(({ sample, matrix }) => ({ sample_id: sample.sample_id, donor_id: sample.donor_id, condition: sample.condition, batch: sample.batch, cells: matrix.barcodes.length, total_umis: matrix.metrics.reduce((n, c) => n + c.n_counts, 0), mean_detected_genes: matrix.metrics.reduce((n, c) => n + c.n_genes, 0) / matrix.barcodes.length }));
      await writeJSON(path.join(output, 'summary.json'), { input_id: inputs.counts.id, samples, excluded_samples: bundle.filtering?.excluded_samples ?? [] });
      await fs.writeFile(path.join(output, 'report.html'), htmlPage('独立下游工作流 · 样本质控汇总', `<p>复用输入产物：<code>${escape(inputs.counts.id)}</code></p><p>仅为描述性汇总，未进行细胞注释、细胞类型组成比较或疾病组间统计推断。</p>${table(['样本','患者','分组','批次','保留细胞','UMI总数','平均检出基因'], samples.map(s => [s.sample_id,s.donor_id,s.condition,s.batch,s.cells,s.total_umis,s.mean_detected_genes.toFixed(2)]))}<p>全部细胞被过滤的样本：${escape(JSON.stringify(bundle.filtering?.excluded_samples ?? []))}</p>`));
    }
  }
};
