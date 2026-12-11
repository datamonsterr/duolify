# Course Studio authoring (M2a)

Set `STUDIO_AUTHORING=true` on the Engine to use Studio in the existing `GenerateLesson` RPC. The flag defaults to false. The live Engine requires promotion evidence for both Studio eval tasks and Lesson tests. The default Z.ai route uses `glm-5.3-flash` with low reasoning effort. The generated Slide count follows Lesson length. The normal Lesson test and Retry variant envelope meters the separate assessment pass. Studio composition is platform-funded during this pilot.

The model uses `course_style`, `lesson_add`, `scene_write`, `validate` and `finish`. `course_style` selects presets and sets the recurring joke or example. `lesson_add` starts the requested Lesson. Repeated setup calls with the current values return the existing state and the next action without adding an op. `scene_write` writes one whole Scene. Studio assigns element IDs, numbers dialogue lines from `d1` in bubble order and assigns practice holds. Tool results report changed JSON Pointer paths, errors and warnings. Scene numbering errors include the next valid index, and unknown IDs include the choices for the slot. Successful writes are recorded in order and identical call IDs return the original result.

The loop allows up to 60 tool calls, 20 model turns, 100,000 cumulative input tokens, 6,000 output tokens and 150 seconds per Lesson. The RPC also caps composition at two thirds of the time remaining in the generation quote to reserve time for assessment. In live run 48730437478, the p95 Lesson-average turn time was 6.42 seconds among finished Lessons and 8.21 seconds among timed-out Lessons. These estimates divide each Lesson's wall time by its model-turn count. At the overall p95 of 18 turns, the slower rate corresponds to about 148 seconds. The time-to-first-playable gate remains 120 seconds at p50. Eval reports now record time for each model turn.

The loop returns malformed function arguments as a tool error under the original call ID and writes valid empty JSON into the replayed history. A truncated completion gets one retry with instructions to write a single short Scene. A provider rejection of replayed messages gets one retry using the saved draft. Both retries count toward the original limits. [Z.ai function calling](https://docs.z.ai/guides/capabilities/function-calling), [Z.ai chat completion](https://docs.z.ai/api-reference/llm/chat-completion).

Unrecovered failures or timeouts can use layout defaults. Studio keeps usable Scenes, fills missing ones and inserts a key-point tap reveal in gaps in the practice cadence. The RPC projects the compiled bundle into the existing Slide payload with trusted formula fonts and in-Slide practice. The API checks the practice runtime against its pinned digest before publishing.

Course drafts and their op logs live for one generation request. The RPC derives a stable running-example line from the Course title in this milestone. An authoring session with a previous draft reuses its Course Memory directly. Persistent Course Memory and API op-log writes belong to M2b.

The Engine batches `studio_tool_called` and `studio_lesson_built` through its PostHog transport. The build event and eval output include a redacted provider reason with HTTP status, numeric provider code and a fixed message when available. Analytics carry identifiers, reason codes, counts and timings. They carry no prompts, Slide text or Learner responses.

## Evaluation

`mise run engine:eval` evaluates scripted `studio_build` and `studio_selfcorrect` cases across 20 briefs. Each row builds two Lessons so the checks can verify reuse of the running example. Repair cases insert a rejected preset ID and score recovery within the same authoring loop. Offline reports mark the player render check as skipped.

Live eval uses Chromium to run the [player render check](render-check.md) on each model-built Lesson at both stage sizes. Its summary reports the pass rate among checked Lessons. Any failing Lesson fails its eval case. The workflow installs and checks Chromium before the run. Local live eval records a skip if Chromium is unavailable.

Once the workflow is on the default branch, dispatch the live Z.ai eval on the branch you want to evaluate. A positive limit runs a smaller diagnostic sample with the deterministic case checks.

```sh
gh workflow run studio-eval-live.yml --ref <branch> -f budget_usd=1.0 -f limit=0
```

Download the `studio-eval-live` artifact for the JSON and Markdown reports and three sample Lesson folders. Short runs with fewer than three available live Lessons fill the remaining slots from the stub provider. Each folder's `sample.json` records its source and whether authoring fell back to defaults. See the [golden set instructions](../../evals/README.md#course-studio-generation-briefs-m2a) for promotion requirements.

## Compile a sample for screenshots

Use an empty output directory. Omit `--report` to run the offline stub, or point it at a Studio eval report such as the artifact's `latest.json`.

```sh
mise run studio:sample -- --out evals/reports/sample
mise run studio:sample -- --report evals/reports/latest.json --out evals/reports/report-sample
mise exec -- python3 -m http.server 8000 --bind 127.0.0.1 --directory evals/reports/sample
```

Open `http://127.0.0.1:8000/` and follow a Slide link from the sample index. Serve each sample folder as its own root so its fonts load. To serve on a different port, pass the matching loopback URL via `--asset-origin`. The Lesson manifest is under `lessons/<lesson-id>/manifest.json`.
