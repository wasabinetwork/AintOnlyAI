// Research freshness cadence (spec §21). Deadlines vary by importance
// (calculated adjacency score) AND by entity kind:
//   critical infra (data_center/facility/energy_project, score≥60): daily
//   public companies (ticker present): at least weekly
//   research labs / universities: at least monthly
//   papers / events / inactive / historical: quarterly or less (low)
//   everything else: score tiers (≥60 weekly / ≥40 monthly / else quarterly)
export interface CadenceInput {
  type?: string | null;
  ticker?: string | null;
  status?: string | null;
}

const LOW_STATUS = ["inactive", "historical", "archived", "defunct"];
const INFRA_TYPES = ["data_center", "facility", "energy_project"];
const LAB_TYPES = ["research_lab", "university"];
const STATIC_TYPES = ["paper", "event"];

export function researchTier(reason: CadenceInput & { score: number | null | undefined }): {
  days: number;
  tier: string;
  reason: string;
} {
  const status = (reason.status ?? "active").toLowerCase();
  if (LOW_STATUS.includes(status)) return { days: 365, tier: "low", reason: `status=${status}` };
  if (reason.type && STATIC_TYPES.includes(reason.type))
    return { days: 180, tier: "static", reason: `type=${reason.type}` };
  const score = reason.score;
  let days = score == null ? 30 : score >= 60 ? 7 : score >= 40 ? 30 : 90;
  let tier = score == null ? "default" : score >= 60 ? "weekly" : score >= 40 ? "monthly" : "quarterly";
  let why = `score=${score ?? "null"}`;
  if (reason.type && INFRA_TYPES.includes(reason.type) && (score ?? 0) >= 60) {
    days = 1;
    tier = "daily";
    why += ` + critical-infra`;
  }
  if (reason.ticker) {
    if (days > 7) {
      days = 7;
      tier = "weekly";
    }
    why += " + public-company";
  }
  if (reason.type && LAB_TYPES.includes(reason.type) && days > 30) {
    days = 30;
    tier = "monthly";
    why += " + research-lab";
  }
  if (reason.type === "project" && days < 90 && (score ?? 0) < 40) {
    days = 90;
    tier = "quarterly";
    why += " + small-project";
  }
  return { days, tier, reason: why };
}

export function nextResearchDate(
  score: number | null | undefined,
  opts?: CadenceInput,
): Date {
  return new Date(Date.now() + researchTier({ score, ...opts }).days * 86400000);
}
