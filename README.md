# DARWIN

**Experimentation and release engineering for evolving AI agents.**

**PatchReplay** asks what changes if a maintainer upgrades a coding agent today. Darwin replays merged repository bugs against the same pre-fix source, shows the exact fixes gained and lost, and links the release decision to a real Flagsmith experiment. Open [PatchReplay](http://127.0.0.1:5173/#patchreplay) after setup. [PatchReplay walkthrough and reproduction](docs/PATCH_REPLAY.md)

## Run PatchReplay

Build its protected test image with `docker build -t darwin-patchreplay:click backend/patchreplay/runner`. Start the API and frontend with the steps below. In PatchReplay, choose **Start a frozen comparison** to run the paired bug report, sealed checks, and randomized Flagsmith experiment. Set `DARWIN_PATCH_MODEL` to an installed Ollama model to override the default Darwin model for both arms. Replay exported archives with `python -m backend.patchreplay.cli rerun-bundle <file.zip>`.

## Strategy Lab

Prompts change the behavior of deployed agents. DARWIN lets teams measure those changes on a fixed coding benchmark, enforce a budget and verify the winner before a human authorizes rollout. Each strategy becomes a genome with a parent and a versioned prompt. Releases can be reversed through the same flag without redeploying.

```mermaid
flowchart LR
    W[React console and CLI] --> A[FastAPI and SQLite]
    A --> F[Flagsmith multivariate flag and experiment]
    F --> D[Trial assigned to genome]
    D --> L[Ollama or OpenAI-compatible inference]
    L --> P[Isolated Docker and hidden pytest]
    P -->|Pass or fail event| F
    P -->|Outcome and completion tokens| A
    F -->|Win probability| Q[Selection policy]
    A --> Q
    Q --> H[Separate holdout]
    H --> R[Recorded human approval]
    R -->|Complete and roll out| F
    W -->|Restore previous champion| F
```

## Run locally

Prerequisites are Docker with Compose, Python 3.12, Node 22, [Flagsmith CLI v2](https://github.com/Flagsmith/flagsmith-cli/releases/latest) on `PATH` and an Ollama server on port 11434. Run the following from the repository root. Use separate terminals for the API and frontend.

```sh
docker compose up -d --wait flagsmith processor
docker compose build sandbox
ollama pull qwen2.5-coder:1.5b
python -m pip install -r requirements.txt
python -m backend.local_flagsmith
python -m backend.executor.check
python -m uvicorn backend.api:app --host 127.0.0.1 --port 8000
npm --prefix frontend ci
npm --prefix frontend run dev
```

Open the landing page at `http://127.0.0.1:5173`, select **Get started**, and choose **New arena** in the console. The console also opens directly at `http://127.0.0.1:5173/#arena`. To run the same flow without the console, use `python -m backend.app.cli arena --trials 210`. The local Flagsmith dashboard is on port 8100. The bootstrap creates `.env` with local credentials and the reviewer token. For an existing Flagsmith Cloud project, copy `.env.example`, set `FLAGSMITH_API_URL=https://api.flagsmith.com` and `FLAGSMITH_DASHBOARD_URL=https://app.flagsmith.com`, remove `FLAGSMITH_EVENTS_URL` to use the SDK default, and fill in the project, environment, organization API key and reviewer token. Connect the environment's warehouse before starting a round. [Flagsmith warehouse setup](https://docs.flagsmith.com/experimentation/connect-a-warehouse)

Ollama is the default. To use another model server, set `DARWIN_PROVIDER=openai`, `DARWIN_MODEL`, `OPENAI_BASE_URL`, and optional `OPENAI_API_KEY` before initializing the database. Each genome stores its model settings when created. The compatible endpoint needs to accept the configured temperature, seed and output limit and report `usage.completion_tokens`.

On the local RTX 3050, four Ollama inference slots with Flash Attention increased measured completion throughput from 93.2 to 186.9 tokens per second on the same eight requests. Set `OLLAMA_NUM_PARALLEL=4` and `OLLAMA_FLASH_ATTENTION=1` on the Ollama server and use `--workers 6` for the arena CLI if your GPU has enough memory. Each request still uses a 4096-token context. [Ollama server settings](https://docs.ollama.com/faq#how-does-ollama-handle-concurrent-requests)

## Flagsmith is in the release path

- **Assign.** The `darwin_strategy` multivariate flag serves the active champion to ordinary traffic. Each `trial-<uuid>` uses the SDK experiment call with the arena audience trait to receive its variant and record exposure.
- **Measure.** The occurrence metric counts identities emitting `darwin_trial_passed`. The API returns win probability against control. DARWIN reconciles both arms' counts with its local trial log and applies completion-token and sandbox constraints.
- **Release.** A verified holdout and committed human approval unlock the Flagsmith completion workflow. DARWIN verifies the resulting flag value before updating the journal. A rollback restores a previously served genome through that flag.

## Evolve a strategy

After an arena closes, run `python -m backend.app.cli mutate <parent-id> <arena-id>` to generate a child from failed arena trials. Select the child in **New arena**, or run `python -m backend.app.cli arena <child-id> --trials 180`. The CLI prints the recorded decision and its reasons. Run **Verify holdout** in Selection for a qualifying winner. Review the proposal in Releases and explicitly approve or decline it with your reviewer token, name and notes. Releases also shows previous champions available for rollback.

## Measured results

`npm --prefix frontend run metrics:generate` refreshes the landing page figures from the [experiment log](docs/EXPERIMENT_LOG.md#landing-page-figures). The production build also runs it. To set the hosted landing page links, use `VITE_GITHUB_URL`, `VITE_SITE_URL`, and optionally `VITE_DEMO_URL` in `frontend/.env.local`. With no configuration, the GitHub link opens a repository search and the demo uses the bundled console recording.

| Date | Arena | Genome | Model | N | Passed | Completion tokens/task |
| --- | --- | --- | --- | ---: | ---: | ---: |
| 2026-11-27 | Generation 1 | G01 Direct baseline | Qwen2.5-Coder-1.5B-Instruct | 64 | 37 | 89.6 |
| 2026-11-27 | Generation 1 | G02 Plan first | Qwen2.5-Coder-1.5B-Instruct | 66 | 31 | 244.4 |
| 2026-11-27 | Generation 1 | G03 Self-critique | Qwen2.5-Coder-1.5B-Instruct | 80 | 16 | 566.3 |
| 2026-11-27 | Generation 2 | G01 Direct baseline | Qwen2.5-Coder-1.5B-Instruct | 90 | 43 | 93.1 |
| 2026-11-27 | Generation 2 | G04 Failure-driven strategy | Qwen2.5-Coder-1.5B-Instruct | 90 | 39 | 87.5 |
| 2026-11-27 | Constrained budget | G01 Direct baseline | Qwen2.5-Coder-1.5B-Instruct | 226 | 107 | 94.8 |
| 2026-11-27 | Constrained budget | G05 Direct bounded coding | Qwen2.5-Coder-3B-Instruct | 254 | 172 | 99.5 |
| 2026-11-27 | Standard budget | G01 Direct baseline | Qwen2.5-Coder-1.5B-Instruct | 233 | 115 | 95.3 |
| 2026-11-27 | Standard budget | G05 Direct bounded coding | Qwen2.5-Coder-3B-Instruct | 247 | 148 | 98.7 |
| 2026-11-27 | Matched holdout | G01 Direct baseline | Qwen2.5-Coder-1.5B-Instruct | 30 | 18 | 77.6 |
| 2026-11-27 | Matched holdout | G05 Direct bounded coding | Qwen2.5-Coder-3B-Instruct | 30 | 20 | 84.4 |
| 2026-11-28 | Isolated budget verification | G01 Direct baseline | Qwen2.5-Coder-1.5B-Instruct | 287 | 127 | 97.7 |
| 2026-11-28 | Isolated budget verification | G07 Contract-checked finite loops | Qwen2.5-Coder-3B-Instruct | 313 | 171 | 120.0 |

Generation 1 rejected both challengers on sandbox guardrails. Generation 2's G04 used fewer completion tokens and had a 26.6% chance of beating control, below the 95% threshold. The standard-budget round advanced G05 with a 98.15% win probability and zero sandbox breaches. G05 passed the 30-task holdout. A human approved its live promotion and the subsequent rollback through the same Flagsmith flag, and ordinary runtime requests verified both changes. G01 is serving again. See [the experiment log](docs/EXPERIMENT_LOG.md) for measured rounds, model settings, and release records.

In the isolated live budget verification, G07 cleared the 95% win threshold and the sandbox checks. The 64-token cap blocked advancement at 120.0 completion tokens per task. Darwin recorded that budget alone changed the decision after reconciling all 600 trials with Flagsmith.

## Limits and claims

The benchmark has 60 arena tasks and 30 separate holdout tasks. A round may repeat tasks under distinct identities. The fixed seed improves reproducibility, while repeated tasks limit how broadly the result generalizes. Completion tokens include all generated text, including planning and critique, and exclude input tokens. Ready-to-run local services and a single shared reviewer token support a single trusted workstation. An organization deployment would need identity-backed reviewer attribution, dedicated workers and a hardened execution boundary.

DARWIN's claims cover benchmark measurements and release behavior. Historical priority and general model improvement are outside that scope.

[Architecture](docs/ARCHITECTURE.md) · [Experiment log](docs/EXPERIMENT_LOG.md) · [Demo script](docs/DEMO_SCRIPT.md)
