/**
 * Runtime configuration, read once at startup. No other file holds a
 * tunable value: models, endpoints, ports, limits, thresholds and timeouts
 * all come from here.
 *
 * Three layers, later ones win:
 *   1. config/defaults.json   every value, with its default (committed)
 *   2. config/local.json      optional per-machine overrides (gitignored)
 *   3. .env / environment     secrets, plus the settings people change most
 *
 * The merged result is validated with zod, so a typo fails loudly at boot
 * instead of halfway through a conversation.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

// Node 22+ can read .env files natively, so there's no need for dotenv.
if (existsSync(".env")) process.loadEnvFile(".env");

const configDir = fileURLToPath(new URL("../config/", import.meta.url));

const int = z.number().int().nonnegative();
const pos = z.number().int().positive();
const unit = z.number().min(0).max(1);
const effort = z.enum(["low", "medium", "high"]);

const Settings = z.object({
  server: z.object({
    apiPort: pos,
    uiPort: pos,
    dbPath: z.string().min(1),
    defaultUserId: z.string().min(1),
    demoUserId: z.string().min(1),
    sqliteBusyTimeoutMs: int,
  }),
  models: z.object({
    anthropic: z.object({ agent: z.string(), worker: z.string(), searchFallback: z.string(), keyName: z.string() }),
    gemini: z.object({ agent: z.string(), worker: z.string(), keyName: z.string() }),
    agentEffort: effort,
    fastMode: z.boolean(),
    maxOutputTokens: pos,
    anthropicBetas: z.array(z.string()),
    anthropicMaxRetries: int,
    anthropicWebSearchTool: z.string(),
    geminiApiVersion: z.string(),
    geminiRetry: z.object({ attempts: pos, initialDelaySec: z.number().nonnegative(), maxDelaySec: z.number().nonnegative() }),
  }),
  agent: z.object({ historyMessages: int, maxToolRounds: pos, threadTitleChars: pos, maxMessageChars: pos, threadViewMessages: pos }),
  search: z.object({
    tavilyEndpoint: z.string().url(),
    tavilyDepth: z.enum(["basic", "advanced"]),
    resultsPerQuery: pos,
    chunksPerSource: pos,
    maxDomains: pos,
    cacheTtlMinutes: z.number().nonnegative(),
    cacheMaxEntries: pos,
    maxCharsPerResult: pos,
    snippetChars: pos,
    fallbackMaxUses: pos,
    fallbackMaxTokens: pos,
  }),
  embeddings: z.object({ enabled: z.boolean(), model: z.string(), dtype: z.string(), cacheDir: z.string(), retryAfterMs: int }),
  memory: z.object({
    budgetChars: pos,
    answerChars: z.object({ list: pos, default: pos }),
    nearbyDays: int,
    visitGapMinutes: pos,
    vectorRelevant: unit,
    vectorStrong: unit,
    rrfK: pos,
    digestRankWeight: z.number().nonnegative(),
    keywordCandidates: pos,
    recentScanLimit: pos,
    maxQueryTerms: pos,
    turns: z.object({ light: pos, full: pos, list: pos, inSpanTopical: pos, nearby: pos }),
    rankOverfetch: pos,
    claimCharsEstimate: pos,
    notFoundTerms: pos,
    recheckRelevantMax: int,
    digestsMax: pos,
    digestsBrowse: pos,
    recentBrowse: pos,
    claimsPerTurn: pos,
    visitScanLimit: pos,
    topicsForTurn: pos,
    topicsBrowse: pos,
    indexTextChars: pos,
    vectorTextChars: pos,
    previewChars: pos,
  }),
  workers: z.object({
    defaultMaxTokens: pos,
    claims: z.object({ maxTokens: pos, knownEntities: pos, trivialQuestionChars: pos, trivialAnswerChars: pos }),
    digest: z.object({ maxTokens: pos, messageChars: pos }),
    topic: z.object({ maxTokens: pos, questionChars: pos, answerChars: pos, recentTopics: pos }),
    timeFallback: z.object({ maxTokens: pos, timeoutMs: pos }),
    knownEntityNames: pos,
  }),
  jobs: z.object({ maxAttempts: pos, retryBackoffMs: int, errorChars: pos }),
  ui: z.object({ examples: z.array(z.string()) }),
});
export type Settings = z.infer<typeof Settings>;

/** The settings people change most, settable from .env without touching JSON. */
const Env = z.object({
  ANTHROPIC_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  TAVILY_API_KEY: z.string().optional(),
  LLM_PROVIDER: z.enum(["anthropic", "gemini"]).optional(),
  AGENT_MODEL: z.string().optional(),
  WORKER_MODEL: z.string().optional(),
  AGENT_EFFORT: effort.optional(),
  FAST_MODE: z.enum(["true", "false"]).optional(),
  NOW: z.string().optional(),
  DB_PATH: z.string().optional(),
  // Not PORT: dev tools commonly set PORT for the UI server, and the API must not grab it.
  API_PORT: z.coerce.number().int().positive().optional(),
  UI_PORT: z.coerce.number().int().positive().optional(),
  EMBEDDINGS: z.enum(["on", "off"]).optional(),
  EMBEDDING_MODEL: z.string().optional(),
  MAX_TOOL_ROUNDS: z.coerce.number().int().positive().optional(),
  SEARCH_RESULTS: z.coerce.number().int().positive().optional(),
});

function readJson(file: string): Record<string, unknown> {
  const path = `${configDir}${file}`;
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`config/${file} is not valid JSON: ${(err as Error).message}`);
  }
}

/** Objects merge key by key; anything else (numbers, strings, arrays) is replaced. */
function merge(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (k.startsWith("$")) continue;
    const b = out[k];
    out[k] =
      v && typeof v === "object" && !Array.isArray(v) && b && typeof b === "object" && !Array.isArray(b)
        ? merge(b as Record<string, unknown>, v as Record<string, unknown>)
        : v;
  }
  return out;
}

const env = Env.parse(process.env);
const blank = (v?: string) => (v && v.trim() ? v.trim() : undefined);

const fromEnv: Record<string, unknown> = {
  server: { apiPort: env.API_PORT, uiPort: env.UI_PORT, dbPath: blank(env.DB_PATH) },
  models: { agentEffort: env.AGENT_EFFORT, fastMode: env.FAST_MODE && env.FAST_MODE === "true" },
  agent: { maxToolRounds: env.MAX_TOOL_ROUNDS },
  search: { resultsPerQuery: env.SEARCH_RESULTS },
  embeddings: { enabled: env.EMBEDDINGS && env.EMBEDDINGS === "on", model: blank(env.EMBEDDING_MODEL) },
};
// Unset env values mustn't overwrite the JSON layers with `undefined`.
const prune = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(o)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, v && typeof v === "object" && !Array.isArray(v) ? prune(v as Record<string, unknown>) : v]),
  );

const parsed = Settings.safeParse(merge(merge(readJson("defaults.json"), readJson("local.json")), prune(fromEnv)));
if (!parsed.success) {
  const issue = parsed.error.issues[0]!;
  throw new Error(`Invalid configuration at ${issue.path.join(".")}: ${issue.message}`);
}
const s = parsed.data;

const anthropicKey = blank(env.ANTHROPIC_API_KEY);
const geminiKey = blank(env.GEMINI_API_KEY);
// An explicit choice wins; otherwise use whichever key is present, Claude first.
const provider = env.LLM_PROVIDER ?? (anthropicKey ? "anthropic" : geminiKey ? "gemini" : "anthropic");

export const config = {
  ...s,

  provider,
  /** The env variable the chosen provider needs, for messages to the user. */
  keyName: s.models[provider].keyName,
  anthropicKey,
  geminiKey,
  tavilyKey: blank(env.TAVILY_API_KEY),
  agentModel: blank(env.AGENT_MODEL) ?? s.models[provider].agent,
  workerModel: blank(env.WORKER_MODEL) ?? s.models[provider].worker,
  agentEffort: s.models.agentEffort,
  fastMode: s.models.fastMode,
  frozenNow: blank(env.NOW),

  // Short names for the values used all over the place.
  dbPath: s.server.dbPath,
  port: s.server.apiPort,
  /** Single local user by default: the memory belongs to the person at this machine, so clearing browser storage doesn't wipe it. */
  defaultUserId: s.server.defaultUserId,
  historyMessages: s.agent.historyMessages,
  maxToolRounds: s.agent.maxToolRounds,
  memoryBudgetChars: s.memory.budgetChars,
  searchCacheTtlMs: s.search.cacheTtlMinutes * 60_000,
} as const;

export type Config = typeof config;
