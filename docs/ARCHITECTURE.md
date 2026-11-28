# Architecture

## Trial and release data

`backend/app/arena.py` creates the SQLite arena and all trial identities before the Flagsmith experiment starts. The workload is shuffled with a fixed seed and balanced across three difficulty strata, independently of Flagsmith assignments. The identity count, model settings and eligibility policy are fixed for the whole run. A task may repeat across identities. Flagsmith is responsible for the experiment split and the statistical comparison.

Same-model comparisons are the default. The CLI's explicit `--compare-models` option allows pinned model names to differ while keeping the provider, temperature, seed and completion cap fixed. In mixed-model rounds, Darwin records Flagsmith assignments and then keeps each model warm for its batch of trials. The release decision still waits for the entire sample.

`backend/flagsmith_adapter.py` is the only runtime or administrative Flagsmith client. The management path invokes CLI v2 with the environment and project plus JSON over stdin. The SDK path evaluates the multivariate flag for each `trial-<uuid>` with the arena trait. The audience segment confines experiments to that cohort. The environment default serves the champion to ordinary identities, including when an arena is running.

Docker executes each generated function against an original parameterized pytest module. The model receives the signature and task description. Cases and expected outputs stay in the sandbox input. The executor records pass/fail, sandbox failures and elapsed time. The underlying provider supplies completion token usage. Darwin sends an occurrence event for every passed trial and a separate failure event for failed trials. Exposures and outcomes share an identity. SDK events flush before analysis.

A genome can declare a versioned output contract. The finite-loop contract asks for one repair when an otherwise valid Python draft uses a `while` loop. A twice-noncompliant answer counts as a failed trial. Draft and repair completion tokens both count toward the budget. Sandbox validation still scores prohibited operations, and compliant solutions run against the unchanged hidden tests.

Darwin reconciles Flagsmith per-arm exposure and conversion counts with SQLite. The `chance_to_win` value comes from Flagsmith, while Darwin calculates pass rates, Wilson intervals and mean completion tokens from its trial log. Assignment imbalance, missing usage and infrastructure failures can prevent selection. Token usage above budget or a sandbox guardrail breach can reject a candidate. Recorded pass rate ranks eligible candidates, with mean completion tokens breaking ties.

Trials commit locally before their outcome event is queued. If a runner exits during a still-running Flagsmith experiment, `python -m backend.app.cli resume <arena-id>` verifies the original assignments, replays recorded outcome events by identity, and executes only outstanding trials. A per-workspace SQLite process lock prevents overlapping runners. Selection still requires the complete plan and reconciled warehouse counts.

## Verification and rollout

The holdout evaluates the winner and the arena champion on the same separate tasks without Flagsmith experiment events. The winner must match or exceed the champion's pass count, satisfy the token budget, record usage for every task and incur zero guardrail breaches. The proposal stores both arms' evidence and a prompt diff. The release service requires the approval record and verified holdout before it calls Flagsmith.

A promotion first records the reviewer, time, notes and pending release. The release service completes the Flagsmith experiment with the approved variant, updates the same flag's default and zeroes variation weights. A runtime read verifies the new champion before SQLite advances. Rollback uses the same default-update and verification path and writes its own release entry. The journal lets an authorized operator retry a pending operation after a partial failure.

The frontend reads the local SQLite-backed FastAPI API. Arena pages subscribe over SSE. The policy simulator calls the same policy function with overrides against measured evidence and exposes no release operation.

## Mutation

The mutation service loads the arena benchmark and queries failed trials for one parent genome with `split = 'arena'`. It selects distinct tasks across difficulties and caps the text sent to inference. It validates the structured prompt, rationale and targeted failure clusters, then stores an immutable child with the same model settings as its parent. The audit entry records the sampled arena trial identities, which makes the mutation input traceable.

## Flagsmith beta behavior

The Flagsmith dashboard documents locked edits while a run is active. The local CLI accepted a default-state write against the running spike flag. Arena and release state therefore use a server-side guard, independently of the remote lock. The `complete/` API accepts `control` or a `variant` plus its variation ID. The completed variant appeared as a 100% variation weight in verification, so DARWIN normalizes the chosen value to the base flag after completion and checks fresh identities. [Flagsmith experiment analysis](https://docs.flagsmith.com/experimentation/analyse-an-experiment)

The API refresh endpoint is rate-limited. If result ingestion and reconciliation need longer, the arena waits in `awaiting_results`. Operators can retry from Selection or run `python -m backend.app.cli analyze <arena-id>`. [Flagsmith setup and results workflow](https://docs.flagsmith.com/experimentation/set-up-with-a-coding-agent)
