import "dotenv/config";
import { randomUUID } from "crypto";
import { db } from "../db";
import { entities, relationships, claims, sources } from "../db/schema";
import type { EntityType, Predicate, SourceType } from "@aintonlyai/shared";
import { contentHashFor, reliabilityFor } from "../lib/sources";

interface SeedEntity {
  slug: string;
  type: EntityType;
  name: string;
  ticker?: string;
  country?: string;
  website?: string;
  description: string;
  categories: string[];
  subcategories?: string[];
  aliases?: string[];
  confidence: number;
  aiAdjacencyScore: number;
  rel?: { predicate: Predicate; target: string; confidence: number }[];
  claims?: {
    statement: string;
    predicate?: Predicate;
    object?: string;
    sourceTitle: string;
    sourceUrl: string;
    sourceType: SourceType;
    confidence: number;
  }[];
}

const DATA: SeedEntity[] = [
  {
    slug: "nvidia",
    type: "company",
    name: "NVIDIA",
    ticker: "NVDA",
    country: "United States",
    website: "https://nvidia.com",
    description:
      "Designs GPUs and accelerated computing platforms that power AI training and inference globally.",
    categories: ["compute", "semiconductors", "networking"],
    confidence: 0.99,
    aiAdjacencyScore: 99,
    rel: [
      { predicate: "SUPPLIES", target: "openai", confidence: 0.95 },
      { predicate: "SUPPLIES", target: "microsoft", confidence: 0.95 },
      { predicate: "DEPENDS_ON", target: "tsmc", confidence: 0.97 },
      { predicate: "COMPETES_WITH", target: "amd", confidence: 0.9 },
      { predicate: "MANUFACTURES", target: "h100", confidence: 0.95 },
    ],
    claims: [
      {
        statement: "NVIDIA GPUs are the dominant compute platform for AI training.",
        predicate: "ENABLES",
        sourceTitle: "NVIDIA Data Center GPU Overview",
        sourceUrl: "https://www.nvidia.com/en-us/data-center/",
        sourceType: "company_website",
        confidence: 0.96,
      },
    ],
  },
  {
    slug: "amd",
    type: "company",
    name: "AMD",
    ticker: "AMD",
    country: "United States",
    website: "https://amd.com",
    description: "Produces CPUs, GPUs, and accelerators used in AI servers and data centers.",
    categories: ["compute", "semiconductors"],
    confidence: 0.95,
    aiAdjacencyScore: 88,
    rel: [
      { predicate: "COMPETES_WITH", target: "nvidia", confidence: 0.9 },
      { predicate: "DEPENDS_ON", target: "tsmc", confidence: 0.95 },
    ],
  },
  {
    slug: "intel",
    type: "company",
    name: "Intel",
    ticker: "INTC",
    country: "United States",
    website: "https://intel.com",
    description: "Designs and manufactures CPUs, GPUs, and operates its own fabs.",
    categories: ["compute", "semiconductors"],
    confidence: 0.95,
    aiAdjacencyScore: 80,
    rel: [
      { predicate: "COMPETES_WITH", target: "nvidia", confidence: 0.8 },
      { predicate: "COMPETES_WITH", target: "amd", confidence: 0.85 },
    ],
  },
  {
    slug: "tsmc",
    type: "company",
    name: "TSMC",
    ticker: "TSM",
    country: "Taiwan",
    website: "https://tsmc.com",
    description: "The world's largest dedicated semiconductor foundry, manufacturing advanced AI chips.",
    categories: ["semiconductors"],
    confidence: 0.98,
    aiAdjacencyScore: 93,
    rel: [
      { predicate: "SUPPLIES", target: "nvidia", confidence: 0.97 },
      { predicate: "SUPPLIES", target: "amd", confidence: 0.95 },
      { predicate: "DEPENDS_ON", target: "asml", confidence: 0.96 },
      { predicate: "USES", target: "applied-materials", confidence: 0.9 },
    ],
  },
  {
    slug: "asml",
    type: "company",
    name: "ASML",
    ticker: "ASML",
    country: "Netherlands",
    website: "https://asml.com",
    description: "Sole supplier of extreme ultraviolet (EUV) lithography systems for advanced chips.",
    categories: ["semiconductors"],
    confidence: 0.98,
    aiAdjacencyScore: 90,
    rel: [{ predicate: "SUPPLIES", target: "tsmc", confidence: 0.96 }],
    claims: [
      {
        statement: "ASML is the only company producing EUV lithography machines.",
        sourceTitle: "ASML EUV Technology",
        sourceUrl: "https://www.asml.com/en/technology/lithography",
        sourceType: "company_website",
        confidence: 0.97,
      },
    ],
  },
  {
    slug: "applied-materials",
    type: "company",
    name: "Applied Materials",
    ticker: "AMAT",
    country: "United States",
    website: "https://appliedmaterials.com",
    description: "Leading supplier of semiconductor manufacturing equipment including deposition and etch.",
    categories: ["semiconductors"],
    confidence: 0.95,
    aiAdjacencyScore: 82,
    rel: [{ predicate: "SUPPLIES", target: "tsmc", confidence: 0.9 }],
  },
  {
    slug: "lam-research",
    type: "company",
    name: "Lam Research",
    ticker: "LRCX",
    country: "United States",
    website: "https://lamresearch.com",
    description: "Supplies wafer fabrication equipment, especially etch and deposition systems.",
    categories: ["semiconductors"],
    confidence: 0.93,
    aiAdjacencyScore: 78,
    rel: [{ predicate: "SUPPLIES", target: "tsmc", confidence: 0.88 }],
  },
  {
    slug: "sk-hynix",
    type: "company",
    name: "SK Hynix",
    ticker: "000660.KS",
    country: "South Korea",
    website: "https://skhynix.com",
    description: "Leading producer of HBM (high-bandwidth memory) used in AI accelerators.",
    categories: ["memory"],
    confidence: 0.94,
    aiAdjacencyScore: 85,
    rel: [
      { predicate: "SUPPLIES", target: "nvidia", confidence: 0.92 },
      { predicate: "COMPETES_WITH", target: "micron", confidence: 0.85 },
    ],
    claims: [
      {
        statement: "SK Hynix is the primary HBM3E supplier for NVIDIA accelerators.",
        sourceTitle: "SK Hynix HBM Supply Announcement",
        sourceUrl: "https://news.skhynix.com",
        sourceType: "press_release",
        confidence: 0.9,
      },
    ],
  },
  {
    slug: "micron",
    type: "company",
    name: "Micron",
    ticker: "MU",
    country: "United States",
    website: "https://micron.com",
    description: "Manufactures DRAM, NAND, and HBM memory for AI and data-center systems.",
    categories: ["memory"],
    confidence: 0.93,
    aiAdjacencyScore: 80,
    rel: [{ predicate: "COMPETES_WITH", target: "sk-hynix", confidence: 0.85 }],
  },
  {
    slug: "samsung-electronics",
    type: "company",
    name: "Samsung Electronics",
    ticker: "005930.KS",
    country: "South Korea",
    website: "https://samsung.com",
    description: "Produces memory, logic chips, and operates advanced foundry capacity.",
    categories: ["semiconductors", "memory"],
    confidence: 0.94,
    aiAdjacencyScore: 84,
    rel: [
      { predicate: "SUPPLIES", target: "nvidia", confidence: 0.8 },
      { predicate: "COMPETES_WITH", target: "tsmc", confidence: 0.8 },
    ],
  },
  {
    slug: "arista",
    type: "company",
    name: "Arista Networks",
    ticker: "ANET",
    country: "United States",
    website: "https://arista.com",
    description: "Builds high-speed Ethernet switching for AI data-center networks.",
    categories: ["networking"],
    confidence: 0.92,
    aiAdjacencyScore: 81,
    rel: [{ predicate: "SUPPLIES", target: "microsoft", confidence: 0.85 }],
  },
  {
    slug: "cisco",
    type: "company",
    name: "Cisco",
    ticker: "CSCO",
    country: "United States",
    website: "https://cisco.com",
    description: "Networking hardware and silicon for enterprise and data-center infrastructure.",
    categories: ["networking"],
    confidence: 0.9,
    aiAdjacencyScore: 70,
    rel: [{ predicate: "COMPETES_WITH", target: "arista", confidence: 0.8 }],
  },
  {
    slug: "coherent",
    type: "company",
    name: "Coherent",
    ticker: "COHR",
    country: "United States",
    website: "https://coherent.com",
    description: "Manufactures optical components, lasers, and transceivers for AI clusters.",
    categories: ["optics", "networking"],
    confidence: 0.88,
    aiAdjacencyScore: 76,
    rel: [{ predicate: "SUPPLIES", target: "nvidia", confidence: 0.75 }],
  },
  {
    slug: "lumentum",
    type: "company",
    name: "Lumentum",
    ticker: "LITE",
    country: "United States",
    website: "https://lumentum.com",
    description: "Produces optical communications components and 3D sensing lasers.",
    categories: ["optics"],
    confidence: 0.87,
    aiAdjacencyScore: 73,
    rel: [{ predicate: "COMPETES_WITH", target: "coherent", confidence: 0.8 }],
  },
  {
    slug: "applied-optoelectronics",
    type: "company",
    name: "Applied Optoelectronics",
    aliases: ["Applied Optoelectronics Inc.", "AAOI", "Applied Opto-Electronics", "ao-inc.com"],
    ticker: "AAOI",
    country: "United States",
    website: "https://ao-inc.com",
    description: "Designs and manufactures optical transceivers for data-center networks.",
    categories: ["optics"],
    confidence: 0.8,
    aiAdjacencyScore: 64,
    rel: [{ predicate: "COMPETES_WITH", target: "coherent", confidence: 0.7 }],
  },
  {
    slug: "corning",
    type: "company",
    name: "Corning",
    ticker: "GLW",
    country: "United States",
    website: "https://corning.com",
    description: "Produces optical fiber and glass that underpins data-center connectivity.",
    categories: ["optics"],
    confidence: 0.9,
    aiAdjacencyScore: 72,
    rel: [{ predicate: "SUPPLIES", target: "equinix", confidence: 0.78 }],
  },
  {
    slug: "equinix",
    type: "company",
    name: "Equinix",
    ticker: "EQIX",
    country: "United States",
    website: "https://equinix.com",
    description: "Global data-center colocation and interconnection provider.",
    categories: ["data_centers"],
    confidence: 0.93,
    aiAdjacencyScore: 79,
    rel: [
      { predicate: "OPERATES", target: "dc-equinix", confidence: 0.9 },
      { predicate: "USES", target: "corning", confidence: 0.7 },
    ],
  },
  {
    slug: "digital-realty",
    type: "company",
    name: "Digital Realty",
    ticker: "DLR",
    country: "United States",
    website: "https://digitalrealty.com",
    description: "Global provider of data-center and colocation facilities.",
    categories: ["data_centers"],
    confidence: 0.92,
    aiAdjacencyScore: 77,
    rel: [{ predicate: "OPERATES", target: "dc-digitalrealty", confidence: 0.9 }],
  },
  {
    slug: "vertiv",
    type: "company",
    name: "Vertiv",
    ticker: "VRT",
    country: "United States",
    website: "https://vertiv.com",
    description: "Power and cooling infrastructure for data centers.",
    categories: ["data_centers", "energy"],
    confidence: 0.9,
    aiAdjacencyScore: 74,
    rel: [{ predicate: "SUPPLIES", target: "equinix", confidence: 0.8 }],
  },
  {
    slug: "eaton",
    type: "company",
    name: "Eaton",
    ticker: "ETN",
    country: "Ireland",
    website: "https://eaton.com",
    description: "Power management and electrical distribution equipment for data centers.",
    categories: ["data_centers", "energy"],
    confidence: 0.88,
    aiAdjacencyScore: 71,
    rel: [{ predicate: "SUPPLIES", target: "digital-realty", confidence: 0.75 }],
  },
  {
    slug: "schneider-electric",
    type: "company",
    name: "Schneider Electric",
    ticker: "SU.PA",
    country: "France",
    website: "https://se.com",
    description: "Energy management and industrial automation for data centers.",
    categories: ["data_centers", "energy"],
    confidence: 0.88,
    aiAdjacencyScore: 70,
    rel: [{ predicate: "COMPETES_WITH", target: "eaton", confidence: 0.78 }],
  },
  {
    slug: "microsoft",
    type: "company",
    name: "Microsoft",
    ticker: "MSFT",
    country: "United States",
    website: "https://microsoft.com",
    description: "Hyperscaler building AI data centers and Azure AI infrastructure.",
    categories: ["cloud", "data_centers"],
    subcategories: ["hyperscalers"],
    confidence: 0.98,
    aiAdjacencyScore: 89,
    rel: [
      { predicate: "USES", target: "nvidia", confidence: 0.95 },
      { predicate: "USES", target: "arista", confidence: 0.8 },
      { predicate: "DEPENDS_ON", target: "constellation-energy", confidence: 0.7 },
    ],
  },
  {
    slug: "amazon",
    type: "company",
    name: "Amazon (AWS)",
    ticker: "AMZN",
    country: "United States",
    website: "https://aws.amazon.com",
    description: "Hyperscaler providing cloud and GPU compute for AI workloads.",
    categories: ["cloud", "data_centers"],
    subcategories: ["hyperscalers"],
    confidence: 0.97,
    aiAdjacencyScore: 88,
    rel: [
      { predicate: "USES", target: "nvidia", confidence: 0.95 },
      { predicate: "INVESTS_IN", target: "anthropic", confidence: 0.9 },
    ],
  },
  {
    slug: "google",
    type: "company",
    name: "Google (Alphabet)",
    ticker: "GOOGL",
    country: "United States",
    website: "https://google.com",
    description: "Hyperscaler developing TPUs and operating large AI infrastructure.",
    categories: ["cloud", "data_centers", "compute"],
    subcategories: ["hyperscalers", "tpus"],
    confidence: 0.97,
    aiAdjacencyScore: 90,
    rel: [
      { predicate: "MANUFACTURES", target: "tpu", confidence: 0.9 },
      { predicate: "USES", target: "nvidia", confidence: 0.85 },
      { predicate: "OWNS", target: "deepmind", confidence: 0.98 },
      { predicate: "DEVELOPS", target: "kubernetes", confidence: 0.9 },
    ],
  },
  {
    slug: "constellation-energy",
    type: "company",
    name: "Constellation Energy",
    ticker: "CEG",
    country: "United States",
    website: "https://constellationenergy.com",
    description: "Largest U.S. nuclear operator, supplying power to data-center operators.",
    categories: ["energy"],
    confidence: 0.9,
    aiAdjacencyScore: 75,
    rel: [{ predicate: "SUPPLIES", target: "microsoft", confidence: 0.7 }],
  },
  {
    slug: "nextEra",
    type: "company",
    name: "NextEra Energy",
    ticker: "NEE",
    country: "United States",
    website: "https://nexteraenergy.com",
    description: "Largest renewable energy developer, relevant to data-center power.",
    categories: ["energy"],
    confidence: 0.88,
    aiAdjacencyScore: 68,
  },
  {
    slug: "ge-vernova",
    type: "company",
    name: "GE Vernova",
    ticker: "GEV",
    country: "United States",
    website: "https://gevernova.com",
    description: "Power generation and grid equipment for electrification of AI demand.",
    categories: ["energy"],
    confidence: 0.86,
    aiAdjacencyScore: 67,
  },
  {
    slug: "cameco",
    type: "company",
    name: "Cameco",
    ticker: "CCJ",
    country: "Canada",
    website: "https://cameco.com",
    description: "Major uranium supplier supporting nuclear generation for data centers.",
    categories: ["energy"],
    confidence: 0.85,
    aiAdjacencyScore: 63,
    rel: [{ predicate: "SUPPLIES", target: "constellation-energy", confidence: 0.7 }],
  },
  {
    slug: "vistra",
    type: "company",
    name: "Vistra",
    ticker: "VST",
    country: "United States",
    website: "https://vistra.com",
    description: "Power generator and retailer increasingly tied to data-center load.",
    categories: ["energy"],
    confidence: 0.84,
    aiAdjacencyScore: 62,
  },
  {
    slug: "openai",
    type: "company",
    name: "OpenAI",
    website: "https://openai.com",
    description: "AI research lab and model developer behind GPT and frontier models.",
    categories: ["research", "ai_infrastructure_software"],
    country: "United States",
    confidence: 0.95,
    aiAdjacencyScore: 86,
    rel: [
      { predicate: "USES", target: "nvidia", confidence: 0.95 },
      { predicate: "PARTNERS_WITH", target: "microsoft", confidence: 0.9 },
    ],
  },
  {
    slug: "anthropic",
    type: "company",
    name: "Anthropic",
    website: "https://anthropic.com",
    description: "AI safety research company developing Claude models.",
    categories: ["research"],
    country: "United States",
    confidence: 0.93,
    aiAdjacencyScore: 83,
    rel: [{ predicate: "USES", target: "nvidia", confidence: 0.9 }],
  },
  {
    slug: "deepmind",
    type: "research_lab",
    name: "Google DeepMind",
    website: "https://deepmind.google",
    description: "AI research lab advancing frontier models and agentic systems.",
    categories: ["research"],
    country: "United Kingdom",
    confidence: 0.92,
    aiAdjacencyScore: 82,
    rel: [{ predicate: "DEVELOPS", target: "gemini", confidence: 0.9 }],
  },
  {
    slug: "stanford-hai",
    type: "research_lab",
    name: "Stanford HAI",
    website: "https://hai.stanford.edu",
    description: "Stanford Institute for Human-Centered AI research.",
    categories: ["research"],
    country: "United States",
    confidence: 0.9,
    aiAdjacencyScore: 65,
  },
  {
    slug: "huggingface",
    type: "company",
    name: "Hugging Face",
    website: "https://huggingface.co",
    description: "Open platform for ML models, datasets, and inference infrastructure.",
    categories: ["ai_infrastructure_software", "open_source"],
    country: "United States",
    confidence: 0.92,
    aiAdjacencyScore: 78,
  },
  {
    slug: "pytorch",
    type: "project",
    name: "PyTorch",
    website: "https://pytorch.org",
    description: "Open-source deep learning framework underpinning most AI research.",
    categories: ["ai_infrastructure_software", "open_source"],
    confidence: 0.95,
    aiAdjacencyScore: 80,
  },
  {
    slug: "vllm",
    type: "github_repository",
    name: "vLLM",
    website: "https://github.com/vllm-project/vllm",
    description: "High-throughput open-source inference and serving engine for LLMs.",
    categories: ["ai_infrastructure_software", "open_source"],
    confidence: 0.88,
    aiAdjacencyScore: 72,
  },
  {
    slug: "ray",
    type: "github_repository",
    name: "Ray (Anyscale)",
    website: "https://ray.io",
    description: "Distributed compute framework for scaling AI and ML workloads.",
    categories: ["ai_infrastructure_software", "open_source"],
    confidence: 0.85,
    aiAdjacencyScore: 69,
  },
  {
    slug: "h100",
    type: "product",
    name: "NVIDIA H100", description: "Data-center GPU accelerator for AI training and inference.",     categories: ["compute"], country: "United States", confidence: 0.95, aiAdjacencyScore: 91,
  },
  {
    slug: "tpu",
    type: "product",
    name: "Google TPU", description: "Tensor Processing Unit for AI training and inference at Google scale.", categories: ["compute"], country: "United States", confidence: 0.92, aiAdjacencyScore: 87,
  },
  {
    slug: "gemini",
    type: "product",
    name: "Gemini", description: "Multimodal frontier model family developed by Google DeepMind.", categories: ["ai_infrastructure_software"], country: "United States", confidence: 0.9, aiAdjacencyScore: 84,
  },
  {
    slug: "dc-equinix",
    type: "data_center",
    name: "Equinix IBX Campuses", description: "Global interconnection data-center campuses.", categories: ["data_centers"], country: "Global", confidence: 0.9, aiAdjacencyScore: 76,
  },
  {
    slug: "dc-digitalrealty",
    type: "data_center",
    name: "Digital Realty Campuses", description: "Global data-center and colocation campuses.", categories: ["data_centers"], country: "Global", confidence: 0.9, aiAdjacencyScore: 75,
  },
  {
    slug: "kubernetes",
    type: "project",
    name: "Kubernetes", website: "https://kubernetes.io", description: "Open-source container orchestration platform underpinning AI training and inference infrastructure.", categories: ["open_source", "ai_infrastructure_software"], confidence: 0.92, aiAdjacencyScore: 78,
    rel: [
      { predicate: "USED_BY", target: "openai", confidence: 0.7 },
    ],
  },
  {
    slug: "kioxia",
    type: "company",
    name: "Kioxia", country: "Japan", website: "https://www.kioxia.com", description: "Produces NAND flash memory and SSDs used in AI storage infrastructure.", categories: ["memory"], confidence: 0.9, aiAdjacencyScore: 70,
    rel: [
      { predicate: "COMPETES_WITH", target: "samsung-electronics", confidence: 0.85 },
      { predicate: "COMPETES_WITH", target: "micron", confidence: 0.85 },
    ],
  },
  {
    slug: "boston-dynamics",
    type: "company",
    name: "Boston Dynamics", country: "United States", website: "https://bostondynamics.com", description: "Builds advanced humanoid and quadruped robots increasingly driven by AI models.", categories: ["robotics"], confidence: 0.9, aiAdjacencyScore: 68,
    rel: [
      { predicate: "USES", target: "nvidia", confidence: 0.8 },
    ],
  },
  {
    slug: "fanuc",
    type: "company",
    name: "FANUC", country: "Japan", website: "https://www.fanuc.com", description: "Manufactures industrial robots and factory automation used in AI hardware supply chains.", categories: ["robotics"], confidence: 0.9, aiAdjacencyScore: 66,
    rel: [
      { predicate: "PARTNERS_WITH", target: "nvidia", confidence: 0.75 },
    ],
  },
  {
    slug: "bechtel",
    type: "company",
    name: "Bechtel", country: "United States", website: "https://www.bechtel.com", description: "Engineers and builds hyperscale data centers and energy infrastructure.", categories: ["construction", "data_centers"], confidence: 0.9, aiAdjacencyScore: 64,
  },
  {
    slug: "prologis",
    type: "company",
    name: "Prologis", country: "United States", website: "https://www.prologis.com", description: "Logistics real estate provider expanding into data-center development for AI workloads.", categories: ["logistics", "data_centers"], confidence: 0.88, aiAdjacencyScore: 62,
  },
  {
    slug: "modine",
    type: "company",
    name: "Modine", country: "United States", website: "https://www.modine.com", description: "Manufactures data-center cooling systems including liquid and immersion cooling.", categories: ["cooling", "data_centers"], confidence: 0.89, aiAdjacencyScore: 68,
    rel: [
      { predicate: "COMPETES_WITH", target: "vertiv", confidence: 0.8 },
    ],
  },
  {
    slug: "linde",
    type: "company",
    name: "Linde", country: "Ireland", website: "https://www.linde.com", description: "Supplies industrial and electronic gases essential to semiconductor fabrication.", categories: ["materials", "semiconductors"], confidence: 0.9, aiAdjacencyScore: 67,
    rel: [
      { predicate: "SUPPLIES", target: "tsmc", confidence: 0.78 },
    ],
  },
  // Taxonomy-expansion seeds: first rows for the new categories/types.
  {
    slug: "coreweave",
    type: "company",
    name: "CoreWeave", country: "United States", website: "https://www.coreweave.com", ticker: "CRWV", description: "GPU cloud purpose-built for AI training and inference at scale.", categories: ["cloud", "compute"], subcategories: ["gpu_clouds"], confidence: 0.9, aiAdjacencyScore: 82,
    rel: [
      { predicate: "USES", target: "nvidia", confidence: 0.9 },
    ],
  },
  {
    slug: "scale-ai",
    type: "company",
    name: "Scale AI", country: "United States", website: "https://scale.com", description: "Data labeling and evaluation platform supplying training data for AI labs.", categories: ["data", "ai_infrastructure_software"], subcategories: ["labeling", "evaluation"], confidence: 0.9, aiAdjacencyScore: 74,
  },
  {
    slug: "foxconn",
    type: "company",
    name: "Foxconn", country: "Taiwan", website: "https://www.foxconn.com", ticker: "2317.TW", description: "Electronics manufacturer assembling AI servers and data-center hardware at volume.", categories: ["manufacturing"], subcategories: ["electronics_manufacturing"], confidence: 0.9, aiAdjacencyScore: 70,
  },
  {
    slug: "digitalbridge",
    type: "fund",
    name: "DigitalBridge", country: "United States", website: "https://digitalbridge.com", ticker: "DBRG", description: "Infrastructure fund investing in data centers, fiber, and towers underpinning AI growth.", categories: ["capital"], subcategories: ["infrastructure_financing"], confidence: 0.88, aiAdjacencyScore: 68,
  },
  {
    slug: "chips-program-office",
    type: "government_program",
    name: "CHIPS Program Office", country: "United States", website: "https://www.nist.gov/chips", description: "US government program funding domestic semiconductor manufacturing and R&D.", categories: ["policy_institutions", "semiconductors"], subcategories: ["public_research_programs"], confidence: 0.92, aiAdjacencyScore: 72,
  },
  {
    slug: "ucie",
    type: "standard",
    name: "UCIe", website: "https://www.uciexpress.org", description: "Open chiplet interconnect standard for advanced semiconductor packaging.", categories: ["semiconductors", "policy_institutions"], subcategories: ["packaging", "standards_organizations"], confidence: 0.88, aiAdjacencyScore: 66,
  },
  {
    slug: "psiquantum",
    type: "company",
    name: "PsiQuantum", country: "United States", website: "https://www.psiquantum.com", description: "Photonic quantum computing company building fault-tolerant quantum systems.", categories: ["emerging_technologies"], subcategories: ["quantum_computing", "photonic_computing"], confidence: 0.88, aiAdjacencyScore: 64,
  },
  {
    slug: "jensen-huang",
    type: "person",
    name: "Jensen Huang", country: "United States", description: "Co-founder and CEO of NVIDIA, architect of its AI-compute strategy.", categories: ["compute"], confidence: 0.95, aiAdjacencyScore: 78,
    rel: [
      { predicate: "OPERATES", target: "nvidia", confidence: 0.95 },
    ],
  },
  {
    slug: "mit",
    type: "university",
    name: "MIT", country: "United States", website: "https://www.mit.edu", description: "Research university producing foundational AI and computing systems research.", categories: ["research"], subcategories: ["universities"], confidence: 0.92, aiAdjacencyScore: 66,
  },
  // ---- Capital + systems depth (§vision: document what must exist) ----
  {
    slug: "andreessen-horowitz",
    type: "fund",
    name: "Andreessen Horowitz", country: "United States", website: "https://a16z.com", description: "Venture capital firm backing AI labs, neoclouds, and developer infrastructure.", categories: ["capital"], subcategories: ["venture_capital"], confidence: 0.9, aiAdjacencyScore: 70,
    rel: [
      { predicate: "INVESTS_IN", target: "mistral-ai", confidence: 0.8 },
    ],
    claims: [
      { statement: "Andreessen Horowitz invests across the AI stack, from foundation labs to infrastructure.", predicate: "INVESTS_IN", sourceTitle: "a16z AI portfolio", sourceUrl: "https://a16z.com/ai/", sourceType: "company_website", confidence: 0.85 },
    ],
  },
  {
    slug: "sequoia-capital",
    type: "fund",
    name: "Sequoia Capital", country: "United States", website: "https://www.sequoiacap.com", description: "Venture firm invested in leading AI labs and enterprise AI companies.", categories: ["capital"], subcategories: ["venture_capital"], confidence: 0.9, aiAdjacencyScore: 68,
    claims: [
      { statement: "Sequoia Capital backs foundation-model labs and AI infrastructure companies.", predicate: "INVESTS_IN", sourceTitle: "Sequoia AI portfolio", sourceUrl: "https://www.sequoiacap.com/", sourceType: "company_website", confidence: 0.85 },
    ],
  },
  {
    slug: "blackstone",
    type: "fund",
    name: "Blackstone", country: "United States", website: "https://www.blackstone.com", ticker: "BX", description: "Alternative asset manager financing AI data centers through debt and equity at scale.", categories: ["capital"], subcategories: ["infrastructure_financing"], confidence: 0.9, aiAdjacencyScore: 70,
    rel: [
      { predicate: "INVESTS_IN", target: "coreweave", confidence: 0.85 },
    ],
    claims: [
      { statement: "Blackstone participates in multi-billion-dollar debt financing for AI neocloud capacity.", predicate: "INVESTS_IN", object: "coreweave", sourceTitle: "Blackstone infrastructure credit", sourceUrl: "https://www.blackstone.com/credit/", sourceType: "company_website", confidence: 0.82 },
    ],
  },
  {
    slug: "brookfield",
    type: "fund",
    name: "Brookfield", country: "Canada", website: "https://www.brookfield.com", ticker: "BN", description: "Infrastructure investor deploying capital into data centers and clean power for AI.", categories: ["capital"], subcategories: ["infrastructure_financing"], confidence: 0.88, aiAdjacencyScore: 66,
  },
  {
    slug: "mistral-ai",
    type: "company",
    name: "Mistral AI", country: "France", website: "https://mistral.ai", description: "European AI lab building open-weight foundation models and inference infrastructure.", categories: ["ai_infrastructure_software", "research"], confidence: 0.9, aiAdjacencyScore: 72,
    rel: [
      { predicate: "COMPETES_WITH", target: "openai", confidence: 0.85 },
      { predicate: "FUNDED_BY", target: "andreessen-horowitz", confidence: 0.8 },
    ],
  },
  {
    slug: "xai",
    type: "company",
    name: "xAI", country: "United States", website: "https://x.ai", description: "AI lab building foundation models and the Colossus-scale training clusters behind them.", categories: ["ai_infrastructure_software", "compute"], confidence: 0.9, aiAdjacencyScore: 76,
    rel: [
      { predicate: "COMPETES_WITH", target: "openai", confidence: 0.9 },
      { predicate: "COMPETES_WITH", target: "anthropic", confidence: 0.9 },
      { predicate: "USES", target: "nvidia", confidence: 0.9 },
    ],
  },
  {
    slug: "deepseek",
    type: "company",
    name: "DeepSeek", country: "China", website: "https://www.deepseek.com", description: "AI lab demonstrating frontier-class efficiency in open-weight reasoning models.", categories: ["ai_infrastructure_software", "research"], confidence: 0.88, aiAdjacencyScore: 74,
    rel: [
      { predicate: "COMPETES_WITH", target: "openai", confidence: 0.85 },
    ],
  },
  {
    slug: "sam-altman",
    type: "person",
    name: "Sam Altman", country: "United States", description: "Co-founder and CEO of OpenAI; driver of the Stargate infrastructure program.", categories: ["ai_infrastructure_software"], confidence: 0.95, aiAdjacencyScore: 74,
    rel: [
      { predicate: "OPERATES", target: "openai", confidence: 0.97 },
    ],
  },
  {
    slug: "lisa-su",
    type: "person",
    name: "Lisa Su", country: "United States", description: "Chair and CEO of AMD, leading its data-center AI accelerator strategy.", categories: ["semiconductors"], confidence: 0.95, aiAdjacencyScore: 72,
    rel: [
      { predicate: "OPERATES", target: "amd", confidence: 0.97 },
    ],
  },
  {
    slug: "stargate",
    type: "project",
    name: "Stargate", country: "United States", website: "https://openai.com", description: "Multi-hundred-billion-dollar program to build AI data-center capacity in the United States.", categories: ["data_centers", "capital"], confidence: 0.9, aiAdjacencyScore: 80,
    rel: [
      { predicate: "PARTNERS_WITH", target: "openai", confidence: 0.9 },
      { predicate: "PARTNERS_WITH", target: "microsoft", confidence: 0.85 },
    ],
    claims: [
      { statement: "Stargate commits hundreds of billions of dollars to US AI infrastructure buildout.", predicate: "PARTNERS_WITH", object: "openai", sourceTitle: "OpenAI Stargate announcement", sourceUrl: "https://openai.com/index/announcing-the-stargate-project/", sourceType: "company_website", confidence: 0.88 },
    ],
  },
  {
    slug: "cxl",
    type: "standard",
    name: "CXL", website: "https://www.computeexpresslink.org", description: "Open interconnect standard for coherent memory expansion in AI servers.", categories: ["semiconductors", "policy_institutions"], subcategories: ["standards_organizations"], confidence: 0.88, aiAdjacencyScore: 64,
    rel: [
      { predicate: "PARTNERS_WITH", target: "intel", confidence: 0.8 },
    ],
  },
  {
    slug: "eu-ai-act",
    type: "standard",
    name: "EU AI Act", website: "https://digital-strategy.ec.europa.eu", description: "European Union regulation imposing compute-threshold and transparency obligations on AI systems.", categories: ["policy_institutions"], confidence: 0.9, aiAdjacencyScore: 58,
  },
  {
    slug: "doe-lpo",
    type: "government_program",
    name: "DOE Loan Programs Office", country: "United States", website: "https://www.energy.gov/lpo", description: "US Department of Energy office financing large-scale energy and data-infrastructure projects.", categories: ["policy_institutions", "energy"], subcategories: ["public_research_programs"], confidence: 0.88, aiAdjacencyScore: 60,
  },
  {
    slug: "oklo",
    type: "company",
    name: "Oklo", country: "United States", website: "https://oklo.com", ticker: "OKLO", description: "Advanced fission microreactor company targeting power for AI data centers.", categories: ["energy", "emerging_technologies"], confidence: 0.86, aiAdjacencyScore: 62,
    claims: [
      { statement: "Oklo develops microreactors aimed at dedicated AI data-center power.", predicate: "ENABLES", sourceTitle: "Oklo data center power", sourceUrl: "https://oklo.com/", sourceType: "company_website", confidence: 0.82 },
    ],
  },
  {
    slug: "the-pile",
    type: "dataset",
    name: "The Pile", website: "https://pile.eleuther.ai", description: "Open large-scale pretraining dataset behind a generation of open language models.", categories: ["data", "research"], confidence: 0.9, aiAdjacencyScore: 64,
  },
  {
    slug: "attention-is-all-you-need",
    type: "paper",
    name: "Attention Is All You Need", website: "https://arxiv.org/abs/1706.03762", description: "Foundational paper introducing the Transformer architecture underlying modern AI.", categories: ["research"], confidence: 0.97, aiAdjacencyScore: 70,
  },
  {
    slug: "berkeley-ai-research",
    type: "research_lab",
    name: "Berkeley AI Research", country: "United States", website: "https://bair.berkeley.edu", description: "UC Berkeley lab producing foundational work in systems, robotics, and language models.", categories: ["research"], subcategories: ["universities"], confidence: 0.9, aiAdjacencyScore: 62,
  },
  {
    slug: "nscale",
    type: "company",
    name: "Nscale", country: "United Kingdom", website: "https://www.nscale.com", description: "European AI neocloud deploying GPU capacity for sovereign and enterprise workloads.", categories: ["cloud", "compute"], confidence: 0.84, aiAdjacencyScore: 66,
    rel: [
      { predicate: "COMPETES_WITH", target: "coreweave", confidence: 0.85 },
      { predicate: "USES", target: "nvidia", confidence: 0.85 },
    ],
  },
];

async function main() {
  console.log(`Seeding ${DATA.length} entities...`);
  const sourceIdByUrl = new Map<string, string>();
  const ids = new Set<string>();

  // Pass 1: entities
  for (const e of DATA) {
    const id = e.slug;
    ids.add(id);
    await db
      .insert(entities)
      .values({
        id,
        type: e.type,
        name: e.name,
        slug: e.slug,
        aliases: e.aliases ?? [],
        description: e.description,
        website: e.website ?? "",
        country: e.country ?? "",
        status: "active",
        categories: e.categories,
        subcategories: e.subcategories ?? [],
        tags: [],
        metrics: {},
        confidence: String(e.confidence),
        aiAdjacencyScore: e.aiAdjacencyScore,
        ticker: e.ticker ?? null,
      })
      .onConflictDoNothing();
  }

  // Pass 2: relationships (only when both endpoints exist)
  for (const e of DATA) {
    const id = e.slug;
    for (const r of e.rel ?? []) {
      const targetId = r.target;
      if (!ids.has(targetId)) {
        console.warn(`skip rel ${id} -> ${targetId} (target missing)`);
        continue;
      }
      await db
        .insert(relationships)
        .values({
          id: `rel_${e.slug}_${r.target}`,
          subjectId: id,
          predicate: r.predicate,
          objectId: targetId,
          agentId: "seed",
          confidence: String(r.confidence),
          sourceIds: [],
        })
        .onConflictDoNothing();
    }
  }

  // Pass 3: claims + sources
  for (const e of DATA) {
    const id = e.slug;
    for (const cl of e.claims ?? []) {
      let sourceId = sourceIdByUrl.get(cl.sourceUrl);
      if (!sourceId) {
        sourceId = `src_${randomUUID().slice(0, 8)}`;
        await db
          .insert(sources)
          .values({
            id: sourceId,
            type: cl.sourceType,
            title: cl.sourceTitle,
            url: cl.sourceUrl,
            publisher: "",
            contentHash: contentHashFor(cl.sourceUrl, cl.sourceTitle),
            reliability: String(reliabilityFor(cl.sourceType)),
          })
          .onConflictDoNothing();
        sourceIdByUrl.set(cl.sourceUrl, sourceId);
      }
      const objectId = cl.object ? cl.object : null;
      if (objectId && !ids.has(objectId)) continue;
      await db
        .insert(claims)
        .values({
          id: `clm_${e.slug}_${randomUUID().slice(0, 6)}`,
          subjectEntityId: id,
          predicate: cl.predicate ?? "ENABLES",
          objectEntityId: objectId,
          objectText: null,
          statement: cl.statement,
          confidence: String(cl.confidence),
          verified: true,
          sourceIds: [sourceId],
        })
        .onConflictDoNothing();
    }
  }

  const res: any = await db.execute(`SELECT COUNT(*)::int AS count FROM entities`);
  const count = res?.rows?.[0]?.count ?? res?.[0]?.count ?? "n/a";
  console.log(`Seeding complete. Total entities: ${count}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
