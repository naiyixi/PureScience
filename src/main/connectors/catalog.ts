import type { ConnectorGroup } from '../../shared/settings'

/**
 * The scientific area a connector belongs to. The panel groups by this instead of showing 31 rows in one
 * list: a reader looking for structures should not have to know that `chembl` is separate from `structures`.
 * `tools` is the honest bucket for the ones that are not a data source at all (`delegate`, the Chinese term
 * table) — putting them under a science would claim something untrue.
 */
export type ConnectorDomain =
  'genomics' | 'structures' | 'omics' | 'clinical' | 'literature' | 'tools'

export type ConnectorMeta = {
  id: string
  displayName: string
  // User-facing/source aliases used by the bridge's deterministic per-turn router.
  aliases?: string[]
  description: string
  // Trigger-style summary ("Use when …") that drives automatic skill discovery — the agent matches a
  // plain user question against this without the user naming the connector. Keep it query-oriented.
  useWhen: string
  sources: string[]
  termsUrl?: string
  requiresNcbi: boolean
  // License gate: when true, calls fail closed unless the user declared non-commercial use
  // (Settings → General → Use intent). Mark sources whose terms restrict commercial use.
  noncommercialOnly?: boolean
  // Settings-list section. Absent = "featured" (built-in research connectors);
  // "directory" connectors mirror the in-app connector directory catalog.
  group?: ConnectorGroup
  /** Scientific area; every catalog entry carries one (pinned by `catalog.test.ts`). */
  domain?: ConnectorDomain
}

// Static connector metadata for the settings UI (tool lists come from the registry).
export const CONNECTOR_CATALOG: ConnectorMeta[] = [
  {
    id: 'chemistry',
    domain: 'structures',
    displayName: '化学',
    description: '通过 PubChem、ChEBI、Rhea 和 BindingDB 获取小分子化学数据。',
    useWhen:
      'Use when a question needs authoritative small-molecule chemistry data — PubChem compound properties (formula, weight, SMILES/InChI, IUPAC name), CID resolution and 2D similarity search, bioassay and GHS safety summaries; ChEBI ontology entities, roles and relations; Rhea enzyme reactions (by ChEBI participant, EC number, or equation text); or BindingDB binding affinities (Ki/Kd/IC50/EC50) by protein target or compound. Sourced from PubChem, ChEBI, Rhea and BindingDB.',
    sources: ['PubChem', 'ChEBI', 'Rhea', 'BindingDB'],
    termsUrl: 'https://www.ncbi.nlm.nih.gov/home/about/policies/',
    requiresNcbi: false
  },
  {
    id: 'image',
    domain: 'tools',
    displayName: '图像生成',
    description:
      '用当前配置的 OpenAI 兼容服务按文字提示生成图像，并作为工件存入当前回合；同名复用会生成新的工件版本，可对比与回退。',
    useWhen:
      'Use when the user asks for an illustration, schematic, or figure to be drawn from a text description and saved into the project — the generated file lands as an Artifact in the current turn, and reusing the same filename produces a new Version that can be compared and rolled back.',
    sources: ['Active provider'],
    requiresNcbi: false
  },
  {
    id: 'rna-encori',
    domain: 'genomics',
    displayName: 'ENCORI',
    aliases: ['starBase', 'miRNA target', 'RBP', 'ceRNA'],
    description:
      '通过 ENCORI（starBase 后继，中山大学）获取 miRNA-靶基因相互作用表，含 CLIP 与 degradome 实验计数、结合的 RBP、癌症类型数与细胞系/组织。',
    useWhen:
      'Use for miRNA-target interaction evidence — which miRNAs the catalogue lists for a gene, with the support each pair carries (CLIP experiment count, degradome count, the RBP bound, how many cancer types it was seen in, and the cell lines/tissues), including the reverse question of whether a named miRNA is reported to target a gene. Sourced from ENCORI (Sun Yat-sen University), the starBase successor.',
    sources: ['ENCORI'],
    termsUrl: 'https://rnasysu.com/encori/',
    requiresNcbi: false,
    group: 'directory'
  },
  {
    id: 'proteomics-pdc',
    domain: 'omics',
    displayName: 'PDC',
    aliases: ['Proteome Data Commons', 'proteomics', 'CPTAC'],
    description:
      '通过 PDC（Proteome Data Commons，NCI）获取蛋白组学研究目录与单个研究的文件清单（含每个文件的真实字节数、格式与类型，不下载任何文件）。',
    useWhen:
      'Use for PDC (Proteome Data Commons, NCI) proteomics data — the study catalogue (study UUID, name, disease type, primary site), and a single study file listing with each file own size, format and type, so a caller can see what a study holds and how many bytes it is without downloading it. Sourced from PDC (Proteome Data Commons, NCI).',
    sources: ['PDC'],
    termsUrl: 'https://pdc.cancer.gov/',
    requiresNcbi: false,
    group: 'directory'
  },
  {
    id: 'delegate',
    domain: 'tools',
    displayName: '多代理编排',
    description: '并行子代理委派——将独立子任务作为全新代理会话运行。',
    useWhen:
      'Use when a task decomposes into independent parallel sub-tasks (parallel literature reviews, decompose-and-conquer analyses, multi-perspective evaluation) that each deserve their own agent turn loop. Only available inside a live agent session.',
    sources: ['ACP runtime'],
    requiresNcbi: false
  },
  {
    id: 'lipid-maps',
    domain: 'structures',
    displayName: 'LIPID MAPS',
    aliases: ['LMSD', 'lipid', 'Lipid Maps', '脂质'],
    description:
      '通过 LIPID MAPS 结构数据库（LMSD）按标识符精确查找一个脂质：结构、分子式、精确质量、SMILES/InChI、分类层级与同义词，不下载任何结构文件。',
    useWhen:
      'Use when a question names a specific lipid and needs its authoritative identity — the LMSD id (LM…), systematic name, formula, exact mass, SMILES/InChIKey, abbreviation, the core/main-class/sub-class it sits under, or its synonyms; typically after a common name has been resolved to an LMSD, PubChem, HMDB, KEGG or ChEBI identifier, since LMSD has no name search. Sourced from LIPID MAPS Structure Database.',
    sources: ['LIPID MAPS'],
    termsUrl: 'https://www.lipidmaps.org/',
    requiresNcbi: false,
    group: 'directory'
  },
  {
    id: 'omnipath',
    domain: 'genomics',
    displayName: 'OmniPath',
    aliases: ['OmniPath', 'signalling', '信号通路', 'enzyme-substrate'],
    description:
      '通过 OmniPath 获取整合后的信号传导相互作用、蛋白注释与酶–底物修饰关系，每条边保留方向、激活/抑制与来源资源。',
    useWhen:
      'Use when a question needs direction or sign between molecules rather than mere co-mention — who activates or inhibits whom, which resource recorded it, what a protein is annotated as (transcription-factor type, location, indication), or which kinase modifies which residue on which substrate. Sourced from OmniPath (Saezlab).',
    sources: ['OmniPath'],
    termsUrl: 'https://omnipathdb.org/',
    requiresNcbi: false,
    group: 'directory'
  },
  {
    id: 'literature',
    domain: 'literature',
    displayName: '文献图谱',
    description: '学术文献图谱——OpenAlex 作品/作者/期刊/引用、arXiv 元数据。',
    useWhen:
      'Use when exploring the scholarly literature graph — searching works/papers by topic with citation counts and authors, following a work’s citations or references, looking up authors (ORCID, h-index, institution) or a venue/journal, or searching arXiv preprints. Sourced from OpenAlex and arXiv.',
    sources: ['OpenAlex', 'arXiv'],
    termsUrl: 'https://docs.openalex.org/additional-help/terms',
    requiresNcbi: false
  },
  {
    id: 'molecule',
    domain: 'structures',
    displayName: '分子查看器',
    description:
      '验证并预览 2D 分子结构和反应（OpenChemLib）。支撑 .mol/.sdf/.smi/.smiles/.rxn 工件查看器。',
    useWhen:
      'Use when the user provides or wants to inspect a chemical structure — validating or normalizing a SMILES or MDL molfile, computing a molecular formula / weight / heavy-atom count, or turning a structure into a previewable 2D depiction. The paired viewer also renders MDL reaction (.rxn) files. Self-contained: pass a SMILES or molfile directly, no other connector required. Sourced from OpenChemLib (offline, in-app).',
    sources: ['OpenChemLib'],
    requiresNcbi: false
  },
  {
    id: 'pubmed',
    domain: 'literature',
    displayName: 'PubMed',
    aliases: ['NCBI literature', 'PMC', 'Europe PMC'],
    description:
      '通过 NCBI E-utilities、PMC ID 转换器和 Europe PMC 检索生物医学文献——搜索、元数据、相关文章、引用查询、ID 转换、全文与版权。',
    useWhen:
      'Use to search the biomedical literature and retrieve article metadata (authors, abstract, DOIs, MeSH), find related/similar articles, resolve citations to PMIDs, convert between PMID/PMCID/DOI, fetch open-access full text from PubMed Central, or check copyright/license status. Sourced from PubMed (NCBI), PMC and Europe PMC.',
    sources: ['PubMed', 'PMC', 'Europe PMC'],
    termsUrl: 'https://www.ncbi.nlm.nih.gov/home/about/policies/',
    requiresNcbi: true,
    group: 'directory'
  },
  {
    id: 'genes',
    domain: 'genomics',
    displayName: '基因与本体',
    aliases: ['MyGene', 'mygene.info', 'UniProt', 'gene information', 'gene annotation'],
    description:
      '基因/蛋白质身份与本体术语，以及基因集富集——mygene.info、UniProt、OLS4 本体、GO 注释、Reactome 通路、g:Profiler 富集（本地可复算）。',
    useWhen:
      'Use when you need to resolve gene symbols/identifiers (mygene.info), fetch UniProt protein records, look up or search ontology terms (EFO, GO, CL, ChEBI, MONDO via OLS4), retrieve GO annotations for a protein (QuickGO), map genes to Reactome pathways, or ask what a gene list is enriched for (g:Profiler, with the p-values recomputed locally and the background and correction stated in the result). Also Pathway Commons for BioPAX pathway/interaction search, the Alliance of Genome Resources for cross-species gene search, and Monarch for phenotype associations with their evidence codes.',
    sources: [
      'MyGene',
      'UniProt',
      'OLS',
      'QuickGO',
      'Reactome',
      'g:Profiler',
      'Pathway Commons',
      'Alliance of Genome Resources',
      'Monarch Initiative'
    ],
    termsUrl: 'https://www.uniprot.org/help/license',
    requiresNcbi: false
  },
  {
    id: 'genomes',
    domain: 'genomics',
    displayName: '基因组',
    description: '基因组注释、变异、同源性、序列和浏览器轨道——Ensembl REST 与 UCSC 基因组浏览器。',
    useWhen:
      'Use when you need Ensembl gene/transcript annotation, cross-references, VEP variant consequences, orthologues/paralogues, sequence, or region overlaps — or UCSC Genome Browser tracks, track data, conservation scores, TFBS clusters and chromosome sizes.',
    sources: ['Ensembl', 'UCSC'],
    termsUrl: 'https://www.ensembl.org/info/about/legal/disclaimer.html',
    requiresNcbi: false
  },
  {
    id: 'variants',
    domain: 'genomics',
    displayName: '变异',
    aliases: ['gnomAD', 'ClinVar', 'dbSNP', 'CADD', 'genetic variant'],
    description:
      '人类遗传变异——gnomAD 群体频率/约束、ClinVar 记录/搜索（NCBI 直连）、dbSNP、CADD 危害评分、结构变异和线粒体变异。',
    useWhen:
      'Use when you need human genetic-variant data — gnomAD population allele frequencies, gene constraint (pLI/LOEUF), structural or mitochondrial variants, and build liftover; ClinVar clinical significance (gnomAD mirror or direct NCBI search/records by accession or rsID); dbSNP RefSNP records and region lookups; or CADD deleteriousness scores (PHRED/raw) for SNVs. Also MaveDB for published deep-mutational-scanning score sets — metadata and variant counts only, explicitly without per-variant scores.',
    sources: ['gnomAD', 'ClinVar', 'dbSNP', 'CADD', 'MaveDB'],
    termsUrl: 'https://www.ncbi.nlm.nih.gov/clinvar/docs/maintenance_use/',
    requiresNcbi: true
  },
  {
    id: 'clinical_trials',
    domain: 'clinical',
    displayName: '临床试验',
    description: 'ClinicalTrials.gov 临床试验——搜索、详情、赞助方、研究者、终点和入组标准。',
    useWhen:
      'Use for ClinicalTrials.gov: search trials by condition/intervention/sponsor/location/status/phase, fetch full details by NCT id, find trials by sponsor, discover investigators and sites, analyze trial endpoints, or match patients by eligibility.',
    sources: ['ClinicalTrials.gov'],
    termsUrl: 'https://clinicaltrials.gov/about-site/terms-conditions',
    requiresNcbi: false,
    group: 'directory'
  },
  {
    id: 'clinical_genomics',
    domain: 'clinical',
    displayName: '临床基因组学',
    aliases: ['ClinGen', 'CIViC', 'Open Targets'],
    description: '临床基因组学知识库：ClinGen 策展、CIViC 临床证据和 Open Targets 平台。',
    useWhen:
      "Use when you need clinical interpretation of genes and variants — ClinGen gene-disease validity, dosage sensitivity, clinical actionability, and expert-panel (VCEP) variant pathogenicity classifications; CIViC clinical evidence, assertions, molecular profiles, diseases, and therapies for a gene or variant in cancer; or Open Targets target-disease association scores, a disease's known drugs/associated targets, a drug's mechanism of action, and arbitrary Open Targets GraphQL. Sourced from ClinGen, CIViC, and the Open Targets Platform.",
    sources: ['ClinGen', 'CIViC', 'Open Targets'],
    termsUrl: 'https://platform-docs.opentargets.org/licence',
    requiresNcbi: false
  },
  {
    id: 'structures',
    domain: 'structures',
    displayName: '结构与相互作用',
    description:
      '结构与分子相互作用——PDB 结构、AlphaFold 预测、EMDB 冷冻电镜条目、Complex Portal 复合物、IntAct 相互作用网络。',
    useWhen:
      'Use when you need a macromolecular 3D structure or a molecular interaction — experimental PDB entries (search, summaries, polymer entities, ligands), AlphaFold predicted models, EMDB cryo-EM metadata/validation, curated Complex Portal complexes, or IntAct binary interactions and networks.',
    sources: ['PDB', 'AlphaFold', 'EMDB', 'Complex Portal', 'IntAct'],
    termsUrl: 'https://www.rcsb.org/pages/usage-policy',
    requiresNcbi: false
  },
  {
    id: 'structure-similarity',
    domain: 'structures',
    displayName: 'Structure similarity',
    aliases: ['FoldSeek', 'fold seek', '结构相似', 'shape search'],
    description:
      '按三维形状（不是序列）找相似结构：拿一个 PDB 条目的坐标上传到 FoldSeek，在 afdb50 / pdb100 等库里搜索形状相近的条目，返回置信度、TM-score 与比对长度。',
    useWhen:
      'Use when the question is “what else looks like this structure” — a fold nobody has annotated, a shape match across families, or checking whether an unusual architecture has precedent — rather than “what is homologous in sequence”. Sourced from FoldSeek using RCSB coordinates.',
    sources: ['FoldSeek', 'RCSB PDB'],
    termsUrl: 'https://search.foldseek.com/',
    requiresNcbi: false,
    group: 'directory'
  },
  {
    id: 'structures-pdbe',
    domain: 'structures',
    displayName: 'PDBe',
    aliases: ['Protein Data Bank in Europe'],
    description:
      'EMBL-EBI 的 PDBe（Protein Data Bank in Europe）——按条目取：条目级记录（来源地与处理地分列）、配体/非聚合物实例的两种残基编号、逐链二级结构。',
    useWhen:
      "Use when the question is about ONE specific PDB entry and PDBe's own view of it, rather than a search — the entry record (title, experimental method and class, deposition/release/revision dates, the processing site and the deposition site kept apart, authors, entity counts, assemblies); the ligand / non-polymer instances with their chemical component id and name and their residue identity in BOTH numbering schemes (author numbering with its insertion code, and the service's sequential label numbering, never collapsed into one); or the per-chain secondary-structure assignment (helices, and strands carrying their sheet ids). It answers what an entry is and what is bound in it, and deliberately offers no structure list. Sourced from PDBe (EMBL-EBI).",
    sources: ['PDBe'],
    termsUrl: 'https://www.ebi.ac.uk/pdbe/',
    requiresNcbi: false
  },
  {
    id: 'chembl',
    domain: 'structures',
    displayName: 'ChEMBL',
    description: '通过 ChEMBL REST API 获取生物活性化合物、药物、靶点、生物活性和作用机制。',
    useWhen:
      'Use for ChEMBL medicinal-chemistry data — search compounds by name, ChEMBL id, or molecular structure (similarity/substructure); find drugs by therapeutic indication with approval and withdrawal flags; get calculated ADMET / drug-likeness properties for a molecule; retrieve bioactivity measurements (IC50, Ki, EC50, pChEMBL) for compound-target pairs; look up mechanism of action; or search biological targets by gene symbol, name, organism, or type. Sourced from ChEMBL (EBI).',
    sources: ['ChEMBL'],
    termsUrl: 'https://chembl.gitbook.io/chembl-interface-documentation/about',
    requiresNcbi: false,
    group: 'directory'
  },
  {
    id: 'biorxiv',
    domain: 'literature',
    displayName: 'bioRxiv',
    description:
      'bioRxiv/medRxiv 预印本——按日期/类别搜索、按 DOI 获取元数据、期刊发表链接、资助方列表和平台统计。',
    useWhen:
      'Use when working with bioRxiv or medRxiv preprints — searching by date range and category (no keyword search), fetching full metadata for a DOI, finding which preprints were published in journals (optionally by publisher DOI prefix), listing preprints by funder (ROR id), or reporting submission/usage statistics over time. Sourced from bioRxiv and medRxiv (funder ids via ROR).',
    sources: ['bioRxiv', 'medRxiv', 'ROR'],
    termsUrl: 'https://www.biorxiv.org/about/FAQ',
    requiresNcbi: false,
    group: 'directory'
  },
  {
    id: 'drug_regulatory',
    domain: 'clinical',
    displayName: '药物监管',
    description: '通过 openFDA 获取 Drugs@FDA 申请、标签、语料统计，以及 FAERS 不良事件报告。',
    useWhen:
      'Use when you need FDA drug regulatory data — searching or fetching Drugs@FDA applications (NDA/ANDA/BLA) by brand, generic, ingredient, sponsor, marketing status, or pharmacologic class; aggregate/corpus statistics; generic equivalents of a brand; or product label (SPL) sections such as indications and boxed warnings. Sourced from openFDA (Drugs@FDA + drug labels). Also FAERS adverse-event report search — report counts and individual reports, with no exposure denominator, so a count is not an incidence rate.',
    sources: ['openFDA'],
    termsUrl: 'https://open.fda.gov/terms/',
    requiresNcbi: false
  },
  {
    id: 'human_genetics',
    domain: 'genomics',
    displayName: '人类遗传学',
    description:
      '人类遗传关联证据——GWAS Catalog、eQTL Catalogue 和 PheWeb PheWAS 门户（FinnGen、BioBank Japan）。',
    useWhen:
      'Use when you need human genetic-association evidence — GWAS Catalog associations/studies/traits for a variant, gene or trait; eQTL Catalogue molecular-QTL datasets and associations; or PheWAS scans (variant- or gene-level) from FinnGen and BioBank Japan PheWeb portals.',
    sources: ['GWAS Catalog', 'eQTL Catalogue', 'PheWeb'],
    termsUrl: 'https://www.ebi.ac.uk/gwas/docs/about',
    requiresNcbi: false
  },
  {
    id: 'expression',
    domain: 'genomics',
    displayName: '表达',
    description:
      '通过 GTEx 门户获取人类组织表达和 eQTL 数据；PanglaoDB 规范标记基因（离线）用于单细胞注释。',
    useWhen:
      'Use for GTEx tissue expression and eQTL evidence — listing tissue sites or dataset releases, resolving gene symbols to versioned GENCODE ids, median or per-sample expression (TPM) by tissue, top-expressed genes per tissue, sample/donor metadata, and cis-eQTLs (eGenes, single-tissue, multi-tissue METASOFT, or on-the-fly calculation) for a gene or variant. Sourced from GTEx. Also use for single-cell annotation — canonical marker genes per cell type (PanglaoDB set, offline) and reverse marker lookup. Also Bgee for cross-species expression calls, with each call carrying the expression score and state the service reports.',
    sources: ['GTEx', 'PanglaoDB', 'Bgee'],
    termsUrl: 'https://gtexportal.org/home/license',
    requiresNcbi: false
  },
  {
    id: 'protein_annotation',
    domain: 'genomics',
    displayName: '蛋白质注释',
    description:
      '蛋白质结构域架构、家族/进化枝成员、表达图谱和相互作用网络——InterPro/Pfam、人类蛋白质图谱和 STRING。',
    useWhen:
      "Use when you need protein annotation — a protein's complete InterPro/Pfam domain architecture, entry/family/clan search and detail, member proteins or proteomes of a Pfam family, Human Protein Atlas per-gene expression (tissue/subcellular/pathology/blood/brain) and bulk search, or STRING id mapping, interaction networks and homology similarity. Sourced from InterPro, Pfam, the Human Protein Atlas and STRING.",
    sources: ['InterPro', 'Pfam', 'Human Protein Atlas', 'STRING'],
    termsUrl: 'https://string-db.org/cgi/access?footer_active_subpage=licensing',
    requiresNcbi: false
  },
  {
    id: 'immune_epitopes',
    domain: 'genomics',
    displayName: '免疫表位',
    aliases: ['IEDB', 'epitope', 'MHC restriction', 'T-cell assay', 'B-cell assay', '免疫表位'],
    description:
      'IEDB 的已审定、已发表免疫表位证据——哪个肽段被测过、针对什么来源抗原与宿主、限制性 MHC 等位、在哪种测定方法下、以及背后的那篇文献。',
    useWhen:
      'Use when you need curated immune-epitope evidence from IEDB — which peptide was assayed, against which source antigen and host organism, under which MHC allele/restriction, what the assay description and qualitative measure were, and the publication behind it (PubMed id, journal, title). Reach for it for an epitope inventory (iedb_search_epitopes) or for the assay- and reference-level detail behind one epitope (iedb_search_assays, with t-cell and b-cell evidence counted separately). It holds only published, curated assays, so "no curated evidence found" is NOT "no immune response", and a receptor family that returned nothing is named as such rather than folded into the answer.',
    sources: ['IEDB'],
    termsUrl: 'https://www.iedb.org/',
    requiresNcbi: false
  },
  {
    id: 'cancer_models',
    domain: 'clinical',
    displayName: '癌症模型',
    description: '通过 cBioPortal REST API 获取癌症基因组学研究记录；DepMap 癌细胞系依赖性评分。',
    useWhen:
      "Use when you need cancer genomics data from cBioPortal — listing or looking up cancer studies (cancer type, sample counts, citation), the mutations of a gene in a study (recurrent protein changes, mutation types), a gene's mutation frequency across several studies, discrete copy-number alterations (deletions/amplifications) of a gene, or a study's clinical attributes and survival endpoints. Also use for DepMap cancer dependency data — searching cancer cell lines and gene dependency scores (Chronos) across cell lines. Also Cellosaurus for cell-line identity — resolving accession to name and back — together with its problematic-line and STR-conflict quality flags.",
    sources: ['cBioPortal', 'DepMap', 'Cellosaurus'],
    termsUrl: 'https://www.cbioportal.org/faq',
    requiresNcbi: false
  },
  {
    id: 'rna',
    domain: 'genomics',
    displayName: 'RNA',
    description: '通过 Rfam 获取非编码 RNA 家族数据（元数据、比对、模型、结构）。',
    useWhen:
      'Use for non-coding RNA families from Rfam (accession or family id, e.g. RF00005 / tRNA): family metadata (RNA type, seed/full counts, gathering/trusted/noise cutoffs, clan); the seed alignment (Stockholm or FASTA); the Infernal covariance model; the seed phylogenetic tree; full-region hits across sequence databases; PDB structure mappings; accession<->id conversion; and single-sequence cmscan search against all Rfam models.',
    sources: ['Rfam'],
    termsUrl: 'https://docs.rfam.org/en/latest/',
    requiresNcbi: false
  },
  {
    id: 'sequence_tools',
    domain: 'genomics',
    displayName: '序列分析',
    aliases: ['BLAST', 'Clustal Omega', 'InterProScan', 'sequence alignment', 'similarity search'],
    description:
      '序列相似性检索与多序列比对（EMBL-EBI Job Dispatcher）——NCBI BLAST+、Clustal Omega，以及只读的 InterProScan 作业结果查询。',
    useWhen:
      'Use when you need to search a sequence database for similar sequences (NCBI BLAST+ — blastp/blastn/blastx/tblastn/tblastx against UniProtKB, PDB and friends), align several sequences (Clustal Omega multiple sequence alignment), or read an existing InterProScan job’s status and TSV result without submitting or cancelling anything. Sourced from the EMBL-EBI Job Dispatcher (NCBI BLAST+, Clustal Omega, InterProScan).',
    sources: ['NCBI BLAST+', 'Clustal Omega', 'InterProScan'],
    termsUrl: 'https://www.ebi.ac.uk/about/terms-of-use',
    // The Job Dispatcher requires a contact email per its fair-use policy, so this connector shares the
    // "share contact email" gate the NCBI-backed connectors use.
    requiresNcbi: true
  },
  {
    id: 'omics_archives',
    domain: 'omics',
    displayName: '组学数据库',
    description:
      '组学数据档案——表达（ArrayExpress、GEO）、代谢组学（MetaboLights）、宏基因组学（MGnify）和蛋白质组学（PRIDE）。',
    useWhen:
      'Use when finding or looking up omics datasets across the major archives — functional-genomics / expression experiments in ArrayExpress (BioStudies) or NCBI GEO series (by keyword, organism, assay, or accession, with per-sample metadata); metabolomics studies and data files in MetaboLights (MTBLS); metagenomics studies and analyses in MGnify (MGYS, by free text or biome lineage); or proteomics projects and proteins in PRIDE Archive (PXD, by keyword/organism/instrument/disease, or protein↔project). Sourced from ArrayExpress, GEO, MetaboLights, MGnify, PRIDE and Metabolomics Workbench. For a GEO series, matrix and supplementary file discovery lists the files the archive directory declares, with their declared bytes and roles — it does not download or verify them.',
    sources: ['ArrayExpress', 'GEO', 'MetaboLights', 'MGnify', 'PRIDE', 'Metabolomics Workbench'],
    termsUrl: 'https://www.ebi.ac.uk/about/terms-of-use',
    requiresNcbi: true
  },
  {
    id: 'cancer-imaging',
    domain: 'clinical',
    displayName: 'TCIA',
    aliases: ['TCIA', 'cancer imaging', 'NBIA', '影像'],
    description:
      '通过 TCIA（The Cancer Imaging Archive，NCI）查询公开影像队列：集合目录、患者与研究、以及按模态/部位/序列描述的序列检索；只取元数据，不下载任何像素。',
    useWhen:
      'Use when a question is about public cancer imaging cohorts rather than molecules — which collections exist, which patients and studies a collection holds, or which series match a modality / body part / description — and the identifiers a later download would need. Metadata only: no pixel data leaves the archive. Sourced from TCIA (The Cancer Imaging Archive, NCI).',
    sources: ['TCIA'],
    termsUrl: 'https://www.cancerimagingarchive.net/',
    requiresNcbi: false,
    group: 'directory'
  },
  {
    id: 'cellguide',
    domain: 'omics',
    displayName: 'CellGuide',
    description: '通过 CELLxGENE CellGuide 获取细胞类型身份、标记基因、来源数据集和组织。',
    useWhen:
      'Use for cell-type biology from CELLxGENE CellGuide — searching cell types by name/synonym, or (by Cell Ontology id or name) getting identity/description, computational or canonical marker genes, contributing source datasets/publications, and the anatomical tissues a cell type is found in. Also CELLxGENE Discover for browsing public collections and the datasets each one holds.',
    sources: ['CELLxGENE CellGuide', 'CELLxGENE Discover'],
    termsUrl: 'https://cellxgene.cziscience.com/',
    requiresNcbi: false
  },
  {
    id: 'regulation',
    domain: 'genomics',
    displayName: '基因调控',
    description:
      '基因调控功能基因组学——ENCODE 实验/生物样本/文件、JASPAR 转录因子结合谱和 UniBind ChIP-seq TFBS。',
    useWhen:
      'Use when you need gene-regulation / functional-genomics data — ENCODE experiments (ChIP-seq, ATAC-seq, ...), biosamples and data files (complete, count-verified searches by assay/target/organism/format, or a record by accession); JASPAR transcription-factor binding profiles (PFM by versioned matrix id, version history, filtered profile catalog by species/collection, and the species/taxa/collections/releases listings); or UniBind high-confidence TF binding sites (search ChIP-seq datasets, per-model TFBS detail with BED/FASTA URLs, and TFBS overlapping a genomic region). Sourced from ENCODE, JASPAR and UniBind.',
    sources: ['ENCODE', 'JASPAR', 'UniBind'],
    termsUrl: 'https://www.encodeproject.org/about/data-use-policy/',
    requiresNcbi: false
  },
  {
    id: 'research_resources',
    domain: 'literature',
    displayName: '研究资源',
    description: '资助机会搜索（Grants.gov）和抗体目录查询（Antibody Registry）。',
    useWhen:
      'Use when you need U.S. federal funding opportunities from Grants.gov (search by keyword, opportunity number, CFDA/ALN, agency such as NIH/NSF/FDA, status, eligibility, or funding category — complete, count-verified, with facet breakdowns) or research antibodies from the Antibody Registry (full-text search by target/name/catalog, lookup by RRID/accession, exact catalog-number matching, and registry statistics — with RRID, vendor, target, clone, and species). Sourced from Grants.gov and the Antibody Registry.',
    sources: ['Grants.gov', 'Antibody Registry'],
    termsUrl: 'https://www.antibodyregistry.org/',
    requiresNcbi: false
  },
  {
    id: 'biomart',
    domain: 'genomics',
    displayName: 'BioMart',
    description: 'Ensembl BioMart 属性查询和标识符转换。',
    useWhen:
      'Use when you need Ensembl BioMart data — browsing the marts → datasets → attributes/filters hierarchy, running attribute queries (get_data) for a dataset with filters, or translating gene/transcript identifiers between attribute types (e.g. HGNC symbol → Ensembl gene ID).',
    sources: ['Ensembl BioMart'],
    termsUrl: 'https://www.ensembl.org/info/about/legal/disclaimer.html',
    requiresNcbi: false
  },
  {
    id: 'zinc',
    domain: 'structures',
    displayName: 'ZINC',
    description:
      'ZINC22 可购买化学空间（CartBlanche22）——按 ZINC ID 查询化合物、SMILES 精确/相似度搜索、供应商代码解析、随机采样、用于对接的 3D 结构定位。',
    useWhen:
      'Use when you need purchasable small molecules from ZINC22 — look up compounds by ZINC id, search by SMILES (exact or analog/similarity), resolve vendor catalog codes, draw a random compound sample, or locate docking-ready 3D structures. Sourced from ZINC22 / CartBlanche22.',
    sources: ['ZINC'],
    termsUrl: 'https://zinc.docking.org/',
    requiresNcbi: false
  },
  {
    id: 'zh_medical_terms',
    domain: 'tools',
    displayName: '中文术语',
    aliases: ['Wikidata', '术语归一化', '中文医学术语', 'Chinese term', 'cross-lingual', 'QID'],
    description:
      '中文医学术语的可引用归一化——把中文药名、疾病名、适应证、机构名落到一个有 id、有出处、可离线复算的实体上，并给出英文标签，好让文献与化学类连接器答得上来。',
    useWhen:
      'Use when a question arrives in Chinese and has to be carried onto the identifier space the other connectors index — a Chinese drug, disease, indication or institution name resolved to a citable entity (ranked candidates with the label-or-alias field each one matched, and every normalisation step reported: a trailing dosage form is stripped, full-width characters folded), then that entity\'s Chinese labels, Chinese aliases and English label read back out (zh_term_crosswalk) so PubMed, OpenAlex, PubChem, ChEMBL or a trial registry can be queried in the wording they actually index. The ranking is returned as a list and never collapsed into one answer, and a query that matches nothing is reported as "not found in Wikidata" rather than as a term that does not exist. Sourced from Wikidata (CC0).',
    sources: ['Wikidata'],
    termsUrl: 'https://www.wikidata.org/wiki/Wikidata:Licensing',
    requiresNcbi: false
  }
]
