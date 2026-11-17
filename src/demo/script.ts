/**
 * The demo history, loaded from demo-data.json.
 *
 * The conversations themselves are data, not code: questions, answers,
 * searches and sources all live in the JSON file. Nothing in it is a fixed
 * date. Each conversation says *when* it happened relative to today:
 *
 *   { "daysAgo": 16 }                 sixteen days before today
 *   { "lastWeekday": 1 }              the most recent Monday before today
 *   { "phrase": "Last Tuesday ...",   a day that phrase can refer to, as read
 *     "pick": "last" }                by the real date resolver ("first" is
 *                                     the obvious reading, "last" the other)
 *
 * The phrase form is what makes the "which Tuesday?" moment work: on most
 * days "last Tuesday" has two readings, and the demo uses the less obvious
 * one, so asking about it shows memory picking the right day.
 *
 * In answers, "{date}" becomes that conversation's day ("3 Nov 2026"); in
 * suggestions, "{date:N}" becomes conversation N's day ("3 November").
 * Prices in the data are sample values; re-checking them is the point.
 */
import { readFileSync } from "node:fs";
import { DateTime } from "luxon";
import { z } from "zod";

const Source = z.object({ title: z.string(), url: z.string().url(), publishedAt: z.string().nullable(), content: z.string() });
const Turn = z.object({
  /** Local time of day the question was asked, "HH:mm". */
  time: z.string().regex(/^\d{2}:\d{2}$/),
  question: z.string(),
  answer: z.string(),
  searches: z.array(z.object({ query: z.string(), mode: z.enum(["page", "news"]), results: z.array(Source) })),
});
const When = z.union([
  z.object({ daysAgo: z.number().int().positive() }),
  z.object({ lastWeekday: z.number().int().min(1).max(7) }),
  z.object({ phrase: z.string(), pick: z.enum(["first", "last"]) }),
]);
const DemoData = z.object({
  /** Seconds after each question that its searches and its answer are stamped. */
  timing: z.object({ searchAfterSec: z.number().nonnegative(), answerAfterSec: z.number().nonnegative() }),
  conversations: z.array(z.object({ when: When, turns: z.array(Turn).min(1) })).min(1),
  suggestions: z.array(z.string()),
});
type DemoData = z.infer<typeof DemoData>;

export type DemoSource = z.infer<typeof Source>;

export interface DemoTurn {
  at: DateTime;
  question: string;
  /** Cites sources as [S1], [S2]... in the order they appear in `searches`. */
  answer: string;
  searches: Array<{ query: string; mode: "page" | "news"; results: DemoSource[] }>;
}

export interface DemoScript {
  timing: DemoData["timing"];
  threads: Array<{ turns: DemoTurn[] }>;
  /** Questions to try, worded for today's date. */
  suggestions: string[];
}

/** Returns the candidate days (YYYY-MM-DD, best first) a phrase can refer to today. */
export type PhraseResolver = (phrase: string) => Promise<string[]>;

let cached: DemoData | null = null;

export function loadDemoData(): DemoData {
  if (cached) return cached;
  const raw = JSON.parse(readFileSync(new URL("./demo-data.json", import.meta.url), "utf8"));
  const parsed = DemoData.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new Error(`demo-data.json is invalid at ${issue.path.join(".")}: ${issue.message}`);
  }
  cached = parsed.data;
  return cached;
}

/** The most recent given weekday strictly before `now` (1 = Monday ... 7 = Sunday). */
function lastWeekday(now: DateTime, weekday: number) {
  const back = (now.weekday - weekday + 7) % 7 || 7;
  return now.minus({ days: back }).startOf("day");
}

async function dayFor(when: z.infer<typeof When>, now: DateTime, resolve: PhraseResolver): Promise<DateTime> {
  if ("daysAgo" in when) return now.startOf("day").minus({ days: when.daysAgo });
  if ("lastWeekday" in when) return lastWeekday(now, when.lastWeekday);
  const days = await resolve(when.phrase);
  const iso = when.pick === "first" ? days[0] : days.at(-1);
  if (!iso) throw new Error(`demo-data.json: the date resolver found no day for "${when.phrase}"`);
  return DateTime.fromISO(iso, { zone: now.zone });
}

export async function buildDemoScript(now: DateTime, resolve: PhraseResolver, data: DemoData = loadDemoData()): Promise<DemoScript> {
  const days = await Promise.all(data.conversations.map((c) => dayFor(c.when, now, resolve)));

  const threads = data.conversations.map((conv, i) => {
    const day = days[i]!;
    const stamp = day.toFormat("d LLL yyyy");
    return {
      turns: conv.turns.map((t) => {
        const [hour, minute] = t.time.split(":").map(Number);
        return {
          at: day.set({ hour, minute }),
          question: t.question,
          answer: t.answer.replaceAll("{date}", stamp),
          searches: t.searches,
        };
      }),
    };
  });

  const suggestions = data.suggestions.map((s) => s.replace(/\{date:(\d+)\}/g, (_, n: string) => days[Number(n)]?.toFormat("d LLLL") ?? ""));
  return { timing: data.timing, threads, suggestions };
}
