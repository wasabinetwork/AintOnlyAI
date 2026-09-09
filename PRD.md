# description

-----------------------------

Below is a PRD designed around the core idea: **AI is an ecosystem, not a model**. The product should map the companies, infrastructure, research, energy, capital, hardware, networks, data, manufacturing, software, and institutions that make the AI era possible.

# Product Requirements Document

## AI Era Directory — The Infrastructure Behind AI

**Status:** Draft<br>**Product Type:** Research Directory / Knowledge Graph / Intelligence Platform<br>**Primary Interface:** Web<br>**Primary Data Interface:** API<br>**Core Architecture:** API-first, agent-native, event-driven<br>**Working Concept:** “Everything adjacent to AI that makes the AI era possible.”

---

# 1. Executive Summary

The AI Era Directory is a continuously evolving research platform documenting the companies, projects, research laboratories, technologies, infrastructure, institutions, resources, and people that make modern artificial intelligence possible.

Most AI directories focus on AI applications, models, startups, and consumer-facing products.

This product looks underneath the AI layer.

It asks:

> **What has to exist for the AI economy to function?**

That includes GPUs, optical networking, semiconductors, foundries, memory, advanced packaging, data centers, electricity, cooling, fiber, networking equipment, cloud infrastructure, model infrastructure, datasets, research laboratories, open-source projects, universities, chip equipment, manufacturing supply chains, capital providers, energy projects, robotics, industrial infrastructure, and emerging technologies that may become critical to AI.

The platform should function less like a static directory and more like a **living map of the AI industrial ecosystem**.

The most important architectural property is that the platform is **agent-native**.

Humans should be able to browse, search, compare, and explore the directory, while AI agents should be able to:

* discover entities
* research entities
* ingest information
* validate claims
* identify relationships
* detect changes
* update existing records
* attach evidence
* score confidence
* identify missing information
* generate summaries
* continuously monitor the ecosystem

The objective is to create a data layer that becomes increasingly valuable as it becomes increasingly comprehensive, connected, and current.

---

# 2. Product Vision

## Vision

Build the canonical open directory and knowledge graph of the infrastructure behind the AI era.

The product should answer questions such as:

> Who manufactures the components required to build AI data centers?

> Which companies produce the optical infrastructure required for AI clusters?

> Which research labs are advancing photonic computing?

> Which companies supply critical semiconductor manufacturing equipment?

> Which public companies benefit from AI infrastructure spending without being AI companies themselves?

> What companies are building nuclear, solar, gas, geothermal, or grid infrastructure to support AI electricity demand?

> Which open-source projects underpin AI infrastructure?

> Which companies depend on NVIDIA?

> Which companies compete with NVIDIA?

> Which companies sit several layers downstream from hyperscaler capital expenditure?

> Where are the bottlenecks in the AI supply chain?

> Which emerging technologies could become strategically important to AI?

The product should make these relationships explorable.

---

# 3. Core Thesis

## AI Is a Stack

The directory should model AI as a multi-layer industrial ecosystem.

A simplified conceptual stack:

**AI Applications**

↓

**AI Agents / Software**

↓

**Models**

↓

**Training & Inference Infrastructure**

↓

**Compute**

↓

**Semiconductors**

↓

**Memory**

↓

**Networking**

↓

**Optics**

↓

**Data Centers**

↓

**Power & Energy**

↓

**Industrial Supply Chain**

↓

**Capital / Policy / Research**

The directory should go beyond this simple stack and model the relationships between layers.

For example:

**AI model company**

→ purchases compute from

**cloud provider**

→ purchases GPUs from

**chip vendor**

→ relies on

**foundry**

→ relies on

**semiconductor equipment**

→ relies on

**specialized manufacturers**

→ requires

**electricity**

→ requires

**generation + transmission + grid infrastructure**

→ requires

**capital**

→ influenced by

**government policy and regulation**

The product's differentiated value is therefore not merely the directory.

It is the **relationship graph**.

---

# 4. Problem

Information about the AI ecosystem is fragmented across:

* company websites
* investor presentations
* SEC filings
* research papers
* GitHub repositories
* technical documentation
* government databases
* academic publications
* industry reports
* news
* corporate announcements
* patents
* procurement announcements
* job postings
* financial data
* regulatory filings
* social media
* developer communities

Existing directories usually suffer from one or more problems:

 1. They are static.
 2. They focus on startups or applications.
 3. They lack provenance.
 4. They do not model relationships.
 5. They become outdated quickly.
 6. They rely heavily on manual data entry.
 7. Their data is not machine-readable.
 8. They do not expose a robust API.
 9. They cannot continuously research themselves.
10. They do not distinguish facts from interpretation.

The AI Era Directory solves this by treating the directory as **a continuously researched dataset rather than a collection of pages.**

---

# 5. Product Principles

## 5.1 API First

Everything displayed on the website should originate from structured data accessible through APIs.

The UI is a view over the underlying knowledge graph.

---

## 5.2 Agent Native

Agents should be first-class users of the system.

The system should not simply allow humans to enter data.

It should allow agents to perform:

**Discover → Research → Extract → Validate → Propose → Review → Publish → Monitor**

---

## 5.3 Evidence First

Every important claim should have provenance.

A company should not simply have:

> “Company X manufactures optical transceivers.”

It should have:

> Claim<br>Source<br>Publication date<br>Retrieval date<br>Source type<br>Confidence<br>Agent that extracted it<br>Verification state

---

## 5.4 Fluid Data

Information should be expected to change.

Entities should have:

* current values
* historical values
* update timestamps
* change events
* source history

The system should preserve history rather than overwrite it blindly.

---

## 5.5 Structured Before Narrative

The canonical representation should be machine-readable.

Narrative summaries should be generated from structured data.

---

## 5.6 Open by Default

The architecture should support:

* public APIs
* downloadable datasets
* machine-readable pages
* JSON-LD
* feeds
* agent access
* external integrations

Potentially, portions of the dataset can become an open public knowledge layer.

---

# 6. Target Users

## Researchers

Researchers exploring:

* AI infrastructure
* supply chains
* technology trends
* industrial dependencies
* emerging technologies

## Investors

Users looking for:

* AI infrastructure exposure
* upstream beneficiaries
* supply-chain dependencies
* emerging sectors
* company comparisons

## Founders

Founders researching:

* competitors
* suppliers
* infrastructure
* partners
* emerging markets
* ecosystem opportunities

## AI Agents

Agents performing:

* research
* market intelligence
* monitoring
* competitive intelligence
* investment research
* technology scouting

## Journalists / Analysts

Users requiring:

* verified facts
* timelines
* company relationships
* source material
* ecosystem maps

## Developers

Developers consuming the data through:

* REST API
* GraphQL
* webhooks
* exports
* machine-readable pages

---

# 7. Taxonomy

The taxonomy should be extensible rather than fixed.

Initial categories:

## Compute

* GPUs
* CPUs
* TPUs
* AI accelerators
* inference chips
* training hardware
* edge compute
* neuromorphic computing

## Semiconductors

* chip designers
* foundries
* semiconductor equipment
* packaging
* testing
* lithography
* wafer manufacturing
* specialty materials

## Memory

* DRAM
* HBM
* NAND
* storage
* memory controllers

## Networking

* switches
* routers
* network processors
* Ethernet
* InfiniBand
* interconnect
* cabling

## Optical Infrastructure

* fiber optics
* optical transceivers
* lasers
* photonics
* optical switches
* optical components
* coherent optics

## Data Centers

* hyperscale data centers
* colocation
* data-center developers
* cooling
* liquid cooling
* HVAC
* power distribution
* backup generation

## Energy

* electricity generation
* renewable energy
* natural gas
* nuclear
* geothermal
* batteries
* energy storage
* transmission
* grid infrastructure

## Cloud

* hyperscalers
* GPU clouds
* inference clouds
* infrastructure providers
* managed AI infrastructure

## AI Software Infrastructure

* orchestration
* inference
* serving
* MLOps
* vector databases
* observability
* evaluation
* training infrastructure

## Data

* datasets
* data marketplaces
* synthetic data
* labeling
* data pipelines
* web-scale data
* proprietary datasets

## Research

* universities
* research labs
* institutes
* academic projects
* research papers
* benchmarks
* open research initiatives

## Robotics

* humanoids
* industrial robotics
* autonomous vehicles
* drones
* embodied AI
* robot hardware

## Manufacturing

* advanced manufacturing
* machine tools
* electronics manufacturing
* industrial automation
* precision components

## Capital

* venture capital
* private equity
* public markets
* government funding
* infrastructure financing

## Policy & Institutions

* governments
* regulators
* standards organizations
* industry associations
* public research programs

## Open Source

* GitHub projects
* model ecosystems
* developer tooling
* AI frameworks
* datasets
* protocols

## Emerging Technologies

A deliberately flexible category covering technologies that may become important to AI:

* photonic computing
* quantum computing
* silicon photonics
* advanced cooling
* new memory architectures
* alternative compute architectures
* novel power technologies
* advanced packaging
* optical interconnect
* edge intelligence

---

# 8. Entity Model

The system should use a generalized entity model.

## Entity

Every entity contains:

```
{
  "id": "ent_123",
  "type": "company",
  "name": "Example Corp",
  "aliases": [],
  "description": "",
  "website": "",
  "country": "",
  "founded": null,
  "status": "active",
  "categories": [],
  "tags": [],
  "sources": [],
  "relationships": [],
  "metrics": {},
  "last_verified_at": "",
  "confidence": 0.94
}
```

Entity types should include:

* company
* project
* research_lab
* university
* person
* product
* technology
* dataset
* paper
* GitHub_repository
* facility
* data_center
* energy_project
* semiconductor
* hardware_component
* investment
* fund
* government_program
* organization
* standard
* event

The model should permit future entity types without requiring architectural redesign.

---

# 9. Relationship Model

Relationships are a central part of the product.

Examples:

```
COMPANY → SUPPLIES → COMPANY

COMPANY → INVESTS_IN → PROJECT

COMPANY → ACQUIRED → COMPANY

COMPANY → PARTNERS_WITH → COMPANY

COMPANY → DEPENDS_ON → COMPANY

COMPANY → MANUFACTURES → PRODUCT

PRODUCT → USED_BY → COMPANY

COMPANY → OPERATES → DATA_CENTER

DATA_CENTER → CONSUMES → ENERGY_PROJECT

RESEARCH_LAB → DEVELOPED → TECHNOLOGY

TECHNOLOGY → ENABLES → AI_APPLICATION

COMPANY → COMPETES_WITH → COMPANY

COMPANY → FUNDED_BY → INVESTOR

PROJECT → USES → OPEN_SOURCE_PROJECT
```

Relationships should themselves become entities with provenance.

Example:

```
{
  "subject": "company_nvidia",
  "predicate": "SUPPLIES",
  "object": "company_openai",
  "confidence": 0.91,
  "sources": [],
  "valid_from": "",
  "valid_to": null
}
```

---

# 10. Source Model

Sources must be first-class objects.

```
{
  "id": "src_123",
  "type": "company_filing",
  "title": "",
  "url": "",
  "publisher": "",
  "published_at": "",
  "retrieved_at": "",
  "content_hash": "",
  "reliability": 0.95
}
```

Source types:

* company website
* SEC filing
* government document
* academic paper
* GitHub
* press release
* financial filing
* investor presentation
* technical documentation
* news article
* patent
* regulatory document
* social media
* conference presentation
* dataset

The source model enables the directory to become auditable.

---

# 11. Claims

A powerful abstraction should be a **Claim**.

Example:

> “Company X operates a 100MW data center.”

Instead of embedding this statement inside a company record, represent it as:

```
{
  "claim": "Company X operates a 100MW data center",
  "subject": "company_x",
  "predicate": "OPERATES",
  "object": "facility_x",
  "source": "source_x",
  "confidence": 0.97,
  "verified": true
}
```

This allows multiple sources to support or contradict the same claim.

The platform can therefore represent:

**Claim → Evidence → Confidence → History**

---

# 12. Agent Architecture

The most important feature of the system is an agent-driven research pipeline.

## Discovery Agent

Purpose:

Find new entities.

Sources:

* web search
* GitHub
* academic databases
* SEC
* government databases
* RSS
* company websites
* news
* patents
* research publications

Output:

```
Candidate Entity
```

---

## Research Agent

Purpose:

Investigate an entity.

Research questions might include:

* What does this company do?
* What products does it make?
* Who are its customers?
* Who supplies it?
* What technologies does it depend on?
* What markets does it serve?
* What facilities does it operate?
* What recent developments occurred?

Output:

```
Research Packet
```

---

## Extraction Agent

Converts research into structured data.

Input:

unstructured documents

Output:

```
{
  "entities": [],
  "relationships": [],
  "claims": [],
  "metrics": []
}
```

---

## Verification Agent

Checks:

* source quality
* conflicting claims
* duplicate entities
* stale information
* unsupported assertions
* hallucinations
* suspicious relationships

Output:

```
verified
needs_review
rejected
```

---

## Enrichment Agent

Adds:

* categories
* tags
* products
* competitors
* suppliers
* technologies
* geography
* financial metrics
* ecosystem relationships

---

## Monitoring Agent

Continuously monitors important entities.

Triggers:

* new funding
* acquisition
* new facility
* new partnership
* product launch
* earnings report
* capacity expansion
* leadership change
* major research publication
* regulatory change
* new GitHub releases

---

## Change Detection Agent

Compares new research to the existing record.

Example:

Previous:

> Planned 100MW facility.

New:

> Facility operational at 140MW.

The system produces:

```
CHANGE EVENT

capacity:
100MW → 140MW

source:
...

confidence:
0.96
```

---

# 13. Agent Ingestion Protocol

Agents should not directly mutate the canonical database.

Instead:

### Step 1

Agent submits research.

### Step 2

System validates schema.

### Step 3

System creates proposed entities/claims.

### Step 4

Deduplication system checks existing entities.

### Step 5

Verification evaluates sources.

### Step 6

High-confidence changes are automatically published.

### Step 7

Ambiguous changes enter a review queue.

This creates a safe architecture:

**Agents propose.<br>Evidence supports.<br>Validation decides.<br>The database publishes.**

---

# 14. API Requirements

The API should be a first-class product.

## REST

Example endpoints:

```
GET /api/v1/entities
GET /api/v1/entities/{id}
GET /api/v1/companies
GET /api/v1/projects
GET /api/v1/technologies
GET /api/v1/research
GET /api/v1/relationships
GET /api/v1/claims
GET /api/v1/sources
GET /api/v1/categories
GET /api/v1/search
```

---

## Search

```
GET /api/v1/search?q=optical+AI
```

---

## Relationship queries

```
GET /api/v1/entities/{id}/relationships
```

---

## Graph traversal

```
GET /api/v1/graph/{entity_id}?depth=3
```

This enables queries such as:

> Show all infrastructure dependencies of NVIDIA up to three layers deep.

---

## Agent ingestion API

```
POST /api/v1/ingestion/research
```

Example:

```
{
  "agent_id": "research-agent-42",
  "entity_hint": "Example Corp",
  "research_type": "company_deep_research",
  "sources": [],
  "findings": [],
  "claims": [],
  "relationships": []
}
```

---

## Change proposals

```
POST /api/v1/proposals
GET /api/v1/proposals/{id}
POST /api/v1/proposals/{id}/approve
POST /api/v1/proposals/{id}/reject
```

---

## Webhooks

Users and agents should be able to subscribe to events.

Example:

```
entity.created
entity.updated
claim.created
claim.changed
relationship.created
relationship.removed
source.added
research.completed
verification.completed
```

---

# 15. Machine-Readable Website

Every public entity page should expose:

### Human page

```
/company/nvidia
```

### JSON

```
/company/nvidia.json
```

### JSON-LD

```
/company/nvidia/ld.json
```

### API

```
/api/v1/entities/...
```

This makes the website discoverable by both humans and agents.

---

# 16. Search Experience

The primary user experience should feel like a research tool rather than a traditional directory.

Search:

> optical AI infrastructure

could return:

**Companies**

**Technologies**

**Research Labs**

**Products**

**Facilities**

**Projects**

**Relationships**

**Research**

**Recent Developments**

---

# 17. Entity Page

Every entity page should contain:

### Overview

Name, description, category, location, website.

### What They Do

Human-readable explanation.

### Why It Matters to AI

The key differentiator.

Example:

> “This company manufactures optical components used in high-bandwidth data-center networking.”

### AI Dependency Map

What this entity depends on.

### AI Impact Map

Who depends on it.

### Products

Relevant products.

### Customers / Partners

Known relationships.

### Competitors

Known competitors.

### Research

Associated research.

### Facilities

Known physical infrastructure.

### Timeline

Important events.

### Sources

Evidence behind claims.

### Data Confidence

Overall confidence score.

### Last Updated

Timestamp.

---

# 18. Ecosystem Maps

A core UX capability should be interactive ecosystem visualization.

Example:

## “How does an AI data center get built?”

The user sees:

**AI Cluster**

→ GPUs

→ networking

→ optics

→ switches

→ servers

→ cooling

→ power systems

→ electricity

→ generation

→ transmission

→ construction

→ financing

Each node can be explored.

---

# 19. AI Adjacency Score

The platform should eventually calculate an **AI Adjacency Score**.

This measures how strategically connected an entity is to the AI economy.

Potential variables:

* AI revenue exposure
* infrastructure dependency
* supply-chain criticality
* AI capital expenditure exposure
* technological relevance
* ecosystem centrality
* growth rate
* scarcity
* substitution difficulty

Example:

```
AI Adjacency Score
87/100
```

The score should always be explainable.

Never make it a black box.

---

# 20. Dependency / Criticality Analysis

The platform should eventually answer:

> What happens to the AI industry if this company disappears?

This creates a **Criticality Score**.

Potential factors:

* number of downstream dependencies
* availability of substitutes
* market concentration
* switching costs
* geographic concentration
* lead times
* technological uniqueness

This turns the directory into an infrastructure intelligence platform.

---

# 21. Data Freshness

Every entity should contain:

```
created_at
updated_at
last_researched_at
last_verified_at
next_research_at
```

Research frequency could vary by importance.

For example:

**Critical infrastructure:** daily

**Public company:** daily/weekly

**Research lab:** monthly

**Small project:** quarterly

**Historical entity:** low frequency

---

# 22. Confidence System

Every data point should have confidence.

Example:

```
Confidence: 96%

Evidence:
3 high-quality sources
1 company filing
2 independent publications
```

Confidence should consider:

* source quality
* source quantity
* source independence
* recency
* agreement between sources

---

# 23. Duplicate Detection

The system must recognize:

```
Applied Optoelectronics
Applied Optoelectronics Inc.
AAOI
Applied Opto-Electronics
```

as potentially the same entity.

Entity resolution should consider:

* names
* aliases
* domains
* stock tickers
* identifiers
* locations
* relationships

---

# 24. Temporal Data

The platform must preserve history.

Example:

```
Company capacity

2024: 20MW
2025: 50MW
2026: 140MW
```

Not:

```
capacity: 140MW
```

The system should answer:

> What did we know on January 1, 2025?

This is important for research, auditability, and historical analysis.

---

# 25. News and Events Layer

The platform should maintain an event stream.

Event examples:

```
Funding
Acquisition
IPO
Partnership
Product Launch
Facility Announcement
Facility Opening
Capacity Expansion
Research Publication
Patent
Regulatory Change
Executive Appointment
Production Increase
Production Shutdown
```

Agents continuously classify incoming information into these event types.

---

# 26. Research Queues

The system should maintain a queue of things that require research.

Examples:

```
NEW ENTITY
STALE ENTITY
LOW CONFIDENCE
CONFLICTING SOURCES
MISSING RELATIONSHIP
NEW EVENT
NEW TECHNOLOGY
UNVERIFIED CLAIM
```

Agents consume these queues.

This creates a self-improving system.

---

# 27. Human Review

Humans should not be required for every update.

Instead, create confidence tiers.

### Tier A

Automatically publish.

High confidence + strong evidence.

### Tier B

Publish with monitoring.

Moderate confidence.

### Tier C

Human review required.

Conflicting evidence, unusual claims, or sensitive information.

---

# 28. Admin / Research Console

Internal interface for:

* research queues
* proposals
* conflicts
* source review
* entity merging
* agent activity
* failed ingestion
* stale records
* low-confidence claims
* change history

---

# 29. Agent Observability

Every agent action should be traceable.

Example:

```
Agent:
ResearchAgent-17

Task:
Research optical infrastructure companies

Started:
2026-09-08 19:32

Sources discovered:
47

Sources accepted:
31

Entities proposed:
14

Relationships proposed:
38

Claims proposed:
73

Claims rejected:
6

Confidence:
91%
```

This creates operational transparency.

---

# 30. Technology Architecture

Recommended architecture:

```
                ┌──────────────────┐
                │      USERS       │
                └────────┬─────────┘
                         │
                   Web Application
                         │
                ┌────────▼─────────┐
                │      API         │
                └────────┬─────────┘
                         │
             ┌───────────▼───────────┐
             │   Knowledge Layer     │
             │                       │
             │ Entities              │
             │ Claims                │
             │ Relationships         │
             │ Sources               │
             │ Events                │
             └───────────┬───────────┘
                         │
                  Event / Queue Layer
                         │
       ┌─────────────────┼─────────────────┐
       │                 │                 │
 Research Agents   Verification      Monitoring
       │                 │                 │
       └─────────────────┼─────────────────┘
                         │
                    Web / APIs /
                 External Data Sources
```

---

# 31. Database

The architecture should support both relational and graph-oriented queries.

Recommended baseline:

**PostgreSQL**

Use structured relational tables for:

* entities
* claims
* sources
* events
* users
* agent runs
* ingestion jobs

Add graph capabilities through:

* PostgreSQL graph extensions / recursive queries
* or a dedicated graph database if graph workload becomes large

Do not introduce a graph database prematurely.

The source of truth should remain understandable and portable.

---

# 32. Search Infrastructure

Use a dedicated search layer capable of:

* full text
* semantic search
* faceted filtering
* autocomplete
* entity resolution

Potential implementation:

**OpenSearch / Elasticsearch / PostgreSQL FTS + vector search**

The architecture should permit hybrid search:

```
keyword relevance
+
semantic similarity
+
entity relationships
+
freshness
```

---

# 33. Event Architecture

Every meaningful mutation should generate an event.

Example:

```
entity.updated
claim.updated
source.ingested
research.completed
verification.completed
relationship.discovered
```

This allows downstream agents and applications to subscribe.

---

# 34. Security

Agent ingestion must use authenticated identities.

Each agent should have:

```
agent_id
api_key
permissions
rate_limits
audit_log
```

Permissions should distinguish:

```
read
research
propose
publish
admin
```

Agents should generally receive **propose** privileges rather than direct database write privileges.

---

# 35. Rate Limiting

API tiers:

### Public

Basic read access.

### Developer

Higher limits.

### Research

Higher-volume API.

### Agent

High-volume machine access.

### Enterprise

Custom limits and private data integrations.

---

# 36. MVP

The MVP should resist trying to catalogue “everything.”

Start with approximately:

**500–2,000 entities**

focused on the infrastructure of AI.

Initial verticals:

 1. Compute
 2. Semiconductors
 3. Memory
 4. Networking
 5. Optical infrastructure
 6. Data centers
 7. Energy
 8. AI infrastructure software
 9. Research labs
10. Open-source projects

MVP entity types:

* companies
* research labs
* projects
* technologies
* products
* facilities

MVP relationships:

* supplies
* uses
* depends_on
* competes_with
* partners_with
* owns
* operates
* develops
* manufactures

---

# 37. MVP Agent System

Launch with four agents:

### Discovery Agent

Finds new entities.

### Research Agent

Creates research packets.

### Extraction Agent

Converts research into structured claims.

### Verification Agent

Validates claims and sources.

Later:

**Monitoring Agent**

**Change Detection Agent**

**Enrichment Agent**

**Relationship Discovery Agent**

---

# 38. MVP Website

Homepage:

> **Everything that makes the AI era possible.**

Search bar.

Example:

> Search companies, technologies, infrastructure, research...

Then:

**Explore the AI Stack**

Compute<br>Semiconductors<br>Memory<br>Networking<br>Optics<br>Data Centers<br>Energy<br>Research<br>Robotics<br>Open Source

Followed by:

**Recent Developments**

**Most Connected Companies**

**Fastest Growing Categories**

**New Research**

**Newly Discovered Entities**

---

# 39. Key Product Metrics

The most important metrics should measure knowledge quality rather than page views.

## Coverage

Number of researched entities.

## Connectivity

Average relationships per entity.

## Freshness

Percentage of records researched within target period.

## Evidence Coverage

Percentage of claims supported by sources.

## Confidence

Average confidence score.

## Automation

Percentage of updates generated by agents.

## Human Review

Percentage of updates requiring humans.

## Discovery Rate

New relevant entities discovered per month.

## Relationship Discovery

New verified relationships per month.

---

# 40. North Star Metric

## Verified AI Infrastructure Knowledge

A composite metric representing:

**Entities × verified claims × relationships × freshness**

The goal is not to create the largest directory.

The goal is to create the **most useful continuously updated map of the AI ecosystem.**

---

# 41. Monetization

The public directory can remain broadly accessible while monetizing intelligence capabilities.

## API

Paid API access.

## Research Intelligence

Advanced ecosystem reports.

## Enterprise

Private research environments.

## Alerts

Custom monitoring:

> Alert me whenever optical networking companies announce new AI data-center contracts.

## Data Products

Downloadable datasets.

## Intelligence Feeds

Real-time event feeds.

## Custom Agents

Organizations deploy specialized research agents against the platform.

---

# 42. Long-Term Product

Eventually the platform becomes more than a directory.

It becomes an:

# AI Infrastructure Knowledge Graph

Users should be able to ask:

> “What companies are likely to benefit from a 3x increase in AI data-center power demand?”

The platform traverses:

**AI demand**

→ data centers

→ power demand

→ generation

→ transmission

→ cooling

→ electrical equipment

→ construction

→ financing

→ suppliers

and produces an evidence-backed ecosystem map.

Another query:

> “Find bottlenecks in AI optical networking.”

Another:

> “Which publicly traded companies are 2–4 layers upstream from hyperscaler AI capex?”

Another:

> “Show me research labs working on technologies that could replace electrical interconnects.”

This is where the platform becomes substantially more valuable than a directory.

---

# 43. Strategic Differentiation

The competitive moat should not be the website.

It should be the underlying dataset.

Over time the platform accumulates:

**Entities**

* 

**Relationships**

* 

**Claims**

* 

**Evidence**

* 

**Historical changes**

* 

**Agent research**

* 

**Human validation**

=

## A continuously evolving map of the AI economy.

The dataset becomes increasingly difficult to replicate because its value compounds through connections.

---

# 44. Initial Seed Philosophy

The first dataset should deliberately include companies that are **not traditionally considered AI companies**.

Examples include companies involved in:

* fiber
* optics
* power
* cooling
* semiconductor equipment
* memory
* electrical infrastructure
* construction
* materials
* manufacturing
* networking
* logistics
* energy

The core editorial principle is:

> **Do not ask whether a company is an AI company. Ask whether the AI era would be materially harder without it.**

That distinction defines the product.

---

# 45. Example Entity

```
{
  "id": "company_example",
  "type": "company",
  "name": "Example Optics",
  "ticker": "EXOP",
  "categories": [
    "optical_infrastructure",
    "networking",
    "ai_infrastructure"
  ],
  "description": "Manufacturer of optical connectivity infrastructure.",
  "ai_adjacency_score": 82,
  "relationships": [
    {
      "type": "SUPPLIES",
      "target": "company_example_hyperscaler",
      "confidence": 0.93
    }
  ],
  "claims": [
    {
      "statement": "Produces optical transceivers for high-speed data centers.",
      "confidence": 0.97,
      "sources": [
        "source_123"
      ]
    }
  ],
  "last_verified_at": "2026-09-08T00:00:00Z"
}
```

---

# 46. Example Agent Workflow

A monitoring agent finds an announcement:

> Company X announces a new 500MW data center campus.

The agent:

 1. Detects the announcement.
 2. Identifies Company X.
 3. Finds whether Company X already exists.
 4. Creates a candidate facility.
 5. Extracts the stated capacity.
 6. Identifies geography.
 7. Finds construction partners.
 8. Finds power suppliers.
 9. Finds financing information.
10. Creates relationships.
11. Attaches the announcement as evidence.
12. Compares with existing data.
13. Creates a change event.
14. Calculates confidence.
15. Publishes the update.

Within minutes, the directory has learned something new.

---

# 47. Product Evolution

## Phase 1

**Directory**

Structured entities + search.

## Phase 2

**Knowledge Graph**

Relationships + ecosystem maps.

## Phase 3

**Agent Research Platform**

Continuous automated research.

## Phase 4

**AI Infrastructure Intelligence**

Predictions, dependencies, bottlenecks, trends.

## Phase 5

**Open AI Economy Knowledge Layer**

API ecosystem + external agents + applications built on top of the data.

---

# 48. Final Product Statement

The product can ultimately be described as:

> **The directory of everything that makes AI possible.**

Or, more technically:

> **An API-native, continuously researched knowledge graph of the companies, technologies, infrastructure, research, capital, and systems powering the AI era.**

The key insight is that the product should not try to predict what AI will become.

It should systematically document **what must exist for AI to become what it is becoming.**

That is the foundation of the platform.

The strongest architectural decision here is to make **entities, relationships, claims, sources, events, and agent actions first-class data objects**. That turns this from “a website with a directory” into infrastructure that other agents can actually query, contribute to, monitor, and build on.