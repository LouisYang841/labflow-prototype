# Agentic Bioinformatics Workflow Studio

> **概念与架构设计备忘录（v0.3）**  
> 状态：探索性设计草案，非最终技术规格  
> 依据：此前对话的四张截图，以及本次对话中对 Agent Node、Artifact Node 的进一步讨论。  
> 核心主题：让科学计算、智能体推理、人类交互与数据产物，共同成为可视化工作流中的一等公民。

---

## 0. 一句话定义

构建一个面向生物信息学、可向更广泛科学计算扩展的 **Agentic Scientific Workflow Studio**：采用类似 ComfyUI 的可视化节点画布，将传统生信工具、AI Agent、知识检索、自定义代码、人类审查、可视化和**显式的 Artifact（产物）节点**组织在统一工作流中。

它不是“给传统 Pipeline 加一个聊天框”，也不是“让 Agent 代替全部生信计算”。核心是重新定义 **流程、产物、决策与交互** 如何共同组成科研工作流。

## 1. 为什么需要这种范式

常见生信工作流擅长将确定性任务串接执行，例如：

```text
FASTQ → FastQC → STAR → FeatureCounts → DESeq2 → Enrichment
```

但实际研究还包含：读取并理解中间结果、选择方法、调整参数、引入人工判断、核查参考基因组和数据类型、复用其他项目/工作流的结果、在不同阶段进行数据可视化。

这些行为在传统 Pipeline 中往往体现为流程外的人工操作、隐式文件传递或临时脚本；而普通 Agent Builder 又通常缺乏生信数据语义、可追溯性与严格计算执行能力。

**目标不是取消传统工作流的确定性，而是在其上增加可组合的智能、交互和显式科研数据对象。**

## 2. 当前已经明确的核心原则

1. **统一画布（Unified Canvas）**：传统计算节点与 Agent 节点在同一可视化工作流中连接、执行。
2. **Agent 是一等节点（First-class Agent Node）**：不是仅存在于工作流外部的聊天助手。
3. **产物显式可见（Artifact-first Visibility）**：科学数据产物应作为画布中的独立对象表示，不能只隐藏在执行节点内部或连线上。
4. **Artifact 可先声明后填充（Declare First, Bind Later）**：允许创建尚无实际数据的空 Artifact Node。
5. **多来源填充（Multiple Artifact Sources）**：空 Artifact 可通过手动导入、本工作流输出、其他工作流输出/引用等方式获得数据。
6. **类型具有科学语义（Semantic Typing）**：不能只靠 `.bam`、`.h5ad` 等后缀判定兼容性。
7. **渲染、数据与执行解耦（Separation of Concerns）**：节点内部的 Chat/Report UI、下游可消费的数据端口、底层执行逻辑是不同概念。
8. **可追溯和可复现（Provenance & Reproducibility）**：记录参数、工具版本、模型/提示词、输入、产物版本与人工决定。

## 3. 工作流的核心心智模型

### 3.1 从 Task-centric 到 Process–Artifact Graph

传统表达方式通常突出任务：

```text
[Task A] ─────► [Task B] ─────► [Task C]
    └── 中间文件往往隐含在输出端口或连接线上
```

建议的新表达方式是 **过程—产物图（Process–Artifact Graph）**：

```text
[FASTQ Artifact]
        │
        ▼
   [FastQC Tool]
        │
        ▼
[QC Report Artifact] ───► [QC Advisor Agent]
                             │
                             ▼
                    [Decision Artifact]
                             │
                             ▼
                       [STAR Tool]
                             │
                             ▼
                       [BAM Artifact]
```

其中：

- **过程型节点**回答“执行什么操作”；
- **产物型节点**回答“是什么数据、满足什么契约、来自哪里”；
- **连线**表达依赖和数据流，但不替代显式的产物对象。

这是一种建议性的底层抽象；是否所有输入输出都必须通过显式 Artifact 节点，仍待确定。至少对具有科研意义、需要复用、审查或追溯的产物，应保证画布中有清晰可见的独立表示。

### 3.2 工作流既可以正向构建，也可以从目标反推

正向：`FASTQ → 分析步骤 → DEG Table Artifact`。

反向：先在画布中声明一个空的 `DEG Table Artifact`，再连接合适的分析节点（例如 DESeq2 或 edgeR）来生成它。

这一方向可以称为 **Artifact-driven Workflow Design**。它是当前讨论推导出的设计机会，尚非必须实现的产品功能。

## 4. 节点类型：当前分类基线

先前讨论给出的七类节点，以及新增的产物节点：

| 类型 | 核心职责 | 示例 |
|---|---|---|
| **Tool Node** | 调用生信或其他确定性科学工具 | FastQC、BWA、STAR、GATK |
| **Agent Node** | 基于 LLM 进行推理、建议、决策、工具使用 | QC Advisor、Analysis Planner |
| **Knowledge Node** | 提供文献、知识库、RAG、知识图谱能力 | Literature Retrieval、Knowledge Base |
| **Code Node** | 执行自定义代码 | Python、R、Notebook |
| **Analysis Node** | 统计分析与数据变换 | DE analysis、统计检验 |
| **Human Node** | 人工输入、审批、复核或分支决策 | 参数确认、QC 审核 |
| **Visualization Node** | 科学图形、探索及展示 | Volcano Plot、Genome Browser |
| **Artifact Node** | 声明、承载、引用和规范科学数据对象 | FASTQ Pair、BAM、Count Matrix、AnnData |

**架构提醒**：这是面向设计沟通的分类，不等于必须开发八套完全独立的运行时。特别是 Tool/Analysis/Code 之间的边界，以及 Knowledge 是否需要独立于 Agent，都可以继续调整。

一种更高层的分组方式：

- **Execution**：Tool / Code / Analysis
- **Intelligence**：Agent / Knowledge
- **Interaction**：Human / Visualization
- **Artifact**：显式数据对象、结果及决策载体

## 5. Agent Node：节点结构与职责

建议按四层组织：

### 5.1 Input Interface

接收文件、Artifact 引用、JSON、参数、上下文与上游结果。输入端口应拥有类型约束和校验机制。

### 5.2 Agent Configuration

包括 Model、System/Task Prompt、Tools、可用知识、策略、运行条件、Human Approval 等配置。

### 5.3 Node Renderer

负责节点内部交互和呈现，可包含 Chat、Markdown、表格、图形、报告、运行记录等。

### 5.4 Output Ports

向下游提供机器可消费的 Message、JSON、Parameters、Artifact Reference、Files 等输出。

**关键原则：Renderer ≠ Output Port。**

例如 QC Advisor 可以在节点内显示聊天解释，同时在输出端口提供结构化 QC 决策；下游节点读取的是明确的数据契约，而不是从聊天文本中临时猜测参数。

### 5.5 示例：QC Advisor

```text
[FastQC Tool] → [QC Report Artifact]
                         │
                         ▼
                   [QC Advisor Agent]
                    ├─ Renderer: Chat / Markdown / QC 解释
                    └─ Output: QC Decision / Parameters
                                         │
                                         ▼
                                 [Human Review]（可选）
                                         │
                                         ▼
                                 [Next Analysis Tool]
```

## 6. Artifact Node：最关键的新抽象

### 6.1 Artifact 不只是“文件节点”

它表示一个**有类型、有科学语义、有身份、有来源的逻辑数据对象**；底层可以绑定单个文件、一组文件、数据集、数据库引用、结构化决策或报告。

典型类型：

| 类别 | 示例 |
|---|---|
| 原始序列 | FASTQ、Paired-end FASTQ |
| 比对结果 | BAM、CRAM |
| 变异结果 | VCF、BCF |
| 表达数据 | Count Matrix、TPM Matrix |
| 单细胞对象 | AnnData、Seurat Object |
| 基因组注释 | GTF、GFF3、BED |
| 统计结果 | DEG Table、Enrichment Result |
| 研究报告 | HTML、Markdown、PDF |
| 结构化决策 | QC Decision、参数建议、人工审批记录 |

### 6.2 可以先创建“空的” Artifact Node

这是当前设想的**明确要求**，不是可选小功能。

```text
┌─────────────────────────────────────┐
│ Artifact: Filtered AnnData          │
│ Type: single_cell.anndata          │
│ Required: obs / var metadata       │
│ Status: EMPTY                       │
│                                     │
│ [手动导入] [绑定已有产物] [等待上游]   │
└─────────────────────────────────────┘
```

**空的含义**：已经有逻辑定义和类型要求，但还没有绑定具体数据实例；它不等于文件丢失，也不等于运行失败。

### 6.3 Artifact 的填充途径

1. **手动导入**：用户直接上传本地文件/数据集，或选择外部存储位置。
2. **当前工作流的节点输出**：上游 Tool/Code/Agent/Analysis 节点产生数据并填充该 Artifact。
3. **其他工作流的输出**：把 Workflow A 的某个输出 Artifact 绑定到 Workflow B 中预先存在的空 Artifact。
4. **引用已有 Artifact**：从平台产物库中选择已存在、满足类型契约的产物实例。（自然延伸，待设计）

示例：

```text
Workflow A
[FASTQ] → [Preprocessing] → [Count Matrix Artifact: READY]
                                        │
                                        └── 跨工作流绑定/引用 ──┐
                                                               ▼
Workflow B                                    [Count Matrix Artifact: EMPTY]
                                                               │
                                                         绑定后变为 READY
                                                               │
                                                               ▼
                                                           [DESeq2]
                                                               │
                                                               ▼
                                                      [DEG Table Artifact]
```

**跨工作流接口的关键**：Workflow B 只需依赖一个满足契约的 Count Matrix，而不必依赖 Workflow A 内部节点的实现细节。

### 6.4 Artifact Definition 与 Artifact Instance 必须区分

- **Artifact Definition（逻辑定义）**：画布上的节点身份、类型、允许的约束及其角色，例如 `Filtered AnnData`。
- **Artifact Instance（数据实例）**：某次导入/运行得到的具体产物，附带唯一 ID、位置、校验和、生成记录、版本等。

一个定义可在不同运行中关联不同实例：

```text
Artifact Definition: Filtered AnnData
    ├── Run 001 → sample_A_filtered.h5ad
    ├── Run 002 → sample_B_filtered.h5ad
    └── Run 003 → sample_C_filtered.h5ad
```

这为模板化运行、批量样本分析、重新运行和结果追踪建立了基础。

### 6.5 语义类型与兼容性校验

类型契约至少考虑三部分：

1. **科学语义**：例如 Aligned Reads、Gene Count Matrix、QC Decision。
2. **物理表示**：例如 BAM、TSV、H5AD、JSON，或对象存储 URI。
3. **约束与元信息**：例如 reference genome、paired/single、coordinate-sorted、index 是否存在、矩阵维度与字段要求。

示意：

```yaml
kind: ArtifactDefinition
name: aligned_reads
semantic_type: bioinformatics.alignment
representation: BAM
constraints:
  reference_genome: GRCh38
  sort_order: coordinate
  requires_index: true
binding: null  # 尚未填充
```

这只是便于讨论的 **示意 Schema**，不是已定稿的格式。

### 6.6 生命周期（草案）

建议至少分清两类：

- **绑定状态**：`EMPTY` → `BOUND`（已有引用）→ `READY`（校验通过、可供下游使用）。
- **有效性/运行状态**：`VALIDATING`、`INVALID`、`UNAVAILABLE`、`STALE` 等。

不建议把“空”“等待计算”“引用失效”“格式不兼容”混成同一个状态。实际状态机需要在定义执行语义后再确定。

### 6.7 版本、复现和血缘

建议具体 Artifact Instance 尽可能采取不可变引用：新导入或重新运行生成新实例/版本，而不是静默覆盖旧结果。

记录：来源 Workflow/Run、生成节点、输入实例、参数、工具及容器版本、参考基因组、创建时间、数据定位符/哈希，以及 Agent/Human 的决策记录。

### 6.8 “不能隐藏产物”如何落实在 UI 上

这是产品层面的**硬设计原则**：

- 关键产物拥有独立、可点击、可检查的画布表示。
- 可以查看类型、状态、来源、预览与下游使用关系。
- 可以折叠、分组、缩略显示以应对大量中间数据；**折叠不是把它从数据模型和血缘里抹掉**。
- 需要明确区分逻辑产物和底层自动生成的物理文件，防止单细胞等高产物量分析使画布失控。

具体哪些中间文件应升级为画布显式 Artifact、哪些作为某个逻辑 Artifact 的组成部分，仍是待设计的粒度问题。

## 7. 建议的统一节点/端口架构

为方便不同种类节点组合，建议区分：

| 抽象 | 解决的问题 |
|---|---|
| **Node Type** | 这是什么能力/角色？Agent、Tool、Human、Artifact 等 |
| **Node Runtime** | 如何执行、暂停、重试、恢复或等待输入？ |
| **Port Type** | 节点间交换什么？Artifact Reference、JSON、Parameters 等 |
| **Renderer Type** | 节点内部如何向人展示/收集信息？Chat、Plot、Markdown 等 |
| **Artifact Schema** | 产物是什么、有什么科学语义与约束？ |
| **Artifact Binding** | 逻辑 Artifact 当前指向哪个实际数据实例？ |

**关键：Node Type、Renderer Type、Port Type 彼此独立。** 一个 Agent 可以有 Chat Renderer 和 JSON Output Port；一个 Artifact 可以有 Plot Preview，但它仍然是数据对象，而不是 Visualization Node。

## 8. 交互与运行时需要考虑的问题

传统 DAG 引擎的运行模型未必能直接覆盖所有场景。至少需要考虑：

- **确定性任务**：工具的排队、运行、缓存、重试。
- **Agent 推理**：模型调用、结构化输出约束、错误恢复与可追踪日志。
- **Human Node**：暂停等待审批、修改参数后继续。
- **Artifact Binding**：空 Artifact 导致下游等待；导入或跨工作流绑定后触发校验。
- **跨工作流依赖**：引用的是固定产物版本，还是可动态更新的“最新结果”？
- **运行快照**：同一画布定义在不同 Run 中绑定不同实例时，如何确保结果可复现？

一个需要尽早确认的规则：**Artifact 的空状态可以在设计期合法存在，但在执行期被消费前必须满足相应节点的输入契约。**

## 9. 可能的系统形态与技术路线（尚未定案）

视觉交互可参考 ComfyUI 的节点式画布；传统生信能力参考 Galaxy、Nextflow、Snakemake、nf-core 等生态；Agent 编排和节点配置可借鉴 Langflow、LangGraph、Dify 等的做法。

在此前讨论中出现过一个候选方向：

> 自研 Canvas、节点协议、Agent Node 与 Artifact 视图；复用既有生信工具生态和计算执行能力（例如 Galaxy 相关能力），而不是重造所有分析工具。

这只是待验证的路线。尤其需要独立评估：类型契约、跨工作流产物引用、调度语义与数据版本是否容易与现有引擎对接。

## 10. 两个核心使用场景

### 场景 A：Agent 参与 RNA-seq QC

```text
[Paired FASTQ Artifact]
          │
          ▼
      [FastQC Tool]
          │
          ▼
   [QC Report Artifact]
          │
          ▼
    [QC Advisor Agent] ── Chat Renderer（解释和建议）
          │
          ▼
   [QC Decision Artifact]
          │
          ▼
      [Human Review]
          │
          ▼
     [Alignment Tool]
          │
          ▼
      [BAM Artifact]
```

价值：说明、决策、人工复核与数据血缘都留在同一个流程中。

### 场景 B：预先搭建下游分析，稍后填入数据

研究者先创建：

```text
[Count Matrix Artifact: EMPTY] → [DESeq2] → [DEG Table Artifact: EMPTY]
```

之后选择从别的工作流绑定符合类型契约的 Count Matrix，或自己上传一个 Count Matrix；输入产物校验通过后，下游分析即可执行。整个下游工作流不必重建。

价值：工作流设计与具体数据供应解耦；跨工作流组合更加直观。

## 11. 待讨论的问题（不应提前当成定论）

1. **显式产物粒度**：每个中间文件都要有卡片，还是按“科学上有意义的逻辑对象”建卡片？
2. **多重填充来源冲突**：同一个 Artifact 同时收到手动数据和上游输出怎么办？是否需显式选择绑定？
3. **类型系统深度**：简单 metadata 校验够不够？要不要支持可扩展 ontology/schema？
4. **跨工作流共享语义**：按值复制、共享不可变实例、还是指向动态更新的别名？
5. **Agent 可变性与复现**：如何保存模型版本、提示词、输出、工具调用及人工批准？
6. **工作流执行模型**：纯 DAG、事件驱动、带状态机的混合模式，还是其他方式？
7. **节点边界**：Tool/Analysis/Code 是否在底层合并为一个更通用的执行抽象？
8. **可视化规模**：如何在保留产物显式性的前提下支持复杂工作流？
9. **科学领域扩展**：哪些协议与数据类型保持通用，哪些交由生信插件定义？

## 12. 当前最值得保留的创新命题

> **统一的 Process–Artifact Workflow**  
> 科学计算步骤、Agent 推理及人类判断在一个画布中协作；科学产物不是隐式连线数据，而是具有类型、身份、血缘和生命周期的显式对象。

> **Empty, Typed, Bindable Artifact**  
> 产物可以先被声明为空，稍后由人工导入、本工作流输出或其他工作流的输出填充。由此，Artifact 同时成为数据对象、类型契约与工作流组合接口。

> **Agent as a First-class Scientific Node**  
> Agent 既能与研究者交互，也能输出可检查、可追溯、可被下游节点消费的结构化结果。其渲染层和输出端口明确解耦。

如果要继续深入，建议优先定义 **Artifact Definition / Artifact Instance / Binding / Type Contract** 的最小数据模型，再反推 Canvas 表现、Node Port 协议和 Runtime 规则。这有助于验证整个范式是否真正自洽。

---

## 文档边界说明

本文是对已有截图和后续对话的**重新整理与结构化重建**，并非对丢失 Markdown 文件的逐字恢复。文中标注“建议”“草案”“候选”“待讨论”的内容，代表此前讨论中的推演或为使设计自洽而加入的组织性表达，不应视为已做出的最终产品决策。
