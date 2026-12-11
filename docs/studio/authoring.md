# Course Studio authoring (M2a)

Set `STUDIO_AUTHORING=true` on the Engine to use Studio in the existing `GenerateLesson` RPC. The flag defaults to false. The live Engine requires promotion evidence for both Studio eval tasks and Lesson tests. The default Z.ai route uses `glm-5.3-flash` with low reasoning effort. The generated Slide count follows Lesson length. The normal Lesson test and Retry variant envelope meters the separate assessment pass. Studio composition is platform-funded during this pilot.

Studio exposes seven tools. `course_style` selects presets, optionally assigns cast presets by role and sets the recurring joke or example. `lesson_add` starts the requested Lesson. `scene_add` adds or edits scenes. `element_set` replaces the contents of a region with text, a Character or a registered widget. `timeline_add` frames an animation on a region at a time or a dialogue cue. `validate` reports draft problems, and `finish` checks and compiles the Lesson. Preset enums come from the current registry. Studio assigns element IDs, dialogue cues and practice holds. Tool results report changed JSON Pointer paths, errors and warnings. Successful writes are recorded in order and identical call IDs return the original result.

The loop stops at 60 tool calls, 20 model turns, 100,000 cumulative input tokens, 6,000 output tokens or 90 seconds. The RPC reserves time inside its deadline for assessment. A provider failure, timeout or three consecutive malformed calls also triggers layout defaults. Studio keeps usable scenes, fills missing ones and inserts a key-point tap reveal in gaps in the practice cadence. The compiler produces the established Slide bundle. The RPC projects it into the existing Slide payload, embedding its trusted formula fonts. The API checks the compiled practice runtime against its pinned digest before publishing. The RPC uses in-Slide practice because that payload has no generic checkpoint field.

Course drafts and their op logs live for one generation request. The RPC derives a stable running-example line from the Course title in this milestone. An authoring session with a previous draft reuses its Course Memory directly. Persistent Course Memory and API op-log writes belong to M2b.

The Engine batches `studio_tool_called` and `studio_lesson_built` through its PostHog transport. Properties contain identifiers, reason codes, counts and timings. They carry no prompts, Slide text or Learner responses.

## Evaluation

`mise run engine:eval` evaluates scripted `studio_build` and `studio_selfcorrect` cases across 20 briefs. Each row builds two Lessons so the checks can verify reuse of the running example. Repair cases insert a rejected preset ID and score recovery within the same authoring loop.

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
