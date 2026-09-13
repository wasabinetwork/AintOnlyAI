import type { PageLoad } from "./$types";
import { apiGet } from "$lib/api";
import type { Entity } from "@aintonlyai/shared";

// The §18 narrative chain: how an AI data center gets built, as clickable
// steps. Each step shows live entity counts, top exemplars by connectivity,
// and the directional flow volume into the next step.
interface ChainStep {
  label: string;
  blurb: string;
  cats: string[];
}

const CHAIN: ChainStep[] = [
  { label: "AI Cluster", blurb: "Hyperscale campuses where training and inference run.", cats: ["data_centers"] },
  { label: "GPUs", blurb: "Accelerators that do the math.", cats: ["compute"] },
  { label: "Networking", blurb: "Fabrics stitching thousands of GPUs together.", cats: ["networking"] },
  { label: "Optics", blurb: "Fiber and transceivers carrying the bits.", cats: ["optics"] },
  { label: "Switches", blurb: "Packet switching inside and between racks.", cats: ["networking"] },
  { label: "Servers", blurb: "OEM systems housing GPUs, NICs, and memory.", cats: ["compute"] },
  { label: "Cooling", blurb: "Air, liquid, and immersion heat removal.", cats: ["data_centers", "cooling"] },
  { label: "Power Systems", blurb: "Distribution, backup, and on-site generation.", cats: ["energy"] },
  { label: "Electricity", blurb: "The megawatts themselves — contracted and delivered.", cats: ["energy"] },
  { label: "Generation", blurb: "Nuclear, gas, renewables feeding the grid.", cats: ["energy"] },
  { label: "Transmission", blurb: "Grid infrastructure moving power to site.", cats: ["energy"] },
  { label: "Construction", blurb: "EPC firms pouring concrete and steel.", cats: ["manufacturing", "construction"] },
  { label: "Financing", blurb: "Capital funding the build-out.", cats: ["capital"] },
];

export const load: PageLoad = async ({ fetch }) => {
  const [cats, flows] = await Promise.all([
    apiGet<{ results: { category: string; count: number }[] }>("/api/v1/browse/categories", fetch).catch(() => ({ results: [] })),
    apiGet<{ results: { from: string; to: string; count: number }[] }>("/api/v1/browse/layer-flows", fetch).catch(() => ({ results: [] })),
  ]);
  const countOf = (cs: string[]) =>
    cats.results.filter((c) => cs.includes(c.category)).reduce((a, c) => a + c.count, 0);
  const flowBetween = (a: string[], b: string[]) =>
    flows.results.filter((f) => a.includes(f.from) && b.includes(f.to)).reduce((x, f) => x + f.count, 0);
  const exemplars = await Promise.all(
    CHAIN.map(async (s) => {
      const per = await Promise.all(
        s.cats.map((c) =>
          apiGet<{ results: Entity[] }>(
            `/api/v1/entities?category=${encodeURIComponent(c)}&sort=connections&limit=3&hide_stubs=1`,
            fetch,
          )
            .then((r) => r.results)
            .catch(() => [] as Entity[]),
        ),
      );
      const seen = new Map<string, Entity>();
      for (const e of per.flat()) if (!seen.has(e.id)) seen.set(e.id, e);
      return [...seen.values()]
        .sort((a, b) => (b.ai_adjacency_score ?? 0) - (a.ai_adjacency_score ?? 0))
        .slice(0, 3);
    }),
  );
  return {
    steps: CHAIN.map((s, i) => ({
      ...s,
      count: countOf(s.cats),
      exemplars: exemplars[i],
      flowNext: i < CHAIN.length - 1 ? flowBetween(s.cats, CHAIN[i + 1].cats) : 0,
    })),
  };
};
