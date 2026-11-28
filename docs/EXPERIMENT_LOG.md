# Experiment log

## 2026-11-27 · Flagsmith integration spike · Simulation

Flagsmith 2.295.2 self-hosted with its built-in PostgreSQL warehouse, CLI 2.0.0, SDK 6.7.0. Initialized project `DARWIN` and environment `Arena` and confirmed the warehouse returned `connected`.

- Experiment 3 enrolled 180 distinct identities. Flagsmith returned 101 control exposures with 25 simulated conversions and 79 challenger exposures with 60 simulated conversions.
- The result API returned `chance_to_win` = `0.9998590048413465` for the challenger. The exposure and conversion counts matched the traffic generator. These were simulated outcomes with deliberately different conversion probabilities.
- Completed via `POST experiments/3/complete/` with the challenger variant ID. Twelve fresh identity evaluations all returned `simulation-challenger`.
- Verified a same-flag rollback to `simulation-control` against fresh identities. The release adapter's default-update and verification path also restored the same sample flag successfully.
- The running experiment applied an experiment rollout even though the CLI accepted an environment-default write. Darwin guards its own releases against an active round and verifies actual runtime values after every rollout.
- Two preliminary spike experiments were closed with a control decision before traffic. The standalone commands to repeat the spike are `python -m backend.flagsmith_spike run` and `python -m backend.flagsmith_spike complete <id> <flag> <variant-id>`.
- Experiment 4 was an audience preflight with no exposure events. An identity with the arena trait entered the experiment. An ordinary identity served `G01` outside the experiment.
- The Docker isolation probe verified a disconnected network namespace, read-only root and input mount, unprivileged execution, dropped capabilities, one CPU, 128 MiB of memory, zero swap, a 32-PID limit and a deadline for runaway code. A valid solution passed, an incorrect one failed pytest and a solution importing `socket` hit the guardrail. An allocation beyond the memory ceiling was terminated.

The Flagsmith API needs per-arm data to publish probabilities. The official [experiment analysis docs](https://docs.flagsmith.com/experimentation/analyse-an-experiment) specify 50 identities and five conversions per arm for occurrence metrics.

## 2026-11-27 · Generation 1 · Measured coding trials

Arena `arena-bfd9dfded6`, Flagsmith experiment `5`. Planned 210 identities across 60 difficulty-tagged tasks with scheduling seed `20261127`. Ran 70 trials per difficulty with a fixed completion cap of 1024 tokens, generation seed `417` and temperature `0.2`. The model was Qwen2.5-Coder-1.5B-Instruct Q4_K_M through Ollama 0.40.18. The GGUF SHA-256 was `cc324af070c2ecbfd324a30884d2f951a7ff756aba85cb811a6ec436933bb046`.

| Genome | N | Passed | Pass rate | Wilson 95% interval | Completion tokens per task | Flagsmith win probability | Guardrail trials |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| G01 Direct baseline | 64 | 37 | 57.8% | 45.6–69.1% | 89.6 | Control | 0 |
| G02 Plan first | 66 | 31 | 47.0% | 35.4–58.8% | 244.4 | 8.744% | 1 |
| G03 Self-critique | 80 | 16 | 20.0% | 12.7–30.0% | 566.3 | <0.001% | 42 |

After all 210 trials completed, Flagsmith returned exactly the same 210 exposures and 84 conversions as the trial log. The per-variant assignment check returned `p = 0.33766`. Results were computed at `2026-11-27T17:11:29.183186Z`. The policies required at least 95% win probability, at most 700 completion tokens per task and zero sandbox guardrail breaches. G02 and G03 were rejected on sandbox guardrails, and their measured win probabilities were below threshold. Both completed within budget. Flagsmith concluded with `control` and kept G01. No challenger advanced to holdout.

## 2026-11-27 · G04 mutation and generation 2 setup

Ollama generated child `G04` from six distinct failed G01 arena tasks and used 275 completion tokens for the mutation itself. The audit log records the six arena trial identities. The generation 2 preflight `arena-f79b2f876c` stopped before any exposure or trial when Flagsmith required all existing flag variants in the rollout payload. The retry uses zero weights for historical variants and the original plan size and seed.

## 2026-11-27 · Generation 2 · Measured coding trials

Arena `arena-bb3e4a53fa`, Flagsmith experiment `7`. The fixed 180-trial plan used 60 trials per difficulty, the same Qwen2.5-Coder model and quantization, and the same task seed, generation settings and selection thresholds as generation 1. The audience rollout assigned G01 and G04 at equal weights.

| Genome | N | Passed | Pass rate | Wilson 95% interval | Completion tokens per task | Flagsmith win probability | Guardrail trials |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| G01 Direct baseline | 90 | 43 | 47.8% | 37.8–58.0% | 93.1 | Control | 0 |
| G04 Failure-driven strategy | 90 | 39 | 43.3% | 33.6–53.6% | 87.5 | 26.616% | 0 |

After all 180 trials finished, Flagsmith returned 90 exposures per arm and conversion counts matching all 82 local passes. Results were computed at `2026-11-27T17:16:50.256734Z`. G04 was inconclusive at the 95% win threshold despite passing the resource and sandbox checks. Flagsmith completed the experiment with the control rollout. Fresh ordinary identities still served G01. No proposal, holdout release evidence, or champion change was produced by either measured round.

**Simulation on measured evidence.** At a 25% minimum win probability, the policy simulator selected G04 with a 100-token budget and rejected it with an 80-token budget. The actual 700-token policy did not reject a strategy for cost. The simulation never changed the flag or the recorded decision.

## 2026-11-27 · GPU optimization and arena-only development

On the RTX 3050 Laptop GPU, the single-slot and four-slot Ollama runners each generated 1,536 completion tokens across the same eight concurrent smoke requests. The single-slot runner completed in 16.48 seconds at 93.2 tokens per second. The four-slot runner with Flash Attention completed in 8.22 seconds at 186.9 tokens per second. The 1.5B model remained fully on the GPU and the context stayed at 4096 tokens per request. Subsequent trials used the four-slot server with six client workers to overlap inference and sandbox execution.

The following measured development pilots used arena tasks only. They completed outside the Flagsmith release workflow and supplied candidate-screening evidence.

| Pilot | Control passes | Candidate passes | Guardrail trials |
| --- | ---: | --- | --- |
| 30 tasks, stratified seed 2026112717 | 10/30 | Contract 14/30, methods 17/30, review 12/30 | Contract 2, methods 1, review 0 |
| 60 tasks, four-slot runner | 30/60 | Bounded 27/60, literal 24/60, checklist 30/60 | Bounded 1, literal 0, checklist 0 |
| 60 tasks, draft selection | 27/60 | Draft selection 29/60 | Draft selection 0 |

The pilot prompts encoded general lessons from earlier arena failures. The holdout was retained as a separate unseen evaluation.

Qwen2.5-Coder-3B Q4_K_M, Ollama manifest `f72c60cabf6237b07f6e632b2c48d533cef25eda2efbd34bed21c5e9c01e6225`, completed the same 60-task development set. Its checklist prompt passed 32/60 and averaged 135.6 completion tokens. Its direct prompt passed 40/60 and averaged 103.6 completion tokens. Both recorded zero sandbox breaches. The direct prompt and 3B model were frozen as challenger G05 before either live round. This tests a complete genome change, including the model and prompt.

The 3B configuration check generated 1,280 completion tokens across each of two matched eight-request runs. Four slots took 9.08 seconds at 141.0 tokens per second. Three slots took 21.97 seconds at 58.3 tokens per second on this machine. Ollama reported 94% GPU placement for the 3B model. Both live rounds use the measured faster four-slot configuration and batch one model at a time.

### Live follow-up plan recorded before start

| Round | Control | Challenger | Planned identities | Task seed | Minimum Flagsmith win probability | Mean token budget |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Constrained budget | G01 | G05 | 480 | 2026112703 | 95% | 64 |
| Standard budget | G01 | G05 | 480 | 2026112704 | 95% | 700 |

Both rounds use the same fixed provider settings apart from the declared model difference between genomes. Each trial generates a new model response and uses the same isolated pytest runner. Flagsmith assigns independent identities, and the shuffled plan schedules 160 trials per difficulty. Both policies require a complete sample, valid Flagsmith evidence and zero sandbox guardrail breaches. The constrained round tests whether a low completion ceiling changes actual advancement under the full policy. The standard round tests the regular release policy. Only a qualifying standard-round winner proceeds to the existing 30-task holdout. The original non-regression, sandbox and budget rules still apply there.

### Constrained-budget outcome · Flagsmith 8

Arena `arena-4c4b51f677` completed all 480 live trials. Flagsmith and the local log agreed on 226 control exposures and 107 conversions, and on 254 challenger exposures and 172 conversions. G01 averaged 94.8 completion tokens per task. G05 averaged 99.5 tokens, with a 99.986% probability of beating control. Two G05 trials hit real execution deadlines because a generated loop never advanced. The sandbox gate rejected G05 independently of its cost. The 64-token budget therefore did not change the live decision. The experiment closed on G01.

### Standard-budget outcome · Flagsmith 9

Arena `arena-b4d663b0c3` completed all 480 live trials. G01 passed 115/233 tasks (49.4%) at 95.3 completion tokens per task. G05 passed 148/247 (59.9%) at 98.7 completion tokens per task. The Flagsmith exposure and conversion totals exactly matched the local records. G05 recorded zero guardrail breaches and Flagsmith returned a 98.151% win probability, so the standard 700-token policy advanced G05 to holdout.

### Live holdout · proposal `proposal-47513915d7`

Both genomes ran once on each of the same 30 reserved tasks, for 60 completed Ollama and Docker trials. The holdout file matched the original committed benchmark. Its SHA-256 was `041d0113b87bf89eb421c0d46d5c43010dab7aee0a3bba33ed727be151c802e1`.

| Genome | Passed | Pass rate | Completion tokens per task | Guardrail trials |
| --- | ---: | ---: | ---: | ---: |
| G01 | 18/30 | 60.0% | 77.6 | 0 |
| G05 | 20/30 | 66.7% | 84.4 | 0 |

DARWIN recorded `holdout_verified` with all five checks passing. These checks cover matched task sets, completed valid trials, non-regression, sandbox guardrails, and token budget. G05 entered human review while ordinary identities continued to serve G01.

The post-run audit resolved all six recorded mutation input identities to failed arena trials. Their task IDs were disjoint from the 30 holdout task IDs. The mutation regression also verifies that an available holdout row is excluded from the model input.

### Isolated live budget verification plan

The constrained-round code showed a missing loop increment. Based on that arena failure, G06 adds a prompt constraint to use finite `for` loops and keep loop inputs stable. Its arena-only pilot passed 37/60 tasks at 94.0 mean completion tokens. The 60-task pilot and eight additional checks of the failing arena task had zero sandbox breaches. The G06 prompt used no holdout examples or outcomes.

The verification round uses the separate `darwin_budget_strategy` flag and `darwin-budget-proof.sqlite3` workspace. This preserves G05's verified proposal on `darwin_strategy`. The predeclared sample is 600 identities, balanced at 200 per difficulty, with task seed `2026112705`. It compares G06 with the pinned G01 control at the original 95% win threshold and 64-token completion budget. It must finish all planned trials and clear the unchanged non-budget gates before a rejection can count as budget-only.

On November 28 the workstation resumed after the previous runner stopped with 263 trial outcomes committed. The same experiment and 600 preallocated identities were retained. Darwin checked assignments, replayed outcome events from committed rows, and resumed the outstanding 337 trials. No selection result had been evaluated before the interruption.

Flagsmith experiment `10` and arena `arena-590d2281e3` finished the full plan. The stored control outcomes included 126 connection errors, seven read errors, and one real sandbox timeout from before the interruption. All 301 G06 trials had measured tokens and zero sandbox breaches. The integrity check made this run inconclusive. Darwin closed the isolated flag on control and retained all the trial records.

### Infrastructure replacement plan · November 28

Repeat the same G01/G06 comparison with 600 fresh identities on the same isolated flag. Keep the plan's task seed `2026112705`, 200 planned trials per difficulty, 95% win threshold, 64-token budget, sandbox limits and pinned inference settings. Both model tags and the local services will be checked before start. The standard release flag and pending holdout proposal stay in their separate workspace. No outcome from experiment `10` will enter the replacement decision.

The replacement completed as Flagsmith experiment `43`, arena `arena-71a5faf4a4`. G01 passed 156/323 tasks at 86.3 mean completion tokens. G06 passed 168/277 at 99.4 mean tokens with 99.657% Flagsmith win probability. All 600 exposures and the conversion counts reconciled, with complete token usage. One G06 draft ignored the finite-loop instruction and timed out while executing an unchanging loop. The sandbox rejection applied independently of budget and was kept in the audit.

### Contract-enforced budget verification plan · November 28

G07 uses G06's prompt and model with a versioned generation contract. A draft containing valid Python with a `while` loop receives one repair request before execution. A second noncompliant answer counts as a failed trial with both drafts' completion tokens. Syntax errors and sandbox-prohibited operations follow the existing path. The sandbox, hidden tests, 95% win threshold and 64-token policy are unchanged. This is a new strategy and the earlier results remain recorded as measured.

The final budget verification is preregistered for 600 fresh identities, 200 per difficulty, seed `2026112705`, and the same isolated `darwin_budget_strategy` flag. G01 remains control. G07's provider, model, seed, temperature and per-request completion limit are inherited from G06. The candidate used the arena failure and no holdout inputs.

### Budget changed the live decision · Flagsmith 44

Arena `arena-31c2946b22` finished all 600 planned identities before analysis. Flagsmith experiment `44` reconciled all exposures and 298 conversions with SQLite at `2026-11-28T07:55:24.726411Z`. Every trial had measured completion tokens and both arms had zero sandbox guardrail breaches. Forty-three G07 trials failed the generation contract after a repair attempt. Those failures stayed in the denominator and both completions counted toward token usage.

| Genome | N | Passed | Pass rate | Completion tokens per task | Flagsmith win probability |
| --- | ---: | ---: | ---: | ---: | ---: |
| G01 Direct baseline | 287 | 127 | 44.3% | 97.7 | Control |
| G07 Contract-checked finite loops | 313 | 171 | 54.6% | 120.0 | 98.811% |

G07 passed the 95% confidence gate. The actual 64-token budget blocked advancement because G07 averaged 120.0 tokens per task. The live decision recorded `changed_winner: true`, `winner_without_budget: G07`, and `budget_only_rejections: [G07]`. The `token_budget_changed_selection` audit entry records the same evidence. Flagsmith completed the experiment with the control rollout. G01 was still serving on the primary flag while G05 awaited human approval.

On the original workstation, the [budget Selection view](http://127.0.0.1:8010/#selection) and [holdout Releases view](http://127.0.0.1:5173/#releases) show the recorded evidence. To read the budget result from the local SQLite workspace, set `DARWIN_DATABASE_URL=sqlite:///darwin-budget-proof.sqlite3` and run `python -m backend.app.cli show arena-31c2946b22`.

## 2026-11-28 · Human-approved live promotion and rollback

The reviewer explicitly approved promotion of proposal `proposal-47513915d7`, runtime verification, and restoration of G01. DARWIN stored the human approval before completing Flagsmith experiment `9` with the G05 variant. It then verified that the default and fresh ordinary identities served G05 through `darwin_strategy`. The approved rollback restored G01 through that same flag. [Flagsmith experiment completion workflow](https://docs.flagsmith.com/experimentation/analyse-an-experiment#ending-the-experiment)

| Action | Release record | Applied at, UTC | Runtime verification |
| --- | --- | --- | --- |
| Promote G01 → G05 | `release-d41830dc1e` | 08:14:19.749224 | `/api/runtime/solve` selected G05. Its generated function passed two sandbox assertions and used 17 completion tokens. |
| Roll back G05 → G01 | `release-dc99d1a0e5` | 08:15:04.386819 | `/api/runtime/solve` selected G01. Its generated function passed the same two assertions and used 17 completion tokens. |

The promotion approval was stored at 08:14:15.855467 UTC. The release ledger and Flagsmith both confirm G01 serving after rollback. Both runtime requests were smoke tests on ordinary traffic, separate from arena and holdout evidence. The [Releases dashboard](http://127.0.0.1:5173/#releases) shows both applied operations and the recorded review.

## Landing page figures

The landing page counts completed, reconciled live arena trials with no infrastructure integrity issue. Development pilots, the simulation spike, the interrupted experiment `10`, and the paired holdout are excluded from the arena total. A strategy that failed the sandbox or resource policy still contributed a measured comparison.

| Flagsmith experiment | Reconciled arena trials | Evaluated genomes |
| --- | ---: | --- |
| 5 | 210 | G01, G02, G03 |
| 7 | 180 | G01, G04 |
| 8 | 480 | G01, G05 |
| 9 | 480 | G01, G05 |
| 43 | 600 | G01, G06 |
| 44 | 600 | G01, G07 |

## 2026-11-28 · PatchReplay on Click

PatchReplay's first checkout attempt stopped before generation because of a mistyped revision. The first complete comparison `replay-6732556fdc44` used the shared source-window editor for every case. Flagsmith experiment `45` reconciled 58 control exposures and 62 challenger exposures, with zero verified fixes in both arms. The policy closed it on control. A separate paired-only calibration `replay-15a2672850f5` recorded two passing candidate patches after introducing the same localized editor to both arms on public case #3299.

Final comparison `replay-35c10ab852f2` froze the prompts, model, runner, bug set, editor and criteria before generation. All five historical tests failed on their pinned pre-fix revisions and passed on the merged fixes. Both strategies fixed one of two public bugs and zero of three sealed bugs. Flagsmith experiment `46` reconciled 33 of 68 control attempts and 27 of 52 challenger attempts as verified fixes. The 63.85% win probability missed the 95% threshold, and there was no sealed gain. The recorded policy closure kept `patch-current` serving. [PatchReplay walkthrough and bundles](PATCH_REPLAY.md) · [Experiment 46 evidence](replays/experiment-46.json)
