# Darwin PatchReplay

PatchReplay compares a serving coding-agent strategy with a proposed upgrade on repository bugs. Start with Click's help-rendering regression. The `--help` path compared a default object to an empty string, and the object's equality method raised for string operands. The merged regression covers that case and the real empty-string case. [Click issue #3298](https://github.com/pallets/click/issues/3298) · [Merged PR #3299](https://github.com/pallets/click/pull/3299)

## Recorded upgrade decision

On November 28, 2026, Darwin verified the historical fail/pass behavior for five Click bugs. Both strategies used `qwen2.5-coder:3b`, seed `417`, temperature `0`, and an `850` completion-token ceiling. An identical single-line editor was available to both strategies on the public walkthrough case. The three sealed cases used the shared source-window editor.

| Evidence from `replay-35c10ab852f2` | Current | Challenger |
| --- | ---: | ---: |
| Public paired bugs fixed | 1 / 2 | 1 / 2 |
| Sealed distinct bugs fixed | 0 / 3 | 0 / 3 |
| Sealed attempts that broke required existing checks | 1 | 1 |
| Flagsmith randomized verified fixes | 33 / 68 attempts | 27 / 52 attempts |
| Completion tokens per verified randomized fix | 103.67 | 89.15 |
| Completion tokens on the saved #3299 patch | 22 | 24 |

Both fixed #3299, and neither fixed #3865. The paired reports found zero gains and zero lost fixes on both splits. Flagsmith returned a 63.85% win probability for the challenger, below the frozen 95% threshold. The sealed evaluation also showed no gain. Darwin completed the experiment on control and verified that `darwin_patch_strategy` continued serving `patch-current` to ordinary identities. The closure records the policy as the actor. [Experiment #46](http://localhost:8100/project/1/environment/54YbjqCXAtowN5YUD5hZFe/experiments/46) · [Captured evidence](replays/experiment-46.json)

The repeatability table shows 33/33 current and 27/27 challenger successes on #3299, and 0/35 and 0/25 on #3865. The two arms saw different counts of each bug, which accounts for the difference in their aggregate pass rates.

Download the [current patch bundle](replays/click-3299-current.zip) or the [challenger patch bundle](replays/click-3299-challenger.zip). Both bundles reproduce the pass with the same test command and pinned dependencies.

## Walk through a comparison

1. Open [PatchReplay](http://127.0.0.1:5173/#patchreplay). Pick the public bug and expand **Historical verification output** to see the exact pytest failure before the fix and the pass on the merged revision.
2. Inspect the two strategy panels. **Rerun test** applies the saved patch to the same Git-pinned source and invokes the evaluator without another model call. **Export replay** archives source, patch, protected tests, model settings, runner lock files, and observed output. From Darwin, run `python -m backend.patchreplay.cli rerun-bundle <file.zip>` using the built runner image.
3. Click the outcome counts to inspect their bugs. The paired report gives each bug one vote. The sealed report becomes inspectable after both strategies complete all reserved pairs.
4. Open **Release decision**. Randomized Flagsmith traffic repeats public bugs under distinct identities and uses `task_passed` only when the historical regression and required existing tests pass. The Counts, Win probability, and Completion tokens per verified fix rows use randomized traffic. **Public paired fixes** and **Sealed fixes** come from separate runs.
5. A reviewer can retain the current version or approve an eligible challenger using the local reviewer token. Darwin stores the review before writing the flag and verifies ordinary identities after the change. The ledger shows the decision, reviewer, timestamp, and before/after flag values. `python -m backend.patchreplay.cli close-ineligible <run-id>` concludes a reconciled, policy-blocked experiment on its existing control. That closure is recorded as a policy action and still accepts a human retention record.

## Method

Darwin verifies each PR's first parent, materializes the Python package in a read-only runner checkout, and uses the merged regression test plus relevant existing tests from the base revision. Test directories are mounted separately. The provider receives the problem and selected pre-fix source windows, with no repository tools, test files, Git history, or network access through the executor. Both arms share the same model, generation settings, editable windows, output schema, and token ceiling. The sealed bugs are disjoint from public and randomized cases, and the strategy prompts and criteria are frozen before any attempts. Public upstream bugs may already appear in a model's pretraining data.

PatchReplay targets the Python files and tests registered in its Click manifest. It does not clone or run arbitrary repositories through the API. The checks cover relevant upstream tests under the selected environment. The runner pins dependencies, disables networking, mounts source and tests read-only, and distinguishes unresolved runner failures from incorrect patches. Candidate code and pytest run inside the same container, so passing these checks is evidence about the selected tests. Completion-token cost divides all reported trial tokens in an arm by its verified fixes, including tokens spent on failures. [Flagsmith experiment setup](https://docs.flagsmith.com/experimentation/set-up-with-a-coding-agent)
