# AI scenario generation: how we tuned the prompt

How we tested and tuned the prompt that writes test scenarios (#34), on one local model (Ollama) and nine hosted models (OpenRouter),
so you can compare models and repeat the eval yourself.

- Raw results: `runs/*.json.gz` (one file per run; `gunzip -k` to read). `runs/spend.json` is the OpenRouter spend total.
- Rerun: `pnpm ai:eval` (dev only, see `apps/extension/scripts/ai-eval.mjs`). Hosted runs read the key from `OPENROUTER_API_KEY`.
- Date: 2026-12-09. Model names and prices are as of that day.

## Summary
- Local **qwen3:30b-a3b (Ollama) went from 70% to 96% kept** (144 slots, all kinds incl. streams), calls 166 -> 115, 881 s -> 680 s
  (~5 s per kept scenario), duplicates 95/101 -> 134/138 distinct.
- What moved it, in order of effect: (1) a payload bug: SSE stream steps showed the event envelope instead of the `data` fields -> stream
  0% on SSE; (2) retry hints that say *how* to fix each rule (one fixed sentence per rule id), a retry seed per call (Ollama repeated the
  same failed answer byte for byte), and naming the unmeant problem when a "broken on purpose" scenario has two; (3) prompt rules that stop
  the model from copying the data block ("body": "object"), say every body has every field, and pin `marked`; (4) goodBadGood "same
  success again"; (5) bounded edge values ("large numbers like 2147483647": long digit runs tripped Ollama's token-repeat abort and
  killed whole runs); (6) `num_predict` cap in the Ollama adapter (a call looped for 13+ minutes).
- Granularity (batch / per kind / per slot): same wall time on Ollama thanks to the prompt cache, but per-slot and per-kind write more
  duplicates and per-slot guesses enums worse. **Batch stays the default** for all providers; the option lives in core.
- Hosted (9 models, $2.67 spent of $5): claude-haiku-5.5 93% at $0.00043/kept, gemini-2.5-flash-lite 90% at $0.00014/kept, sonnet-5.5
  92% at $0.0073/kept. Local qwen3 is as good as all of them on this eval. The remaining drops are almost all one hidden enum (`role`).
- Open: enum values are not sent (spec #34 out of scope) -> the one systematic loss for every model; non-stream kinds on stream-only
  endpoints are ill-defined (a plain JSON 200 on an SSE endpoint); qwen3 still marks some error/stream scenarios broken.

## Method

- Script: `apps/extension/scripts/ai-eval.mjs`, `pnpm ai:eval` (root). Dev only: not in CI, no test imports it. Loads the TS sources
  through Vite's SSR loader (`vitest/node` `createViteServer`, no new dependency; needs `.wxt/tsconfig.json`, i.e. `pnpm typecheck` once).
- It runs the real `runScenarios` (core) through the real adapter (`makeAdapters({ fetch })`) for every endpoint of
  `shared/ai/fixtures/scenarios/endpoints.json` (users, feed SSE, events NDJSON) x every kind `kindAvailable` gives it,
  `count` slots per case (3), plus with `--mix` one run per endpoint with all its kinds (one slot each). Payload = `standInPayload(endpoint).text`.
- A metering `fetch` wraps the adapter's fetch: latency per call, tokens (Ollama `prompt_eval_count` / `eval_count`; OpenRouter `usage`),
  cost (OpenRouter `usage.cost`; request body gets `usage: {include: true}`, eval only), else pricing from `/api/v1/models`.
  `--ollama-options` merges into Ollama `options` (experiments only).
- Per case: kept / dropped (field/rule), failures per try, calls, retries (= calls - 1), tries per kept scenario, replies. Saved as JSON in `runs/`.
- Quality (rough, plus reading names): `distinct/kept` = distinct cue bodies among kept; "missing really missing/empty" = a kept `missing`
  on a status with a schema whose body lacks a schema field or has it empty; "error is 4xx/5xx".
- Ollama in-token counts are the uncached part only (Ollama reuses the prompt prefix between calls), so they understate.
- OpenRouter key only via `OPENROUTER_API_KEY="$(cat ~/.config/stubstage/openrouter.key)"`; never printed; saved output scrubbed.
  `runs/spend.json` keeps the running total; the script refuses to start at >= $4.80 (`AI_EVAL_SPEND_STOP`; cap raised from $1 to $2 to $5 during the task).

## Runs

### R0 baseline (code as merged in m4-all), Ollama qwen3:30b-a3b, count 3, 2 runs, `--mix`
File: `runs/baseline-ollama-qwen3_30b-a3b-2026-12-09T13-19-59-531Z.json`

| kind | kept | kept % | drops (field/rule) | calls | retries | tries/kept | in tok | out tok | s | $ | distinct/kept |
|---|---|---|---|---|---|---|---|---|---|---|---|
| normal | 17/18 | 94 | role/enum 1 | 13 | 7 | 1.29 | 6180 | 3837 | 84 | 0 | 17/17 |
| missing | 11/18 | 61 | data/other 1, id/required 1, email/required 1, event/other 1, status/other 3 | 27 | 21 | 1.64 | 13485 | 5449 | 121 | 0 | 11/11 |
| edge | 10/18 | 56 | role/enum 1, callError:provider 2, cues/other 2, body/other 1, name/minLength 2 | 24 | 18 | 1.40 | 11631 | 4924 | 112 | 0 | 10/10 |
| error | 12/12 | 100 | - | 11 | 7 | 1.58 | 5501 | 2367 | 52 | 0 | 8/12 |
| slow | 10/18 | 56 | role/null 1, role/enum 1, body/other 6 | 29 | 23 | 1.70 | 14540 | 5915 | 129 | 0 | 9/10 |
| goodBadGood | 6/12 | 50 | role/enum 4, marked/other 2 | 19 | 15 | 1.50 | 9794 | 6747 | 144 | 0 | 6/6 |
| stream | 6/12 | 50 | steps[0].word/required 6 | 21 | 17 | 1.83 | 11111 | 3793 | 82 | 0 | 5/6 |
| mix | 29/36 | 81 | data/other 2, steps[0].word/required 2, name/required 1, role/enum 2 | 22 | 16 | 1.07 | 12013 | 7349 | 158 | 0 | 29/29 |
| TOTAL | 101/144 | 70 | role/enum 9, steps[0].word/required 8, body/other 7, data/other 3, status/other 3, callError 2, ... | 166 | 124 | 1.40 | 84255 | 40381 | 881 | 0 | 95/101 |

missing really missing/empty (users only): 5/5 of the users ones · error is 4xx/5xx: 16/16 · call errors: 1 (Ollama mid-stream error, 4.8 s in)

What the replies showed (read in the JSON):
1. **SSE stream never passes** (`steps[0].word/required` every time): the payload (#33) showed the SSE *event* fields (`data: string, event: string`),
   while the step text is checked as the event's `data` (`contentSchema`: `word`, `n`). The model cannot know `word`. A payload bug, not the model.
2. **Bodies copy the data block**: `"body": "object"` (the type word from the payload) as the body text -> `body/other`; non-stream kinds on
   stream endpoints (feed, events) fill steps/streamStatus too, or put the 429 in `missing`/`slow`.
3. **Retries repeat themselves**: 8 cases had a retry answer byte-identical to the try before: every call had the same seed, Ollama samples
   deterministically per seed, and the retry prompt was the same for the same failure.
4. **Retry text does not say how to fix**: after `{"field":"name","rule":"required"}` on `missing` the model re-sent the same body; after
   "marked broken but nothing broken" (`data/other`, `event/other`, `message/other`) it got the generic `mark` failure.
5. **Broken + a second problem gets the wrong failure**: `missing` marked `id/required` with `role: "user"` (enum) failed with the *first*
   problem, `id/required` - the one it meant - so the retry "fixed" the wrong thing.
6. **Enums**: `role` is `admin|member`; values are never sent (spec #34 out of scope). qwen3 guesses `user` about half the time. Dominant
   remaining drop for users kinds with several bodies (goodBadGood has two role values per scenario).
7. qwen3 sometimes answers fewer scenarios than slots (1 of 3); the missing slots then need retries.
8. Body JSON text sometimes has trailing junk inside the string (`...} \"}]}, {`): grammar-constrained decoding of JSON-in-a-string.

### Probe runs (users only, not kept as candidates)
- cand1 (prompt rules + hints, plus "a text field that looks like a fixed set of values gets a short, common lowercase word"): made it worse:
  `role: "user"` nearly always (users normal 1/3, slow 0/3, goodBadGood 0/3). Line removed. Stopped mid-run.
- "Each scenario tests a different situation" made qwen3 put a 404 into a `normal` slot; changed to "Scenarios of the same kind test different situations".

### R1 cand2, Ollama qwen3:30b-a3b, count 3, 2 runs, `--mix`
File: `runs/cand2-ollama-qwen3_30b-a3b-2026-12-09T13-43-29-562Z.json`

Changes vs baseline (all provider-neutral, in core):
- **Payload (#33 `ai-payload.ts`)**: an SSE stream step shows the fields of the event's `data` (`contentSchema`, else the `data` schema),
  the same thing the check reads; NDJSON and WebSocket as before. Only names and types, no values (privacy rules unchanged).
- **Prompt**: one line saying what the data block holds (statuses, fields, JSON types, never values); "each body is JSON text with every field
  shown for its status"; responses go in `cues`, only `stream` uses `steps`/`streamStatus`; every non-stream kind answers with plain responses
  even when the 2xx streams; `normal`/`slow` "every field"; `missing` "when you leave a field out, mark broken ... required"; `edge` "keep every
  field"; stream "2 to 5 messages ... fields shown for the stream's steps"; slot line says how many in all; "scenarios of the same kind test different situations".
- **Retry**: one fixed hint sentence after the failure block, picked by rule id or shape reason (never by the field, never a value):
  how to fix `required`, `status`, `type`, `enum`, other value rules, `marked`, `notBroken`, `cues`, `body`, `delay`, `steps`... "This is try N of 3."
- **Retry seed**: first call sends the pack seed; retry k sends seed + k (mod 2^31). Pack seed unchanged (provenance).
- **Check**: broken-on-purpose with more than one problem now fails with a problem that was *not* the named one; a scenario marked broken
  that breaks nothing gets its own reason `notBroken` ("the scenario is marked broken, but the field it names breaks no rule").

| kind | kept | kept % | drops (field/rule) | calls | retries | tries/kept | in tok | out tok | s | $ | distinct/kept |
|---|---|---|---|---|---|---|---|---|---|---|---|
| normal | 18/18 | 100 | - | 12 | 6 | 1.33 | 7690 | 3169 | 68 | 0 | 16/18 |
| missing | 15/18 | 83 | role/required 1, status/other 2 | 20 | 14 | 1.53 | 13723 | 3929 | 86 | 0 | 15/15 |
| edge | 17/18 | 94 | name/minLength 1 | 13 | 7 | 1.29 | 8590 | 3539 | 75 | 0 | 16/17 |
| error | 12/12 | 100 | - | 10 | 6 | 1.50 | 6672 | 2137 | 46 | 0 | 9/12 |
| slow | 18/18 | 100 | - | 14 | 8 | 1.44 | 9251 | 3760 | 80 | 0 | 15/18 |
| goodBadGood | 6/12 | 50 | role/enum 6 | 16 | 12 | 1.00 | 11186 | 5475 | 114 | 0 | 6/6 |
| stream | 11/12 | 92 | steps[1].value/type 1 | 13 | 9 | 1.64 | 9006 | 2233 | 50 | 0 | 11/11 |
| mix | 33/36 | 92 | role/enum 2, body/other 1 | 19 | 13 | 1.21 | 14163 | 7558 | 161 | 0 | 33/33 |
| TOTAL | 130/144 | 90 | role/enum 8, status/other 2, role/required 1, name/minLength 1, body/other 1, steps[1].value/type 1 | 117 | 75 | 1.36 | 80281 | 31800 | 681 | 0 | 121/130 |

missing really missing/empty: 7/7 · error is 4xx/5xx: 16/16 · call errors: 0

Kept 70% -> 90%, calls 166 -> 117, time 881 s -> 681 s. Stream 50% -> 92% (SSE now passes).
Left: goodBadGood always writes `role: "admin"` in one success and `"user"` in the other (variety), so the enum fails one of them every time.
`missing` on the stream endpoints (no schema for a plain 200) invents a field (`status`) and marks it broken. `error` still sometimes marked broken.

### R2 cand3, Ollama qwen3:30b-a3b, count 3, 2 runs, `--mix`
File: `runs/cand3-ollama-qwen3_30b-a3b-2026-12-09T13-55-21-129Z.json`

Changes vs cand2: goodBadGood "then the same success again (same status and body)"; one marked line "always valid for normal, error, slow,
goodBadGood and stream" instead of per-kind "Marked valid."

| kind | kept | kept % | drops (field/rule) | calls | retries | tries/kept | in tok | out tok | s | $ | distinct/kept |
|---|---|---|---|---|---|---|---|---|---|---|---|
| normal | 18/18 | 100 | - | 12 | 6 | 1.33 | 7894 | 3312 | 71 | 0 | 14/18 |
| missing | 18/18 | 100 | - | 29 | 23 | 2.28 | 20570 | 5064 | 113 | 0 | 15/18 |
| edge | 14/18 | 78 | role/enum 1, callError:provider 3 | 10 | 4 | 1.14 | 6045 | 2540 | 62 | 0 | 14/14 |
| error | 11/12 | 92 | marked/other 1 | 12 | 8 | 1.55 | 8235 | 2335 | 53 | 0 | 7/11 |
| slow | 17/18 | 94 | role/enum 1 | 16 | 10 | 1.47 | 10847 | 3977 | 85 | 0 | 13/17 |
| goodBadGood | 11/12 | 92 | role/enum 1 | 9 | 5 | 1.27 | 6273 | 3819 | 81 | 0 | 10/11 |
| stream | 12/12 | 100 | - | 14 | 10 | 1.83 | 10076 | 3602 | 81 | 0 | 12/12 |
| mix | 36/36 | 100 | - | 14 | 8 | 1.22 | 10874 | 5954 | 130 | 0 | 36/36 |
| TOTAL | 137/144 | 95 | role/enum 3, marked/other 1, callError:provider 3 | 116 | 74 | 1.48 | 80814 | 30603 | 676 | 0 | 121/137 |

missing really missing/empty: 7/8 · error is 4xx/5xx: 15/15 · call errors: 1

goodBadGood 50% -> 92%. The call error: Ollama `prediction aborted, token repeat limit reached` on feed edge (the model wrote "very long
text" as one repeated character); an AI error ends the run (AC-12), so all 3 slots were lost.
Retries still high: with 3 slots of one kind qwen3 varies them by *breaking* something ("Missing message field", "Stream with invalid value")
and marks error/stream scenarios broken -> `marked` retry; `missing` on a plain 200 at a stream status (no body schema) is marked broken -> `notBroken` retry.

### R3 cand4, Ollama qwen3:30b-a3b, count 3, 2 runs, `--mix`
File: `runs/cand4-ollama-qwen3_30b-a3b-2026-12-09T14-07-11-508Z.json`

Changes vs cand3: same-kind scenarios vary "through different values (an error may also use another listed error status); only missing and
edge may break a rule"; `missing` "a plain body at a status that streams is never broken"; edge long text "real words, never one character repeated".

| kind | kept | kept % | drops (field/rule) | calls | retries | tries/kept | in tok | out tok | s | $ | distinct/kept |
|---|---|---|---|---|---|---|---|---|---|---|---|
| normal | 18/18 | 100 | - | 11 | 5 | 1.28 | 7416 | 3227 | 75 | 0 | 14/18 |
| missing | 15/18 | 83 | role/null 1, status/other 2 | 24 | 18 | 1.80 | 18155 | 4360 | 107 | 0 | 13/15 |
| edge | 14/18 | 78 | role/enum 2, callError:provider 2 | 12 | 6 | 1.00 | 6945 | 3425 | 87 | 0 | 14/14 |
| error | 12/12 | 100 | - | 8 | 4 | 1.33 | 5566 | 1973 | 45 | 0 | 11/12 |
| slow | 17/18 | 94 | role/enum 1 | 13 | 7 | 1.29 | 9086 | 3569 | 80 | 0 | 15/17 |
| goodBadGood | 12/12 | 100 | - | 10 | 6 | 1.50 | 7243 | 3989 | 86 | 0 | 12/12 |
| stream | 12/12 | 100 | - | 15 | 11 | 1.92 | 11143 | 3889 | 87 | 0 | 11/12 |
| mix | 36/36 | 100 | - | 21 | 15 | 1.42 | 16817 | 7664 | 176 | 0 | 36/36 |
| TOTAL | 136/144 | 94 | role/enum 3, callError:provider 2, role/null 1, status/other 2 | 114 | 72 | 1.43 | 82371 | 32096 | 744 | 0 | 126/136 |

missing really missing/empty: 6/7 · error is 4xx/5xx: 16/16 · call errors: 2

Same as cand3 within run-to-run variance (95% vs 94%). qwen3 still marks `missing`/stream answers broken when varying 3 slots of one kind;
the retry hint fixes them at try 2 (no drops from it), so the cost is calls, not kept scenarios. Two more `token repeat limit reached`
call errors, both on `edge`: likely "very large numbers" (qwen tokenizes digits one by one, so 99999999999999999999 is one token repeated).
Kept the wording (harmless, a bit fewer error/missing marks).

### R4 cand5, Ollama qwen3:30b-a3b, count 3, 2 runs, `--mix`
File: `runs/cand5-ollama-qwen3_30b-a3b-2026-12-09T14-19-54-580Z.json`

Change vs cand4: edge values bounded: "long text (a few sentences) ... large numbers (like 2147483647)".

| kind | kept | kept % | drops (field/rule) | calls | retries | tries/kept | in tok | out tok | s | $ | distinct/kept |
|---|---|---|---|---|---|---|---|---|---|---|---|
| normal | 18/18 | 100 | - | 10 | 4 | 1.22 | 6694 | 3098 | 67 | 0 | 16/18 |
| missing | 16/18 | 89 | role/enum 2 | 25 | 19 | 1.94 | 18837 | 4678 | 106 | 0 | 14/16 |
| edge | 18/18 | 100 | - | 11 | 5 | 1.28 | 7777 | 3209 | 69 | 0 | 18/18 |
| error | 10/12 | 83 | marked/other 2 | 11 | 7 | 1.30 | 7773 | 2417 | 53 | 0 | 9/10 |
| slow | 17/18 | 94 | role/enum 1 | 15 | 9 | 1.41 | 10445 | 3888 | 84 | 0 | 13/17 |
| goodBadGood | 11/12 | 92 | role/enum 1 | 12 | 8 | 1.55 | 8744 | 4359 | 94 | 0 | 10/11 |
| stream | 11/12 | 92 | marked/other 1 | 13 | 9 | 1.64 | 9528 | 3135 | 69 | 0 | 11/11 |
| mix | 35/36 | 97 | role/enum 1 | 19 | 13 | 1.31 | 15364 | 7347 | 160 | 0 | 35/35 |
| TOTAL | 136/144 | 94 | role/enum 5, marked/other 3 | 116 | 74 | 1.43 | 85162 | 32131 | 702 | 0 | 126/136 |

missing really missing/empty: 5/6 · error is 4xx/5xx: 14/14 · call errors: 0

No call errors any more (edge 100%). Every remaining drop is either the hidden enum (`role`) or an error/stream scenario qwen3 insists on
marking broken three times.

### R5 cand5 + Ollama `temperature: 0.3` (eval option only), count 3, 2 runs, `--mix`
File: `runs/cand5-t03-ollama-qwen3_30b-a3b-2026-12-09T14-31-50-835Z.json`

| kind | kept | kept % | drops (field/rule) | calls | retries | tries/kept | in tok | out tok | s | $ | distinct/kept |
|---|---|---|---|---|---|---|---|---|---|---|---|
| normal | 18/18 | 100 | - | 11 | 5 | 1.28 | 7416 | 3308 | 74 | 0 | 14/18 |
| missing | 17/18 | 94 | status/other 1 | 24 | 18 | 1.94 | 18262 | 4568 | 110 | 0 | 15/17 |
| edge | 18/18 | 100 | - | 14 | 8 | 1.44 | 9974 | 3906 | 91 | 0 | 18/18 |
| error | 10/12 | 83 | marked/other 2 | 11 | 7 | 1.30 | 7795 | 2325 | 56 | 0 | 10/10 |
| slow | 16/18 | 89 | role/enum 2 | 14 | 8 | 1.25 | 9828 | 3735 | 87 | 0 | 15/16 |
| goodBadGood | 12/12 | 100 | - | 9 | 5 | 1.42 | 6475 | 4002 | 88 | 0 | 11/12 |
| stream | 12/12 | 100 | - | 14 | 10 | 1.83 | 10268 | 3210 | 75 | 0 | 12/12 |
| mix | 36/36 | 100 | - | 13 | 7 | 1.19 | 10728 | 6297 | 143 | 0 | 36/36 |
| TOTAL | 139/144 | 97 | role/enum 2, marked/other 2, status/other 1 | 110 | 68 | 1.42 | 80746 | 31351 | 725 | 0 | 131/139 |

97% vs 94% at the model default (0.6): 3 slots out of 144, within the run-to-run spread seen (cand3 95, cand4 94, cand5 94).
Not moved into the adapter: no clear win, and the model's own default is what users of other Ollama clients get. `think: false` was
already set by the adapter (qwen3 thinking never ran in any eval).

Quality read of cand5 (names): fine for first tries ("User not found", "Slow response with maximum delay", "Missing word field").
After retries names drift to the fix ("User with valid role", "User with valid role (2)"); on the events/feed endpoints some names say
"User ..." (the prompt's example). -> R6 wording.

### R6 naming wording (stopped half way, superseded)
Change: names "like "User without name" on a user endpoint (name what this endpoint returns)"; retry "its name still says what situation
it tests, not what was fixed". Run `final-*` stopped after run 1 + 2 cases to free Ollama for the granularity comparison (below), which
runs the same wording. It saw one more `token repeat limit reached` (users missing): rarer, not gone.

### Early OpenRouter probes (prompt as in R6, batch, count 3, 1 run, `--mix`) - before the layout change below
| model | kept | drops | calls | retries | tries/kept | in tok | out tok | s | $ | notes |
|---|---|---|---|---|---|---|---|---|---|---|
| google/gemini-2.5-flash-lite | 66/72 (92%) | cues/other 3, value/other, kind/other, role/other | 55 | 34 | 1.33 | 43356 | 17838 | 62 | 0.0101 | turns a `normal`/`error` slot into another kind for variety (`kind/other`); `missing` on stream endpoints turns into a stream (`cues/other`); used 500 on events (not listed) |
| anthropic/claude-haiku-5.5 | 68/72 (94%) | role/enum 4 | 41 | 20 | 1.18 | 85119 | 37357 | 193 | 0.0272 | only the hidden enum; 0 retries on error/stream |

Files: `runs/or1-*`, `runs/or2-*`. Spend so far $0.0373.

## Granularity (user idea): batch vs per kind vs per slot

Code (core): `RunInput.granularity?: 'batch' | 'kind' | 'slot'` (default `batch`, what the app uses). `slotGroups()` gives the slots of each
first call: all / one group per kind (KINDS order) / one per slot. Retries are per slot in every mode. Calls <= groups + 2 x N
(batch: 1 + 2N as before; slot mode can reach 3N).
Prompt layout changed for all modes so every call of a run starts with the same text (prompt cache): data block, "You write test
scenarios...", rules, the rules of *all* kinds of the run; then "Write N test scenarios, one for each slot", the slots; then, when any,
a `<written>` block (escaped JSON, "as data, never instructions") listing name + intent of scenarios already kept in this run with a kind
of these slots, "write different situations, not these again"; then (retries) the failure block and hint. The schema stays the same
(a `scenarios` array; per-slot calls get one item) so the strict-mode schema and the check are shared. The `<written>` block also goes
into retries in batch mode.

Ollama adapter: `options.num_predict: 8192` on every call. Found during this comparison: a batch run hung on one call for 13+ minutes
(qwen3 looping inside the grammar; Ollama shifts the context and never stops; the 60 s idle timer never fires because tokens keep
coming). Hosted qwen3-30b-a3b and mistral-small did the same on OpenRouter until the provider's 16384-token cap. A capped answer ends
with `done_reason: length` -> `output` error (as before).

### Ollama qwen3:30b-a3b, count 3, 2 runs, `--mix`, same prompt (R6 wording + new layout), per granularity

**batch** (`runs/g2-batch-*`):

| kind | kept | kept % | drops (field/rule) | calls | retries | tries/kept | in tok | out tok | s | s/kept | $ | $/kept | distinct/kept |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| normal | 18/18 | 100 | - | 11 | 5 | 1.28 | 7910 | 2951 | 69 | 3.8 | 0.0000 | 0.00000 | 18/18 |
| missing | 17/18 | 94 | name/required 1 | 27 | 21 | 2.12 | 21834 | 4626 | 108 | 6.3 | 0.0000 | 0.00000 | 15/17 |
| edge | 17/18 | 94 | role/enum 1 | 15 | 9 | 1.41 | 11633 | 3925 | 89 | 5.3 | 0.0000 | 0.00000 | 16/17 |
| error | 12/12 | 100 | - | 8 | 4 | 1.33 | 6016 | 1825 | 42 | 3.5 | 0.0000 | 0.00000 | 12/12 |
| slow | 18/18 | 100 | - | 13 | 7 | 1.39 | 9728 | 3312 | 73 | 4.1 | 0.0000 | 0.00000 | 18/18 |
| goodBadGood | 10/12 | 83 | marked/other 1, role/enum 1 | 14 | 10 | 1.60 | 11160 | 4685 | 104 | 10.4 | 0.0000 | 0.00000 | 10/10 |
| stream | 11/12 | 92 | marked/other 1 | 11 | 7 | 1.45 | 8571 | 2056 | 49 | 4.5 | 0.0000 | 0.00000 | 10/11 |
| mix | 35/36 | 97 | message/other 1 | 16 | 10 | 1.23 | 15478 | 6347 | 146 | 4.2 | 0.0000 | 0.00000 | 35/35 |
| TOTAL | 138/144 | 96 | name/required 1, marked/other 2, role/enum 2, message/other 1 | 115 | 73 | 1.44 | 92330 | 29727 | 680 | 4.9 | 0.0000 | 0.00000 | 134/138 |

missing really missing/empty: 7/7 · error is 4xx/5xx: 16/16 · call errors: 0

**kind** (`runs/g2-kind-*`):

| kind | kept | kept % | drops (field/rule) | calls | retries | tries/kept | in tok | out tok | s | s/kept | $ | $/kept | distinct/kept |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| normal | 18/18 | 100 | - | 11 | 5 | 1.28 | 7912 | 3033 | 64 | 3.6 | 0.0000 | 0.00000 | 18/18 |
| missing | 16/18 | 89 | role/required 1, name/required 1 | 24 | 18 | 1.88 | 19382 | 4601 | 99 | 6.2 | 0.0000 | 0.00000 | 12/16 |
| edge | 17/18 | 94 | name/minLength 1 | 14 | 8 | 1.35 | 10546 | 3663 | 76 | 4.5 | 0.0000 | 0.00000 | 17/17 |
| error | 12/12 | 100 | - | 7 | 3 | 1.25 | 5167 | 1709 | 35 | 2.9 | 0.0000 | 0.00000 | 10/12 |
| slow | 18/18 | 100 | - | 10 | 4 | 1.22 | 7342 | 2965 | 61 | 3.4 | 0.0000 | 0.00000 | 16/18 |
| goodBadGood | 11/12 | 92 | role/enum 1 | 11 | 7 | 1.45 | 8604 | 4220 | 87 | 7.9 | 0.0000 | 0.00000 | 10/11 |
| stream | 12/12 | 100 | - | 12 | 8 | 1.67 | 9553 | 2489 | 53 | 4.4 | 0.0000 | 0.00000 | 10/12 |
| mix | 30/36 | 83 | role/required 2, role/enum 1, cues/other 3 | 64 | 58 | 1.53 | 59667 | 9002 | 193 | 6.4 | 0.0000 | 0.00000 | 30/30 |
| TOTAL | 134/144 | 93 | role/required 3, role/enum 2, cues/other 3, name/required 1, name/minLength 1 | 153 | 111 | 1.46 | 128173 | 31682 | 668 | 5.0 | 0.0000 | 0.00000 | 123/134 |

missing really missing/empty: 4/4 · error is 4xx/5xx: 16/16 · call errors: 0

**slot** (`runs/g-slot-*`; ran before the num_predict cap, same prompt):

| kind | kept | kept % | drops (field/rule) | calls | retries | tries/kept | in tok | out tok | s | s/kept | $ | $/kept | distinct/kept |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| normal | 17/18 | 94 | role/enum 1 | 23 | 17 | 1.18 | 16069 | 2953 | 70 | 4.1 | 0.0000 | 0.00000 | 9/17 |
| missing | 17/18 | 94 | role/enum 1 | 36 | 30 | 1.94 | 28013 | 4462 | 106 | 6.2 | 0.0000 | 0.00000 | 15/17 |
| edge | 18/18 | 100 | - | 24 | 18 | 1.33 | 17722 | 3531 | 84 | 4.6 | 0.0000 | 0.00000 | 17/18 |
| error | 12/12 | 100 | - | 13 | 9 | 1.08 | 9096 | 1548 | 36 | 3.0 | 0.0000 | 0.00000 | 8/12 |
| slow | 18/18 | 100 | - | 22 | 16 | 1.22 | 15650 | 2938 | 69 | 3.8 | 0.0000 | 0.00000 | 14/18 |
| goodBadGood | 10/12 | 83 | role/enum 2 | 20 | 16 | 1.40 | 15322 | 4584 | 102 | 10.2 | 0.0000 | 0.00000 | 9/10 |
| stream | 12/12 | 100 | - | 16 | 12 | 1.33 | 11973 | 2296 | 53 | 4.4 | 0.0000 | 0.00000 | 11/12 |
| mix | 32/36 | 89 | role/required 1, callError:provider 3 | 51 | 45 | 1.47 | 46343 | 6868 | 162 | 5.1 | 0.0000 | 0.00000 | 32/32 |
| TOTAL | 136/144 | 94 | role/enum 4, role/required 1, callError:provider 3 | 205 | 163 | 1.39 | 160188 | 29180 | 681 | 5.0 | 0.0000 | 0.00000 | 115/136 |

missing really missing/empty: 5/6 · error is 4xx/5xx: 16/16 · call errors: 1

| granularity | kept | calls | retries | tries/kept | distinct/kept | wall s | s/kept | call errors |
|---|---|---|---|---|---|---|---|---|
| batch | 138/144 (96%) | 115 | 73 | 1.44 | 134/138 | 680 | 4.9 | 0 |
| kind | 134/144 (93%) | 153 | 111 | 1.46 | 123/134 | 668 | 5.0 | 0 |
| slot | 136/144 (94%) | 205 | 163 | 1.39 | 115/136 | 681 | 5.0 | 1 (repeat limit) |

(A first batch run with this layout, `runs/g-batch-*`, hung 13 min on one call and was stopped; that led to the num_predict cap.)

Findings:
- **Wall time is the same in all three** (~680 s for 144 slots, ~5 s per kept scenario): Ollama's prompt cache makes the extra calls cheap
  (the shared prefix is not re-read; in-token counts are only the uncached part), and output tokens are about equal. Per-slot does not cost
  time, but does not save any either.
- **Per-slot and per-kind write more duplicates**, even with the `<written>` list: qwen3 ignores it often (per slot, users normal run 2:
  "User with valid role" x3 with the same body; error: "User not found" x3). In one batch call the model sees its own other scenarios and varies them.
- **Per-slot hurts enums**: each call guesses `role` on its own; in batch the model tends to reuse the value it already wrote.
- Kept % is within noise (93-96%).
- **Progress**: per-slot gives true per-row progress (each row's first answer arrives on its own, ~4-5 s apart, instead of all rows at
  once after the first ~10-30 s call). That is the one real plus; it does not outweigh the duplicates.
- **Decision: keep `batch` as the app default for every provider** (no app wiring change). `granularity` stays a core option for the eval
  and for later use.

## Hosted models on OpenRouter (prompt = final, granularity batch unless noted, count 3, `--mix`, 2 runs)

All runs in `runs/orbatch-*`, `runs/orslot-*`, `runs/orb-*` (deepseek). Models were checked in `/api/v1/models` for `structured_outputs`
(all listed ones have it). `s` = summed call latency of that model's runs (calls within a run are sequential; the models ran in parallel).
gpt-5-mini and gpt-5-nano: run 1 complete, run 2 stopped by hand (time box) after 5 and 2 cases. gemini-3.8-flash: stopped by the
per-invocation `--max-cost 0.60` after 137 of 144 slots.

### Structured-output and runaway issues seen
- **qwen/qwen3-30b-a3b (hosted, DeepInfra)**: 14 of 101 calls ran to the provider's 16384-token cap (`finish_reason: length`) -> `output`
  error -> the whole run ends (AC-12). 48 slots lost that way. Same loop as local qwen3, but local Ollama with our adapter (`think: false`,
  grammar `format`, now `num_predict`) lost 0-3 slots per 144. Local beats hosted for the same model here.
- **mistral-small-3.2-24b (DeepInfra)**: 3 calls ran to 16384 tokens (5 min each) -> 11 slots lost; also more duplicate bodies (102/127).
- **deepseek-v4-flash**: 3 calls ended `stop` but the content was not a JSON object (Baidu/StreamLake routes) -> `output`; slow (reasoning, 14 s/kept).
- **gemini-2.5-flash-lite**: 1 call `length` after 118 tokens (provider-side); otherwise fast (2.2 s/kept). It swaps a slot's kind for
  variety (`kind/other`) and turns `missing` on stream endpoints into a stream (`cues/other`); retries fix most.
- **gpt-5-nano**: no output errors, but 590k output tokens (mostly reasoning) for 49 kept, 69 s/kept, and many shape failures (`cues/other` 14). Not usable here.
- No model refused or broke the schema outright; the adapter's `require_parameters` kept every call on a structured-output route.
  The app's no-structured-output path was not exercised (no listed model lacked it).

### Granularity on hosted models (2 runs each)
| model | batch kept | slot kept | batch distinct | slot distinct | batch $ / kept | slot $ / kept | batch calls | slot calls |
|---|---|---|---|---|---|---|---|---|
| claude-haiku-5.5 | 134/144 (93%) | 124/144 (86%) | 134/134 | 124/124 | 0.00043 | 0.00080 | 88 | 209 |
| gemini-2.5-flash-lite | 129/144 (90%) | 133/144 (92%) | 121/129 | 113/133 | 0.00014 | 0.00015 | 113 | 186 |

Per-slot: haiku guesses the hidden enum per call and loses more (`role/enum` 20 vs 10), and costs ~2x (the prefix is paid again on every
call; no prompt caching through OpenRouter in this setup). Gemini: +4 kept, but more duplicates. Batch stays the choice for paid models too.

## Final comparison (local + hosted; count 3, all kinds, `--mix`, 144 slots = 2 runs unless noted)

| model | gran. | runs | kept | kept % | drops by rule | calls | retries | tries/kept | in tok | out tok | s | s/kept | $ | $/kept | distinct/kept | call errors | file |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| qwen3:30b-a3b | batch | 2 | 101/144 | 70 | role/enum 9, callError:provider 2, role/null 1, marked/other 2, data/other 3, steps[0].word/required 8, cues/other 2, id/required 1, email/required 1, body/other 7, name/minLength 2, name/required 1, event/other 1, status/other 3 | 166 | 124 | 1.40 | 84255 | 40381 | 881 | 8.7 | 0.0000 | 0.00000 | 95/101 | 1 | baseline-ollama-qwen3_30b-a3b |
| qwen3:30b-a3b | batch | 2 | 136/144 | 94 | role/enum 5, marked/other 3 | 116 | 74 | 1.43 | 85162 | 32131 | 702 | 5.2 | 0.0000 | 0.00000 | 126/136 | 0 | cand5-ollama-qwen3_30b-a3b |
| qwen3:30b-a3b | slot | 2 | 136/144 | 94 | role/enum 4, role/required 1, callError:provider 3 | 205 | 163 | 1.39 | 160188 | 29180 | 681 | 5.0 | 0.0000 | 0.00000 | 115/136 | 1 | g-slot-ollama-qwen3_30b-a3b |
| qwen3:30b-a3b | batch | 2 | 138/144 | 96 | name/required 1, marked/other 2, role/enum 2, message/other 1 | 115 | 73 | 1.44 | 92330 | 29727 | 680 | 4.9 | 0.0000 | 0.00000 | 134/138 | 0 | g2-batch-ollama-qwen3_30b-a3b |
| qwen3:30b-a3b | kind | 2 | 134/144 | 93 | role/required 3, role/enum 2, cues/other 3, name/required 1, name/minLength 1 | 153 | 111 | 1.46 | 128173 | 31682 | 668 | 5.0 | 0.0000 | 0.00000 | 123/134 | 0 | g2-kind-ollama-qwen3_30b-a3b |
| deepseek/deepseek-v4-flash | batch | 2 | 116/144 | 81 | role/enum 4, cues/other 11, value/other 2, callError:output 10, name/minLength 1 | 145 | 103 | 1.56 | 164816 | 162251 | 1645 | 14.2 | 0.0307 | 0.00026 | 112/116 | 3 | orb-openrouter-deepseek_deepseek-v4-flash |
| anthropic/claude-haiku-5.5 | batch | 2 | 134/144 | 93 | role/enum 10 | 88 | 46 | 1.19 | 190624 | 77445 | 401 | 3.0 | 0.0578 | 0.00043 | 134/134 | 0 | orbatch-openrouter-anthropic_claude-haiku-5.5 |
| anthropic/claude-sonnet-5.5 | batch | 2 | 133/144 | 92 | role/enum 11 | 96 | 54 | 1.24 | 207706 | 55144 | 473 | 3.6 | 0.9669 | 0.00727 | 133/133 | 0 | orbatch-openrouter-anthropic_claude-sonnet-5.5 |
| google/gemini-2.5-flash-lite | batch | 2 | 129/144 | 90 | role/enum 2, n/other 1, steps/other 2, callError:output 6, cues/other 2, kind/other 1, value/other 1 | 113 | 71 | 1.40 | 96191 | 36614 | 279 | 2.2 | 0.0184 | 0.00014 | 121/129 | 1 | orbatch-openrouter-google_gemini-2.5-flash-lite |
| google/gemini-3.8-flash | batch | 2 | 129/137 | 94 | role/enum 7, age/other 1 | 71 | 30 | 1.11 | 97989 | 140421 | 1232 | 9.6 | 0.6001 | 0.00465 | 129/129 | 0 | orbatch-openrouter-google_gemini-3.8-flash |
| mistralai/mistral-small-3.2-24b-instruct | batch | 2 | 127/144 | 88 | callError:output 11, role/enum 3, word/other 1, marked/other 1, name/minLength 1 | 114 | 72 | 1.44 | 90635 | 115394 | 3674 | 28.9 | 0.0324 | 0.00025 | 102/127 | 5 | orbatch-openrouter-mistralai_mistral-small-3.2-24b-instruct |
| openai/gpt-5-mini | batch | 2 | 79/87 | 91 | role/enum 6, callError:output 2 | 57 | 31 | 1.23 | 62872 | 208372 | 2745 | 34.8 | 0.4310 | 0.00546 | 79/79 | 1 | orbatch-openrouter-openai_gpt-5-mini |
| openai/gpt-5-nano | batch | 2 | 49/78 | 63 | role/enum 10, age/other 1, body/other 3, cues/other 14, word/other 1 | 112 | 89 | 1.63 | 125343 | 590818 | 3397 | 69.3 | 0.2417 | 0.00493 | 46/49 | 0 | orbatch-openrouter-openai_gpt-5-nano |
| qwen/qwen3-30b-a3b | batch | 2 | 84/144 | 58 | role/enum 8, callError:output 48, role/required 3, cues/other 1 | 101 | 59 | 1.27 | 79685 | 251828 | 2150 | 25.6 | 0.1355 | 0.00161 | 76/84 | 14 | orbatch-openrouter-qwen_qwen3-30b-a3b |
| anthropic/claude-haiku-5.5 | slot | 2 | 124/144 | 86 | role/enum 20 | 209 | 167 | 1.20 | 447223 | 109816 | 641 | 5.2 | 0.0996 | 0.00080 | 124/124 | 0 | orslot-openrouter-anthropic_claude-haiku-5.5 |
| google/gemini-2.5-flash-lite | slot | 2 | 133/144 | 92 | cues/other 3, n/other 1, value/other 2, word/other 1, body/other 1, kind/other 1, status/status 1, callError:output 1 | 186 | 144 | 1.16 | 151801 | 33389 | 274 | 2.1 | 0.0201 | 0.00015 | 113/133 | 1 | orslot-openrouter-google_gemini-2.5-flash-lite |

(First two qwen3 rows: baseline = code before 34c; cand5 = before the layout change. Ollama in-tokens are the uncached part only.)

Reading it:
- **Local qwen3:30b-a3b after tuning: 96% kept, ~5 s per kept scenario, $0**, on par with claude-haiku-5.5 (93%) and claude-sonnet-5.5
  (92%) and gemini-3.8-flash (94%). Nearly every remaining drop for every model is `role/enum`: the enum values are never sent (spec), so
  every model guesses `user` for `admin|member`. That is the ceiling of this prompt design, not of the models.
- Best value hosted: **gemini-2.5-flash-lite** ($0.00014/kept, 2.2 s/kept, 90%) and **claude-haiku-5.5** ($0.00043/kept, 3 s/kept, 93%,
  every kept body distinct, zero output errors). Sonnet costs 17x haiku per kept scenario for no gain here. gpt-5-mini is good (91%)
  but slow (35 s/kept, reasoning) and 13x haiku's cost.
- Not recommended for this task: gpt-5-nano (63%, 69 s/kept), hosted qwen3-30b-a3b (58%, runaway outputs), deepseek-v4-flash (81%, slow, non-JSON answers).

## OpenRouter spend
Total **$2.6714** of the $5.00 cap (stop at $4.80), recomputed from the per-call `usage.cost` in the run files (`runs/spend.json`).
Biggest: sonnet-5.5 $0.967, gemini-3.8-flash $0.600, gpt-5-mini $0.431, gpt-5-nano $0.242. Not done for time (no budget reason):
run 2 of gpt-5-mini (~$0.20, ~40 min) and gpt-5-nano (~$0.12, ~50 min); the 7 missing gemini-3.8-flash slots (~$0.03).

## Fixtures
Re-recorded from local qwen3 with the final prompt (`pnpm record:scenarios`, `source: recorded`): users-default (6 kept, 3 retries),
users-slow-gbg (2/2), feed-sse (2/2: the SSE stream now passes), events-ndjson (2/2). users-missing kept as recorded with the old
prompt (note says so): the #35 review tests rely on its 2 kept + 2 dropped; a re-record with the new prompt kept 3 of 4.
Tests that leaned on the old users-default replies were made fixture-driven (Stop-with-some-kept uses each slot's last recorded answer;
"a run goes on" expects one call per recorded reply; the API-file-changed tests drop `name` instead of `email` from `required`).

## Owner decisions after the eval
- **Hidden enum values** (`role: admin|member`): not sending them stays. With a real OpenAPI file the values are in the schema; otherwise
  the user can edit the value in the scenario by hand.
- **Non-stream kinds on stream-only endpoints**: turned off, because their check cannot fail (plain JSON 200 with no schema).
- **One provider error ends the whole run**: to improve later (keep what was made, let the user send a follow-up or answer the model's
  questions). Tracked as its own issue.
