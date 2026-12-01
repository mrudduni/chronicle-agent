/**
 * Benchmarks on the demo history, with the real embedding model and, for the
 * live part, the real model and search API.
 *
 *   npm run bench              recall latency + 3 live re-check runs
 *   npm run bench -- 5         recall latency + 5 live runs
 *   npm run bench -- 0         recall latency only (no API calls for it)
 *
 * Part 1 times the stage before the model (dates + memory recall) on each of
 * the demo's suggested questions, checks it found the right conversation,
 * and counts model calls made during it (should be zero).
 *
 * Part 2 asks "Last Tuesday I asked you about Postgres hosting. Has any
 * pricing changed since then?" end to end, each run with a cold search cache,
 * and records searches, distinct sources, cited sources and timings.
 *
 * Results print as a table and are saved to data/bench-results.json.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { AgentEvent } from "../src/agent/events";
import { createApp } from "../src/app";
import { DEMO_USER, seedDemo } from "../src/demo/seed";
import { LocalEmbedder } from "../src/embed";
import { chatModel, createWorker } from "../src/llm/client";
import type { WorkerLlm } from "../src/llm/types";

const TZ = process.env.BENCH_TZ ?? "Asia/Kolkata";
const LOCALE = process.env.BENCH_LOCALE ?? "en-IN";
const DB = "data/bench.db";
const PRE_RUNS = 20;
const LIVE_RUNS = Number(process.argv[2] ?? 3);
const LIVE_QUESTION = "Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?";

/** Wraps the worker so calls made during the PRE stage can be counted. */
function countingWorker(inner: WorkerLlm) {
  const counter = { calls: 0 };
  const worker: WorkerLlm = {
    json: (schema, args) => {
      counter.calls++;
      return inner.json(schema, args);
    },
  };
  return { worker, counter };
}

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const at = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
  return { n: s.length, min: s[0]!, median: at(0.5), p95: at(0.95), max: s.at(-1)! };
};
const round = (n: number) => Math.round(n * 10) / 10;

async function main() {
  mkdirSync("data", { recursive: true });
  rmSync(DB, { force: true });
  const embedder = new LocalEmbedder();
  await embedder.warm();
  if (!embedder.ready()) throw new Error("Embedding model didn't load; run once with network access so it can download.");

  const { worker, counter } = countingWorker(createWorker());
  const app = createApp({ dbPath: DB, embedder, worker });
  const demo = await seedDemo(app, TZ, LOCALE);
  console.log("Building demo memory (claims, digests, topics, index)...");
  await app.derivation.queue.drain();
  const facts = (app.db.prepare("SELECT COUNT(*) AS n FROM claims WHERE user_id = ?").get(DEMO_USER) as { n: number }).n;

  // The expected conversation for each suggested question.
  const expect = (q: string) =>
    q.startsWith("On Monday") ? "CRM tools" : q.startsWith("Last Tuesday") ? "Compare Postgres" : q.startsWith("What did I ask you on") ? "email marketing" : null;

  // ---------------------------------------------------------- part 1: PRE
  const pre: number[] = [];
  const timeMs: number[] = [];
  const recallMs: number[] = [];
  let correct = 0;
  let checked = 0;
  counter.calls = 0;
  for (const q of demo.suggestions) {
    for (let i = 0; i < PRE_RUNS + 2; i++) {
      const prep = await app.agent.prepare({ userId: DEMO_USER, text: q, browserTz: TZ, locale: LOCALE });
      if (i < 2) continue; // warm-up runs aren't counted
      pre.push(prep.timings.preMs!);
      timeMs.push(prep.timings.timeMs!);
      recallMs.push(prep.timings.recallMs!);
      const want = expect(q);
      if (want) {
        checked++;
        if (prep.pack.turns.some((t) => t.question.includes(want))) correct++;
      }
    }
  }
  const preCalls = counter.calls;
  const part1 = {
    questions: demo.suggestions.length,
    runsPerQuestion: PRE_RUNS,
    preMs: stats(pre),
    timeMs: stats(timeMs),
    recallMs: stats(recallMs),
    modelCallsDuringPre: preCalls,
    recall: { correct, checked },
    factsInLedger: facts,
  };
  console.log("\nBefore the model (dates + recall), ms:", part1.preMs, "\n  dates:", part1.timeMs, "\n  recall:", part1.recallMs);
  console.log(`  model calls during this stage: ${preCalls}; found the right conversation in ${correct}/${checked} runs; ${facts} facts in the ledger`);

  // ---------------------------------------------------------- part 2: live
  const live: Array<Record<string, number | string>> = [];
  if (LIVE_RUNS > 0) {
    if (!chatModel) throw new Error("No model key set; run with 0 live runs or add a key.");
    for (let r = 0; r < LIVE_RUNS; r++) {
      // A fresh app per run gives a cold search cache, so every run really searches.
      const run = createApp({ dbPath: DB, embedder, worker });
      let searches = 0;
      let searchErrors = 0;
      let cited = 0;
      let error = "";
      let timings: Record<string, number> = {};
      const started = performance.now();
      const emit = (e: AgentEvent) => {
        if (e.type === "search" && e.state === "done") searches++;
        if (e.type === "search" && e.state === "error") searchErrors++;
        if (e.type === "sources") cited = e.sources.length;
        if (e.type === "done") timings = e.timings;
        if (e.type === "error") error = e.message;
      };
      await run.agent.run({ userId: DEMO_USER, text: LIVE_QUESTION, browserTz: TZ, locale: LOCALE }, emit, new AbortController().signal);
      const row = {
        run: r + 1,
        searches,
        searchErrors,
        distinctSources: timings.sourcesSeen ?? 0,
        citedSources: cited,
        rounds: timings.rounds ?? 0,
        preMs: timings.preMs ?? 0,
        firstTokenMs: timings.firstTokenMs ?? 0,
        totalMs: Math.round(performance.now() - started),
        error,
      };
      live.push(row);
      console.log(`\nlive run ${row.run}:`, row);
      await new Promise((r) => setTimeout(r, 4000)); // stay clear of free-tier rate limits
    }
  }
  const ok = live.filter((r) => !r.error);
  const part2 = ok.length
    ? {
        runs: live.length,
        completed: ok.length,
        searches: stats(ok.map((r) => r.searches as number)),
        distinctSources: stats(ok.map((r) => r.distinctSources as number)),
        citedSources: stats(ok.map((r) => r.citedSources as number)),
        firstTokenMs: stats(ok.map((r) => r.firstTokenMs as number)),
        totalMs: stats(ok.map((r) => r.totalMs as number)),
      }
    : { runs: live.length, completed: 0 };
  if (ok.length) console.log("\nLive re-check summary:", part2);

  const out = { at: new Date().toISOString(), model: chatModel?.model, part1, part2, live };
  writeFileSync("data/bench-results.json", JSON.stringify(out, null, 2));
  console.log("\nSaved data/bench-results.json");
  app.db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
