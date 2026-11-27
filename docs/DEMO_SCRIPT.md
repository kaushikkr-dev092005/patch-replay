# DARWIN demo · 2 minutes 35 seconds

| Time | Show | Say |
| --- | --- | --- |
| 0:00–0:20 | Open Arena and point at the current champion. | “Changing an agent prompt is a release. DARWIN gives that change an experiment, a decision and an audit trail.” |
| 0:20–0:35 | Open Lineage and select G01, then its child G04. | “The strategies share fixed inference settings. Ollama generated G04 using six failed arena tasks. Lineage records the parent, prompt and rationale.” |
| 0:35–1:05 | Select generation 1 in Arena. Open Flagsmith and show experiment 5's exposures and pass metric. | “Flagsmith assigned all 210 trial identities. Ollama generated Python, isolated pytest scored it, and Flagsmith joined each conversion to its exposure. The sample size was fixed in advance.” |
| 1:05–1:35 | Show generation 1's guardrail rejections and switch Selection to generation 2. Point to the token-budget line. | “G04 averaged 87.5 completion tokens per task. Its chance to beat G01 was 26.6%, below the 95% gate. The result was inconclusive and G01 stayed champion.” |
| 1:35–2:05 | Show the empty Releases queue and the corresponding audit entries. | “These results leave the holdout gate closed. An eligible candidate would run on 30 separate tasks before a reviewer can approve it. DARWIN records who approved, when, and their notes before it changes the flag.” |
| 2:05–2:35 | Show the labeled Flagsmith integration spike in the experiment log. Point to the rollout and rollback verification. | “This simulation verified the Flagsmith rollout and the same-flag rollback with fresh identities. In the measured rounds, G01 stayed live.” |
