import type { RequestHandler } from "./$types";
import { json, redirect } from "@sveltejs/kit";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

// Schema.org mapping: every value is a REAL schema.org type (no invented
// "Technology"; labs are Organizations, not ResearchProjects).
const SCHEMA_TYPE: Record<string, string> = {
  company: "Organization",
  organization: "Organization",
  research_lab: "Organization",
  university: "CollegeOrUniversity",
  fund: "InvestmentFund",
  product: "Product",
  technology: "Product",
  semiconductor: "Product",
  hardware_component: "Product",
  dataset: "Dataset",
  paper: "ScholarlyArticle",
  facility: "Place",
  data_center: "Place",
  energy_project: "Place",
  project: "Project",
  event: "Event",
  person: "Person",
  government_program: "GovernmentService",
  investment: "InvestmentFund",
  standard: "DefinedTerm",
  github_repository: "SoftwareSourceCode",
};

export const GET: RequestHandler = async ({ params, fetch }) => {
  try {
    const slug = params.slug.toLowerCase().trim();
    const e = await apiGet<Entity>(`/api/v1/entities/${slug}`, fetch);
    if (e.type !== params.type) {
      throw redirect(301, `/${e.type}/${slug}/ld.json`);
    }
    const ld = {
      "@context": "https://schema.org",
      "@type": SCHEMA_TYPE[e.type] ?? "Thing",
      license: "https://creativecommons.org/licenses/by/4.0/",
      creditText: "Data: AintOnlyAI (https://aintonlyai.world), CC-BY-4.0",
      identifier: e.id,
      name: e.name,
      description: e.description,
      url: e.website || undefined,
      sameAs: e.website || undefined,
      foundingDate: e.founded ? String(e.founded) : undefined,
      additionalType: e.type,
      areaServed: e.country || undefined,
      keywords: (e.categories ?? []).join(", "),
      ...(e.ticker ? { tickerSymbol: e.ticker } : {}),
      ...(e.ai_adjacency_score != null
        ? {
            additionalProperty: {
              "@type": "PropertyValue",
              name: "ai_adjacency_score",
              value: e.ai_adjacency_score,
            },
          }
        : {}),
    };
    return json(ld);
  } catch (e) {
    if (e && typeof e === "object" && "status" in e && (e as any).status >= 300 && (e as any).status < 400) throw e;
    const msg = e instanceof Error ? e.message : "";
    if (/failed: 404\b/.test(msg)) {
      return json({ message: "Entity not found" }, { status: 404, headers: { "cache-control": "no-store" } });
    }
    return json({ message: "Upstream API error", detail: msg }, { status: 502, headers: { "cache-control": "no-store" } });
  }
};
