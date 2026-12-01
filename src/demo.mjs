import fs from 'node:fs/promises';
import path from 'node:path';
import { writeJSON } from './io.mjs';

export async function makeDemo(root) {
  await fs.mkdir(root, { recursive: true });
  // Synthetic fixture only: two donors, 3 genes and 4 barcodes each.
  for (const [name, scale] of [['control_1', 1], ['case_1', 2]]) {
    const directory = path.join(root, name); await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'features.tsv'), 'ENSG_DEMO1\tCD3D\tGene Expression\nENSG_DEMO2\tLYZ\tGene Expression\nENSG_DEMO3\tMT-CO1\tGene Expression\n');
    await fs.writeFile(path.join(directory, 'barcodes.tsv'), 'AA-1\nBB-1\nCC-1\nDD-1\n');
    await fs.writeFile(path.join(directory, 'matrix.mtx'), `%%MatrixMarket matrix coordinate integer general\n% SYNTHETIC DEMO DATA\n3 4 8\n1 1 ${5 * scale}\n2 1 3\n1 2 2\n2 2 4\n3 2 1\n1 3 1\n1 4 1\n3 4 10\n`);
  }
  const samplesheet = path.join(root, 'samples.csv');
  await fs.writeFile(samplesheet, 'sample_id,donor_id,condition,batch,matrix_dir\ncontrol_1,donor_1,control,batch_1,control_1\ncase_1,donor_2,case,batch_1,case_1\n');
  await writeJSON(path.join(root, 'SYNTHETIC.json'), { synthetic: true, purpose: 'Software demonstration only; not suitable for biological inference' });
  return samplesheet;
}
