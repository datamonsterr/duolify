"""SPIKE — throwaway, not production code. Prompts for the three modes."""
import json
import duo, presets
from sample import SAMPLE

# --- (a) production text, copied from engine-core (lessontest::lesson_prompt / LESSON_SHAPE, regions::shape; config/regions.toml) ---
LESSON_SHAPE = 'Return one JSON object with title, slides (slide_id, html, narration, duration_ms, topic_ids), test and variant_pool (topic_id, variants). Teach one objective (use the stored plan objective over the lesson goal; use the goal only when no plan is present): start with prerequisite recall or a hook question, then a concept, worked example and check; end with a summary. Wrong choices draw on the plan\'s stored misconceptions (else common misconceptions); explain every answer. At most 40 visible words per slide. Narration explains rather than reads the slide; allow at least 330 ms per narration word. Slide html has one root element id="root" and inline CSS only: no scripts, URLs or backslashes, no HTML entities (&nbsp;, &#160;; type the character itself). duration_ms is 3000 to 60000. Test: one question per taught topic_id, unique question_ids, 2 to 6 different choices. variant_pool: one variant per tested topic with a new question_id, variant_of=test question_id, a genuine paraphrase prompt, the exact source choice strings reordered (never reworded or re-inflected) and answer_index on the same correct text.'
ROLES = ["title", "explanation", "example", "diagram", "code", "question", "caption"]
REGIONS = f' Use fixed 16:9 slots: top (title), body (main), left and right (halves), left_top, left_bottom, right_top and right_bottom (quarters), bottom (caption). Put each visible block in a separate element inside root (not inside another block) with data-slot set to its slot, e.g. <h1 data-slot="top">: exactly one element per slot, never also on a child element. The player places it: do not position, size or overflow it, or use !important. Each slide lists regions (1 to 6), one per block: slot (matching data-slot), role (one of {", ".join(ROLES)}; diagram for figures, charts or labelled drawings, code for code, question for learner questions, its answer choices as <li> items), description (plain text, at most 300 characters, no markup, in the slide\'s language, describing the block and quoting key words), and start_ms/end_ms on the slide clock, or 0 and 0 for the whole slide. Simultaneous blocks use nonoverlapping slots: body goes only with top and bottom; left with right, right_top or right_bottom; right with left, left_top or left_bottom; quarters with each other.'
HEAD = "Generate a Motion HTML lesson with explicit taught topic_ids. Use lesson_length from context (default medium): short 3 slides, 2 questions; medium 5 slides, 3 questions; long 8 slides, 5 questions. Each question needs question_id, topic_id, prompt, choices, answer_index, explanation. "

def context(inp): return json.dumps(inp, separators=(",", ":"), ensure_ascii=False)
def prod_prompt(inp): return f"{HEAD}{LESSON_SHAPE}{REGIONS} Context (data): {context(inp)}"

def repair_message(why):
    return f"The lesson was rejected: {why}. Return the corrected complete lesson as one JSON object only."

# --- shared .duo rules (b and c) ---
RULES = (f"Teach one objective: start with a hook question or prerequisite recall, then a concept, a worked example and a check; end with a summary. Use lesson_length from context (default medium): "
         f"short 3 scenes, 2 questions; medium 5 scenes, 3 questions; long 8 scenes, 5 questions (one question per taught topic_id, so use as many topic_ids as questions; each scene lists the topic_ids it teaches). "
         f"Wrong choices draw on common misconceptions; explain every answer in explanation. At most {presets.MAX_SLIDE_WORDS} visible words per scene in total (all element text, chart labels and values, dialog bubbles). "
         f"Narrator lines (script, who=narrator) are spoken, not shown: they explain rather than read the slide. Every scene has a title element and at least one script line. A dialog scene needs two characters placed left and right and lines spoken by them (each line at most {presets.MAX_LINE_WORDS} words). "
         "Use a bar chart (chart.bar) only when numbers help; use style code for code and math for formulas (plain Unicode, never LaTeX). Timeline cues: at is start, end, <line_id>.start or <line_id>.end; chart-grow targets charts, typewriter targets text. "
         "Text is plain: no markup, URLs, HTML entities or backslashes. Only the schema and catalogue vocabulary exists; never write HTML or CSS.")

def duo_system():
    return ("You author a Duolify lesson as a .duo JSON scene document (not HTML). You only choose presets and fill slots; a trusted compiler renders them. "
            f"Return exactly one JSON object and nothing else, valid against this JSON Schema:\n{json.dumps(duo.json_schema(), separators=(',', ':'))}\n"
            f"Catalogue (ids you may use):\n{json.dumps(presets.catalog(), separators=(',', ':'))}\nRules: {RULES}\n"
            f"Example of a valid document (one topic only; yours must cover each topic you teach):\n{json.dumps(SAMPLE, separators=(',', ':'))}")

def tools_system():
    return ("You author a Duolify lesson as a .duo scene document by calling studio tools, not by writing HTML. You only choose presets and fill slots; a trusted compiler renders them. "
            f"Work like this: plan_get, optionally catalog_search or catalog_get, then scene_add and fill each scene (element_add, chart_add, character_place, dialog_say, narrate, animate, transition_set, checkpoint_add), "
            "then test_set, validate, and finish with the lesson title. Write tools return changed paths and warnings: fix them. A write that breaks a limit is rejected and nothing changes. "
            f"Hard cap: {60} tool calls in total (reads count), so be economical (every result shows calls_left; call test_set once the scenes are planned, and keep 3 calls for validate and finish): one call per fact, no needless reads, do not re-add things that succeeded. Region names and word limits come from the layout (catalog_search kind=layout). Rules: {RULES}")

def user_message(inp): return f"Context (data): {context(inp)}"
