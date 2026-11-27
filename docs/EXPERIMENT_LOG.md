# Experiment log

## 2026-11-27 · Flagsmith integration spike · Simulation

Flagsmith 2.295.2 self-hosted with its built-in PostgreSQL warehouse, CLI 2.0.0, SDK 6.7.0. Initialized project `DARWIN` and environment `Arena` and confirmed the warehouse returned `connected`.

- Experiment 3 enrolled 180 distinct identities. Flagsmith returned 101 control exposures with 25 simulated conversions and 79 challenger exposures with 60 simulated conversions.
- The result API returned `chance_to_win` = `0.9998590048413465` for the challenger. The exposure and conversion counts matched the traffic generator. These were simulated outcomes with deliberately different conversion probabilities.
- Completed via `POST experiments/3/complete/` with the challenger variant ID. Twelve fresh identity evaluations all returned `simulation-challenger`.
- The running experiment applied an experiment rollout even though the CLI accepted an environment-default write. Darwin guards its own releases against an active round and verifies actual runtime values after every rollout.
- Two preliminary spike experiments were closed with a control decision before traffic. The standalone commands to repeat the spike are `python -m backend.flagsmith_spike run` and `python -m backend.flagsmith_spike complete <id> <flag> <variant-id>`.
- The Docker isolation probe verified a disconnected network namespace, read-only root and input mount, unprivileged execution, dropped capabilities, one CPU, 128 MiB of memory, zero swap, a 32-PID limit and a deadline for runaway code. A valid solution passed, an incorrect one failed pytest and a solution importing `socket` hit the guardrail.

The Flagsmith API needs per-arm data to publish probabilities. The official [experiment analysis docs](https://docs.flagsmith.com/experimentation/analyse-an-experiment) specify 50 identities and five conversions per arm for occurrence metrics.
