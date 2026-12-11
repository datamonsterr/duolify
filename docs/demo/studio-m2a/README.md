# Course Studio M2A demo

These screenshots show a model built Lesson from the live Studio evaluation, rendered through the app's sandboxed player document in headless Chromium. The practice after image is taken after clicking the first tap reveal card.

- Source run: [studio-eval-live #48758253590](https://github.com/datamonsterr/duolify/actions/runs/48758253590)
- Source commit: `e67f67bf82697bacf08f24d452d42eba609d231a` (`datamonsterr/studio-m2a-agent-loop`)
- Case: `studio-generation-casting-two-scenes`; sample 03, Lesson `lesson-1` (`fallback: false`, player render check passed)
- Captured scenes: dialogue callback in scene 1, tap reveal in scene 3 before and after interaction, and teaching scene 2
- Artifact download: `gh run download 48758253590 -n studio-eval-live -D <download-dir>`
- Render command: `mise run qa:run -- mise run studio:demo -- <download-dir>/studio-samples/03 docs/demo/studio-m2a`

Each scene is captured at 1280×720 and 360×640. The demo task loads the compiled Lesson with the render check loader and mounts `playerSlideDocument` in its opaque player iframe; it does not use a live provider.

The teaching screenshots show the Lesson as compiled at the source commit. That commit predates two fixes: the content-sized highlight panel and the `content.stage_direction` lint, which rejects on-screen text that describes a visual instead of showing it. The sample bundle holds only compiled output, so it cannot be recompiled. A demo from a newer live run will show both fixes.
