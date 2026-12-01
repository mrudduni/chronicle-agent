# Chronicle

A chat agent with web search that remembers what you talked about, and when, so you can come back days later and ask *"has any of that changed?"*

**Demo video:** [watch the walkthrough](https://drive.google.com/file/d/1NT6brtaqoP8uCRKTK7ohNGyAAy51NJ6A/view?usp=sharing)

The design and its trade-offs are in [DESIGN.md](DESIGN.md).

![How one turn works](web/public/architecture.svg)

## Run it

Requires Node 22.13 or newer (it uses the built-in `node:sqlite`).

```bash
cp .env.example .env        # then fill in the keys
npm install
npm run dev
```

Open http://localhost:5173. The API runs on :8787 and the UI proxies to it.

| Key | Needed | What for |
|---|---|---|
| `ANTHROPIC_API_KEY` | one of these two | Claude: chat on Opus 5.5, background memory jobs on Haiku 5.5 |
| `GEMINI_API_KEY` | one of these two | Gemini: chat on Gemini 3.6 Flash, memory jobs on Gemini 3.5 Flash-Lite (both have a free tier) |
| `TAVILY_API_KEY` | recommended | web search with publish-date filters; free tier, no card. Without it, Claude falls back to Anthropic's built-in search (no date filter) and Gemini runs without search |

If both model keys are set, Claude is used; set `LLM_PROVIDER=gemini` to override.

On first start, a ~34 MB embedding model downloads into `.cache/`. Until it's ready, memory search uses keywords only.

## Try these

**Fastest: demo data.** On the start screen, click **Try demo data**. It loads a few earlier conversations (a CRM shortlist on Monday, Postgres hosting on a Tuesday that "last Tuesday" could refer to, email tools about two weeks ago), dated relative to today and kept apart from your own memory. Then ask the suggested questions, such as *"Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?"* Prices in the demo are sample values, so the re-check finds real changes. **Reset** reloads it for today's dates; **Exit demo** goes back to your own data.

While it answers, the **Research** panel on the right shows how dates were read, what was recalled, and every search and page as it arrives. Click any citation to jump to the page it came from.

**Memory map** (in the sidebar) draws what the agent remembers on a timeline: things discussed above, the conversations they came from below, by day. Click a thing to see every fact stated about it, in date order with sources (so a price that changed between two conversations shows up as two entries), or click a conversation to open it. It's a read-only view built from queries over the claim ledger; there's no separate graph store.

Or build up your own history:

1. Ask *"Shortlist 5 CRM tools for a 20-person sales team, with current pricing."*
2. Start a **new chat** and ask *"What did I ask you today? Is your answer still correct?"*
3. Ask something about a day with no conversation: *"What did we discuss last Friday?"*

To test answers about the past without waiting days, freeze the clock in `.env` (`NOW=2026-11-11T10:00:00+05:30`), have a conversation, move `NOW` forward, restart, and ask about it. The UI shows a badge while the clock is frozen.

## Configuration

Nothing tunable is written into the code. Every value (models, endpoints, ports, limits, thresholds, timeouts, the start-screen examples) lives in [`config/defaults.json`](config/defaults.json), loaded and validated by `src/config.ts`. Three layers, later wins:

1. `config/defaults.json`: every setting with its default
2. `config/local.json`: optional overrides for your machine, same shape, only the keys you change (gitignored)
3. `.env`: secrets, plus shortcuts for the most-changed settings (see `.env.example`)

The demo conversations are data too: [`src/demo/demo-data.json`](src/demo/demo-data.json), with dates written relative to today.

## Tests and evals

```bash
npm test            # 58 unit tests: date rules, memory, recall, provider adapters, demo data. No keys or network needed.
npm run typecheck
npm run eval        # end-to-end scenarios with a real model + grader (needs keys, costs a few cents)
npm run bench       # latency of the pre-model stage, plus live re-check runs (npm run bench -- 0 for no API calls)
```

### Measured

`npm run bench` on the demo data (Gemini 3 Flash + Tavily, on a laptop):

| | Result |
|---|---|
| Dates + memory recall, before the model | median **22 ms**, p95 34 ms (80 runs) |
| Model calls in that stage | **0** |
| Right past conversation recalled | **60/60** |
| Live "has pricing changed since last Tuesday?" | **5/5** completed; **6 parallel searches**, **24-28 sources** read, 7-15 cited |
| Full answer time | median **13.8 s** (10.9-17.9 s); most of it is the model and search APIs |

The pre-model stage stays well under 100 ms; in live runs it can reach a few hundred ms while the previous answer's memory jobs are still running.

Test names carry edge-case IDs (`T2`, `R3`, `M5`, ...) that match the comments in the code.

## Reading the code

Start at `src/agent/orchestrator.ts`: it walks through one turn (PRE, LOOP, POST) and links to everything else.

```
src/
  agent/        orchestrator (one turn), model loop, prompt + context block, re-check plans
  demo/         the demo history and the code that loads it
  time/         clock, timezone handling, resolvers, ambiguity policy, adapters
  memory/
    store.ts    the append-only log (write side)
    derive/     background jobs: claim ledger, entities, digests, topics, indexing
    retrieve/   recall (read side): filter, hybrid rank, fallbacks, packing, rendering
  search/       provider interface, Tavily, Anthropic fallback, result formatting, cache
  llm/          the only place that talks to a model API: Claude and Gemini behind one interface
  jobs/         durable SQLite job queue
  embed/        local embeddings
  db/           SQLite + schema
  server/       HTTP + SSE (thin)
web/src/        React UI
test/           unit tests
eval/           end-to-end evals
```
