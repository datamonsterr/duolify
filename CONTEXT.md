# Duolify glossary

One term, one meaning. Use these words in code, specs and UI copy.

| Term | Meaning |
|---|---|
| **Learner** | A signed-in person who takes courses. |
| **Course** | A long-term learning track on one topic (like one language in Duolingo). A learner can enroll in many courses. |
| **Course outline** | The generated structure of a course: units and lesson titles with goals. Generated first, before any lesson content. |
| **Lesson plan** | Per-lesson teaching plan made once by the Course planner: objective, key points, prerequisites, misconceptions, example idea, review targets. Immutable. |
| **Course planner** | The paid outline step: keeps the confirmed Course outline unchanged and adds one Lesson plan per lesson. |
| **Lesson length** | Per-course setting `short`, `medium` or `long` that sets slides and test questions per generated lesson. |
| **Review question** | A stored question from an earlier lesson added to a lesson test. Non-gating: it never blocks a pass. |
| **Unit** | An ordered group of lessons inside a course. |
| **Lesson** | One short learning session. Content is a deck of slides plus a lesson test. Generated when the learner reaches it under Gated generation, except builder previews and approved builder prebuilds (ADR 0033); access still requires the preceding test pass. |
| **Slide** | One small, self-contained Motion HTML document that plays an animation of a few seconds and can pause, replay and step. A lesson has many slides. |
| **Motion HTML** | HTML + CSS + JS animation content, rendered live in a sandboxed webview. Never rendered to MP4. |
| **Slide manifest** | JSON that lists a lesson's slides, durations, assets and checkpoints. It never carries assignments. |
| **Lesson test** | Quiz at the end of a lesson. The learner passes only by answering every question correctly. A wrong answer shows the correction, then a *retry variant* is queued. |
| **Lesson assignment** | A mid-lesson exercise or the Lesson test, stored in the Lesson assignment document (one versioned JSON document per Lesson, outside the Slide bundle) and shown over the paused Slide at its anchored Slide and time. |
| **Review** | Daily session of due questions from earlier lessons across courses, scheduled per topic (successive relearning). Uses stored questions only; no Credits. |
| **Interaction card** | Native, skippable card at a slide checkpoint: Guess first, Explain why or Free recall. Never gating. |
| **Practice widget** | Ungraded interactive moment compiled into a Studio Slide (tap-reveal, flip cards, drag-match, quick check, predict). Never scored, stored or gating (ADR 0032). Graded items are Lesson assignments. |
| **Cast role** | `host`, `sidekick` or `guest` in a Studio scene. The compiler binds it to the Learner's Characters or the Default cast. |
| **Motion timeline** | Declarative per-slide list of animation steps (closed effects, element ids, narration cues) played by the trusted player runtime. |
| **Scene document** | Versioned `.duo` JSON for one Course version. Holds authored scenes, cast, motion cues and assignment pointers for trusted compilation. |
| **Preset** | Versioned, Designer-authored Studio data for a visual, motion, layout, Character or storyline choice. A scene references the exact preset version. |
| **Preset registry** | Versioned catalogue of Studio presets, fixture scene documents and screenshot baselines. |
| **Style Lock** | A Course version's Style Pack snapshot, including visual choices, cast and voices, motion grammar and pacing. Each change starts at a future Lesson. |
| **Retry variant** | A paraphrased question on the same topic as a missed question, with paraphrased answer choices. Asked later in the same lesson test; it must be answered correctly to pass. |
| **Gated generation** | The engine generates lesson N+1 only after the learner passes lesson N's test. Approved Course builder Courses may prebuild remaining Lessons (ADR 0033); access to N+1 still requires passing N. |
| **Course preview** | Example slides and a sample outline shown before the learner commits to generating a course. |
| **Course builder** | The four-stage Course creation flow: Guided questions, Details, Plan & create, Preview & refine. Plans, Create and bounded Lesson 1 previews/revisions are intended to be free until explicit Approve; Approve prebuilds the remaining Lessons with test-pass-gated access (ADR 0033; E12 sign-off open). |
| **Builder session** | A learner-owned, server-authoritative record of builder answers, typed turns, Checkpoints, plan/job/Course references and selected preview version, resumable across devices. Unapproved sessions and their created Courses/previews expire after 30 days of Learner inactivity. |
| **Lesson preview version** | An immutable complete Lesson 1 deck, test, retry pool, manifest and Cast snapshot bound to a builder plan revision, optionally derived from an explicit base version with a structured diff. Preview playback grants no completion or XP; Approve binds the explicitly selected nonstale version. |
| **Checkpoint** | An editable builder input or milestone with authoritative answer revision, done/now/next state and dependency status. Upstream edits retain valid later answers and mark dependent outputs for re-check. |
| **XP** | Points earned by completing lessons. Drives leagues and daily goals. |
| **Streak** | Count of consecutive days with at least one completed lesson. |
| **Streak freeze** | Item that preserves a streak for one missed day. Earned by effort (streak milestones), applied automatically on a missed day. |
| **Friend streak** | Shared streak between two learners; it grows when both complete a lesson on the same day. |
| **Credits** | Balance that pays for AI features (generation, chat, notes, narration). Stored in an append-only ledger. Effort is never rewarded with credits. |
| **Daily free credits** | Credits granted every day to every learner, sized to cover 3 quick notes and 5 to 8 tutor chat messages. They expire at the end of the day and are spent before purchased credits. |
| **Check-in Credits** | Non-expiring attendance Credits from the first authenticated app open of a local day: 150 daily plus 250 once on the first check-in (400 on day one), banked with a 1,050 regular-grant cap. Fund all AI actions after eligible Daily free credits and before paid Credits. Attendance is not Lesson effort. |
| **Subscription** | Paid monthly or yearly plan that grants a monthly credit allowance and extra benefits (see the monetization epic). |
| **Narration** | Spoken audio for a Slide, generated from the Slide's narration text by a Narration provider and played in sync with the Slide. |
| **Narration provider** | An Engine text-to-speech adapter that generates Narration audio and supplies or derives timing for captions. |
| **Curated voice** | A narration voice from the approved no-surcharge set (the default voice plus test fixtures for now). Plus and Pro entitle choosing a non-default one; synthesis still consumes the disclosed narration credits. Changing voice is a new optional synthesis that needs the Learner's explicit consent to a quote; the old voice stays and replays free. |
| **Tutor chat** | Chatbot with context of the whole course, the current lesson, the learner profile and history. |
| **Character** | An original mascot-style lesson persona with a name, bio, backstory, speaking style, appearance and an allowlisted voice. Learners can create and customize their own. |
| **Character spec** | Versioned, schema-validated structured JSON (`CharacterSpec`) describing a Character's appearance, personality, info and voice key. Learner content is treated as data, never system instructions. |
| **Character rig** | Duolify's original parametric SVG template that renders a Character spec with body shape, palette, eyes, mouth, accessories and the expressions idle, happy, sad, thinking and celebrate. |
| **Cast** | The Characters selected for a Course: one main guide and optional supporting Characters, pinned to Character spec versions for each generated Lesson. The main guide is the default Tutor chat persona. |
| **Default cast** | A small set of original built-in Characters used for legacy absent Cast selection or when a selected custom Character cannot safely be used. A schema-v2 builder brief with explicit character_id null uses plain narration instead. |
| **Quick note** | Short learner note, auto-enriched by AI (summary, links, tags), easy to review. |
| **Bookmark** | Saved pointer to a slide or lesson. |
| **Learner profile** | Background, goals and level the learner shares; used as AI context. |
| **Golden set** | Versioned evaluation cases for AI features, stored as a Hugging Face dataset. |
| **Promotion evidence** | The committed live eval report (`evals/promotion/live-report.json`) a deployed engine embeds; a live AI feature runs only when its task passed in it for the same build (ADR 0019). |
| **API** | `services/api`, the Go service that clients call. |
| **Engine** | `engine/`, the Rust service that runs AI agents. Only the API calls it. |
| **AI Gateway** | The authenticated Cloudflare gateway the Engine can use for the configured LLM provider's chat requests (Z.ai or OpenRouter, `LLM_GATEWAY_URL`), with request logging and cache off. Transport only: provenance stays `LLM_BASE_URL`. |
| **Edge Worker** | A Duolify service on Cloudflare Workers for eligible public reads or authenticated Edge chat transport. |
| **Hyperdrive** | The Cloudflare binding that gives the Edge Worker pooled read-only access to eligible public projections in private Postgres over Cloudflare Tunnel. |
| **Durable Object** | A Cloudflare instance that coordinates live chat connections for one Learner session. Go and Postgres own the durable turn records. |
| **Turnstile** | A Cloudflare challenge whose proof the API verifies for protected email-code, sign-up and share preview requests. |
| **Username** | Unique public handle of a learner, used for invites and the friend list. |
| **Friend list** | Learners connected by a mutual, accepted friend request. Friends can see each other's streaks and invite each other to courses. |
| **Course visibility** | One of `private` (only the owner), `link` (anyone with the share link), `public` (listed in the marketplace). |
| **Share link** | URL that opens a course preview and lets the visitor enroll. Revocable by the owner. |
| **Course invite** | Request sent to a username or a friend to enroll in a course. |
| **Marketplace** | Catalog of public courses with search, categories, ratings and reports. |
| **Published course** | A course with visibility `link` or `public`. Its outline and generated lessons are a frozen, versioned snapshot that enrolled learners reuse. |
| **Course copy** | A learner's own enrollment in a published course. It reuses published lessons until the learner steers it; from then on it generates its own lessons. |
| **Course steering** | Learner instructions added during learning (for example "more examples in Go", "skip history") that shape future lesson generation and, on request, the remaining outline. Past lessons do not change. |
| **Course instruction** | One saved steering entry: text, scope (`next lesson`, `rest of course`) and time added. |
| **Pricing config** | Versioned configuration that holds every credit price, daily free credit amount, credit pack and subscription tier. Changed without a code deploy. |
| **Action quote** | An immutable, expiring snapshot of an AI action's Pricing version, eligibility, model/input bounds and separate content/audio credit ceilings. Accepting it records consent only; it does not reserve Credits or start provider work. |
| **Guided chat** | The chat presentation of a task flow: the guide asks fixed scripted questions as bubbles and the Learner answers with inline widgets or free text. Replaces form filling; costs no Credits. |
| **Script** | A typed, versioned, client-bundled module that defines a guided chat: ordered steps, widgets, validation, branches and the existing endpoint it submits to. |
| **Mascot** | The original green robot guide shown as the guided chat's avatar. Its name is **Buo** (display string in the message catalogue). |
| **Skill** | A small, versioned prompt module (at most 150 tokens, one example) loaded on top of a task's always-on core when the request needs it. Stored in `engine/config/skills/<task>.toml`. |
| **Router** | The component that selects which Skills a request loads: rules, then cache, then a decision model, then a safe default set. It sees structured fields only. |
| **Input guard** | The single screening policy for learner-supplied text (core plus per-surface skills): blocks attacks and abuse, flags PII, and answers self-harm text with a safe response instead of a model call. |
