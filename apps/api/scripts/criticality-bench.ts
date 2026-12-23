import "dotenv/config";
import { asc } from "drizzle-orm";
import { performance } from "node:perf_hooks";
import { db } from "../src/db";
import { entities } from "../src/db/schema";
import { computeCriticality, impactSimulation, refreshCriticality } from "../src/lib/criticality";
import { researchTier } from "../src/lib/freshness";

type Cadence = { type?: string | null; ticker?: string | null; status?: string | null };

function takeValue(args: string[], i: number, flag: string): string {
  const value = args[i];
  if (value === undefined) throw new Error("missing value for " + flag);
  return value;
}

function parseI64(raw: string, flag: string): number | null {
  if (!/^-?[0-9]+$/.test(raw)) throw new Error("invalid value for " + flag + ": " + raw);
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new Error("invalid value for " + flag + ": " + raw);
  return value;
}

async function cmdDump(args: string[]): Promise<void> {
  let rounds = 1;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--rounds") {
      const raw = takeValue(args, i + 1, "--rounds");
      const n = parseI64(raw, "--rounds");
      if (n === null || n < 0) throw new Error("invalid value for --rounds: " + raw);
      rounds = n;
      i++;
    } else {
      throw new Error("unknown dump flag: " + args[i]);
    }
  }
  const ids = await db.select({ id: entities.id }).from(entities).orderBy(asc(entities.id));
  const started = performance.now();
  let rows: { id: string; criticality: unknown }[] = [];
  for (let round = 0; round < rounds; round++) {
    rows = [];
    for (const row of ids) {
      const criticality = await computeCriticality(row.id);
      if (criticality !== null) rows.push({ id: row.id, criticality });
    }
  }
  const ms = performance.now() - started;
  for (const row of rows) process.stdout.write(JSON.stringify(row) + "\n");
  process.stderr.write(
    "[ts] entities=" + ids.length + " rounds=" + rounds + " compute_ms=" + ms.toFixed(1) +
      " per_entity_ms=" + (ids.length * rounds > 0 ? (ms / (ids.length * rounds)).toFixed(3) : "0") + "\n",
  );
}

async function cmdRefresh(args: string[]): Promise<void> {
  let cap = 25;
  const ids: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--cap") {
      const raw = takeValue(args, i + 1, "--cap");
      const n = parseI64(raw, "--cap");
      if (n === null || n < 0) throw new Error("invalid value for --cap: " + raw);
      cap = n;
      i++;
    } else {
      ids.push(args[i]);
    }
  }
  const rows = await refreshCriticality(ids, cap);
  process.stdout.write(JSON.stringify(rows) + "\n");
}

async function cmdCompute(args: string[]): Promise<void> {
  if (args.length !== 1) throw new Error("usage: compute <id>");
  const result = await computeCriticality(args[0]);
  process.stdout.write(JSON.stringify(result) + "\n");
}

async function cmdImpact(args: string[]): Promise<void> {
  if (args.length !== 1) throw new Error("usage: impact <id>");
  const result = await impactSimulation(args[0]);
  process.stdout.write(JSON.stringify(result) + "\n");
}

function cmdFreshness(args: string[]): void {
  let score: number | null | undefined = undefined;
  const input: Cadence = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--type" || flag === "--ticker" || flag === "--status") {
      const value = takeValue(args, i + 1, flag);
      if (flag === "--type") input.type = value;
      if (flag === "--ticker") input.ticker = value;
      if (flag === "--status") input.status = value;
      i++;
    } else if (flag === "--score") {
      const raw = takeValue(args, i + 1, flag);
      score = parseI64(raw, flag);
      i++;
    } else {
      throw new Error("unknown freshness flag: " + flag);
    }
  }
  const tier = researchTier({ ...input, score });
  process.stdout.write(JSON.stringify(tier) + "\n");
}

type PoolLike = { end: () => Promise<void> };

async function closePool(): Promise<void> {
  const client = (db as unknown as { $client?: PoolLike }).$client;
  if (client) await client.end();
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (cmd === "dump") return await cmdDump(rest);
    if (cmd === "refresh") return await cmdRefresh(rest);
    if (cmd === "compute") return await cmdCompute(rest);
    if (cmd === "impact") return await cmdImpact(rest);
    if (cmd === "freshness") return cmdFreshness(rest);
    throw new Error("usage: criticality-bench.ts <compute|impact|dump|refresh|freshness> ...");
  } finally {
    await closePool();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write("criticality-bench: " + message + "\n");
  process.exitCode = 1;
});
