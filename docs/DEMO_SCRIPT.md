# DARWIN demo · 2 minutes 35 seconds

| Time | Show | Say |
| --- | --- | --- |
| 0:00–0:20 | Open Arena and point at the current champion. | “Changing an agent prompt is a release. DARWIN gives that change an experiment, a decision and an audit trail.” |
| 0:20–0:35 | Open Lineage and inspect G04 and G05. | “Ollama generated G04 from six failed arena tasks. G05 tests a bounded coding prompt and a pinned 3B model. Each genome records its parent, model, prompt and rationale.” |
| 0:35–1:05 | Select the standard-budget arena. Open Flagsmith and show experiment 9's exposures and pass metric. | “Flagsmith assigned the 480 preplanned trials. Ollama generated Python and isolated pytest checked it. G05 cleared the 95% quality gate with a 98.15% win probability.” |
| 1:05–1:35 | Open the [isolated budget Selection view](http://127.0.0.1:8010/#selection). Point to the decision and the token-budget line. | “Flagsmith experiment 44 reconciled 600 real trials. G07 had a 98.81% chance of beating control and cleared the sandbox checks. Its 120.0 tokens per task exceeded the 64-token cap, so the live policy blocked it.” |
| 1:35–2:05 | Open [Releases](http://127.0.0.1:5173/#releases) and show G05's holdout table and recorded approval. | “G05 passed 20 of the 30 reserved tasks. G01 passed 18. Each model ran the same tasks once. All holdout checks passed, and the mutation audit references arena trials exclusively.” |
| 2:05–2:35 | Show the applied promotion and rollback in the release ledger. Point to the current champion and G05's former-champion status in Lineage. | “After human approval, the same Flagsmith flag switched ordinary traffic to G05. A real runtime response passed the sandbox smoke test. The approved rollback restored G01, and a new runtime request confirmed the change without a redeploy.” |
