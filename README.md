# Labflow 原型 0.1

一个可在本机运行的单细胞工作流工作台。浏览器前端与命令行共用后端，计算、产物、人工审核均可选择，并在右侧统一详情栏检查。

**[打开 GitHub Pages 前端演示](https://louisyang841.github.io/labflow-prototype/)**。线上使用合成数据，支持节点详情、诊断、演示审核与产物复用；没有部署 Node.js 或 Nextflow 分析后端，不读取或上传真实数据。演示状态保存在当前浏览器，可点击“重置演示”恢复初始状态。

本项目实现下载目录中 `Agentic_Bioinformatics_Workflow_Design_v0.3.md` 的最小基础：流程—产物图、可为空的类型化产物、定义/实例/绑定分离、人工决定和跨工作流复用。当前是单用户本地研究原型。

[当前进展与下一步](docs/STATUS.md) · [长期设计草案](docs/Agentic_Bioinformatics_Workflow_Design_v0.3.md) · [今日学习日志](notes/SCI3800%20工作流复用原型与Nextflow架构学习日志%202026-12-01.md)

## 启动

需要 Node.js >=20；无需 `npm install`。从仓库获取：

```sh
gh repo clone LouisYang841/labflow-prototype
cd labflow-prototype
npm start
```

在今天的本机项目目录启动：

```sh
cd /data/data/com.termux/files/home/labflow-prototype
npm start
```

在**运行服务器的同一台设备**打开 <http://127.0.0.1:4318>。`Ctrl+C` 停止。自定义位置和端口：

```sh
node src/server.mjs --workspace /path/to/workspace --port 4319
```

当前服务器只绑定 `127.0.0.1`，检查 Host 和写操作的 Origin，不提供远程部署或多人身份认证。审核人姓名为自报记录，不是经过认证的签名。

## 第一次体验

1. 在空工作空间点击“创建可运行示例”。这是8个合成细胞、2份样本、3个基因的计算示例，不是真实研究数据。
2. 中间显示流程，左侧有两个运行：单细胞质控与审核、独立样本汇总。
3. 点击“细胞质控指标”，在右侧查看诊断、数据预览，以及“文件”中的HTML报告。
4. 点击“人工审核质控”，填写实际审核人和理由，批准或拒绝。批准后点击“执行 / 继续”，生成过滤后计数矩阵。
5. 示例默认阈值会保留4个细胞，两个样本各2个。
6. 切换到独立样本汇总，选择尚未绑定的输入产物节点，绑定刚才生成的过滤后计数矩阵，然后执行。也可以在过滤后产物详情中点击“用此产物新建下游汇总”。
7. 在任何节点切换“概览 / 诊断 / 参数 / 文件 / 溯源”，检查本次运行的内容。

示例不会自动批准审核。自动测试中的审核使用明确标记的测试身份，并在独立临时目录运行。

## 当前真实执行的分析

工作流A：10x基因计数矩阵 → 每细胞UMI数、检出基因数、线粒体比例 → 人工审核 → 按批准阈值过滤。

工作流B：绑定A的过滤后矩阵实例 → 每样本细胞数、UMI总量、平均检出基因数 → 描述性HTML报告。

工作流B仅依赖产物契约，不读取工作流A的脚本或运行目录。它不是细胞类型组成分析或差异表达分析。

## 导入自己的数据

准备CSV样本表，网页“导入数据”填写**后端机器上的路径**。本版本不做浏览器文件上传。

```csv
sample_id,donor_id,condition,batch,matrix_dir
sample_A,donor_01,control,batch_1,matrices/sample_A
sample_B,donor_02,case,batch_1,matrices/sample_B
```

每份矩阵目录包含：

```text
matrix.mtx[.gz]
features.tsv[.gz]
barcodes.tsv[.gz]
```

- `matrix_dir` 的相对路径以CSV目录为基准。
- `sample_id` 唯一，使用字母、数字、下划线或连字符；患者可重复，以保留配对实验信息。
- 矩阵为 `%%MatrixMarket matrix coordinate integer general`，原始非负整数计数，行为基因、列为细胞；零计数允许，重复坐标累加计数且只计算一次检出基因。
- `features.tsv` 至少包含基因ID和基因名称；如有第三列，必须为 `Gene Expression`。
- 校验维度、记录数量、索引范围、计数类型、特征ID及细胞条形码唯一性。
- 线粒体基因用基因名称 `/^MT-/i` 识别；需要确认自己的注释适用。物种和参考注释版本由用户声明，程序不会根据标签确认真实参考来源。
- 原型按样本在内存中处理稀疏记录，每样本上限200万条。大规模数据应接入Scanpy/Seurat或独立计算适配器。
- 导入复制矩阵形成带SHA-256清单的独立实例，不修改源数据。
- 某样本全部细胞被过滤时，会在结果中显式记录该样本的排除；所有样本均无保留细胞时，步骤失败并保留错误记录。

真实数据请新建运行时自行设置阈值。合成示例的 `min_genes=2` 和 `min_counts=3` 仅用于软件演示。

尚未实现双细胞识别、环境RNA处理、归一化、批次整合、聚类、注释、疾病组间统计、通讯、SCENIC、拟时序及空间分析。当前流程不能替代完整的单细胞科学分析。

## 统一节点详情与诊断

| 标签 | 产物节点 | 计算节点 | 人工审核节点 |
|---|---|---|---|
| 概览 | 类型、实例、数据预览、绑定 | 输入输出及节点状态 | 审核依据、阈值、审核表单/已保存决定 |
| 诊断 | 内容哈希、载荷结构、契约、上游失败 | 输入检查、当前/历史执行错误 | 等待原因及输入校验 |
| 参数 | 类型约束、生成参数 | 运行参数快照、模块定义 | 原始参数与结构化决定 |
| 文件 | 实际文件、哈希、报告预览 | 输出产物文件 | 决定JSON |
| 溯源 | 来源、生成步骤、消费者 | 输入输出、执行尝试 | 依据与决定的版本关系 |

产物状态不混用：`EMPTY` 表示无实例，`READY` 表示当前详情检查通过，`INVALID` 表示实例存在但校验失败。生成步骤失败而无实例时，产物仍为 `EMPTY`，同时显示 `PRODUCER_FAILED` 诊断。画布上的“已绑定”不声称文件刚刚通过校验。

历史失败不被成功重试覆盖。执行失败后，“执行 / 继续”跳过校验通过的已完成步骤，并增加失败步骤的新尝试。原型保留错误信息与时间，不采集外部工具stdout/stderr；外部执行器接入时需要扩展日志引用。

网页文件预览上限2 MiB。较大文件在本机检查；HTML报告在无脚本的隔离iframe中预览。

## 数据与代码结构

```text
bin/labflow.mjs        命令行入口
src/io.mjs             原子JSON写入、哈希、路径和单写锁
src/counts.mjs         10x导入、内容校验、QC及矩阵过滤
src/store.mjs          Artifact实例发布与完整性校验
src/runtime.mjs        模板校验、快照、绑定、执行、人工审核
src/modules.mjs        内置分析模块契约与实现
src/service.mjs        应用操作与统一节点检查
src/server.mjs         本机HTTP/API适配层
web/                  无构建依赖的浏览器前端
workflows/             两个版本化工作流模板
examples/params.json   仅适用于合成示例的阈值
test/                  独立临时目录中的集成测试
```

工作空间独立于代码：

```text
.labflow/
  artifacts/art_<id>/
    artifact.json      ID、科学元数据、文件清单、哈希、来源
    data/              实际产物文件
  runs/run_<id>.json    工作流/参数快照、绑定、尝试、审计事件
```

数据实例按不可变约定使用，重新导入/运行产生新ID。手动修改其文件会被哈希检查检测并阻止复用；本机用户仍可直接修改存储文件，这不是防篡改审计系统。

工作流定义和参数有独立哈希。运行还固定 `src/` 的实现哈希；修改后端代码后请新建运行，旧运行仍可查看和追溯，但不会静默用新实现恢复。输入绑定在开始执行后冻结；拒绝审核后新建运行调整方案。

写操作由工作空间目录锁串行化。若进程被强制结束留下 `.write-lock`，确认没有存活写进程后再删除该锁目录；不要删除产物或运行记录。中断任务在恢复时记为 `INTERRUPTED`。发布与运行提交之间崩溃可能遗留未绑定实例，原型暂不自动清理。

## 命令行

```sh
node bin/labflow.mjs --help
node bin/labflow.mjs demo --workspace demo-workspace
```

示例在人工审核前暂停，后续命令保存在 `demo-workspace/review-and-continue.txt`。也可以逐步执行：

```sh
node bin/labflow.mjs import --samples /path/samples.csv --species human --reference GRCh38 --workspace /path/store
node bin/labflow.mjs create --workflow qc --params /path/research-params.json --workspace /path/store
node bin/labflow.mjs bind --run RUN_ID --slot raw_counts --artifact ART_ID --workspace /path/store
node bin/labflow.mjs run --run RUN_ID --workspace /path/store
node bin/labflow.mjs review --run RUN_ID --author '姓名' --reason '审核理由' --outcome APPROVED --workspace /path/store
node bin/labflow.mjs run --run RUN_ID --workspace /path/store
```

`RUN_ID`、`ART_ID` 必须替换为实际返回的完整ID。`create --workflow qc` 必须显式提供参数文件。

## 后续扩展边界

1. **分析模块**：按 `inputTypes / outputTypes / execute` 契约增加R/Python能力；先选择导师认可的真实分析基准。
2. **执行器**：当前内置模块在Node进程执行。后续将执行调用提取为本地/Nextflow/集群适配器，保持产物ID和工作流模型独立。Nextflow尚未接入，也未在本机安装。
3. **画布**：已有图结构、独立产物和统一Inspector；当前画布只读，可选择节点，尚未实现拖拽、连线或工作流编辑。
4. **Agent**：建议作为结构化建议产物输出，保留模型、提示词、工具调用及依据；人工决定独立生成。当前无AI调用。
5. **跨工作空间**：当前支持同一产物库内跨工作流引用；外部库导入、对象存储URI和远程产物库仍待实现。
6. **平台服务**：多人认证、后台队列、数据库、访问权限及完整事件驱动运行时不在此版范围。

## 验证

```sh
npm test
```

测试覆盖：真实矩阵指标与过滤结果、空输入绑定、审核暂停/批准/拒绝、参数调整、失败诊断、修改检测、跨工作流复用、重复执行、gzip与异常矩阵、快照、锁、网页API及同源检查。浏览器视觉与交互尚需人工验收；当前环境未提供浏览器自动化工具。

## GitHub Pages 发布

```sh
npm run build:pages
```

构建仅从新的临时工作空间生成合成数据，输出 `dist/`，不会导出现有 `.labflow/` 中的数据。资源采用相对路径以支持 `/labflow-prototype/` 子路径；浏览器演示通过独立传输适配器使用相同前端，本地启动仍调用真实后端。

`.github/workflows/pages.yml` 在 `main` 推送后执行测试、构建，并通过 GitHub Actions 部署 Pages。额外测试覆盖静态构建、所有节点详情、审核/拒绝、失败诊断、阈值过滤、跨流程绑定、报告与浏览器存储。
