"""SPIKE — throwaway, not production code. M0 preset registry (trusted, closed vocabulary)."""

# region name -> (player slot, region role, max words)
LAYOUTS = {
    "title_hook": {"purpose": "Opening slide: a title and a hook question or motivating fact.",
                   "regions": {"title": ("top", "title", 8), "body": ("body", "explanation", 28), "caption": ("bottom", "caption", 14)}},
    "explain_visual": {"purpose": "Explain one idea: short text on the left, a visual (chart, code, formula) on the right.",
                       "regions": {"title": ("top", "title", 8), "text": ("left", "explanation", 22), "visual": ("right", "diagram", 22), "caption": ("bottom", "caption", 14)}},
    "dialog": {"purpose": "Two characters (glint left or right, echo the other side) talk; their lines show as speech bubbles.",
               "regions": {"title": ("top", "title", 8), "caption": ("bottom", "caption", 14)}},
    "worked_example": {"purpose": "Two columns: the problem or setup on the left, the solution steps on the right.",
                       "regions": {"title": ("top", "title", 8), "left": ("left", "example", 20), "right": ("right", "example", 20), "caption": ("bottom", "caption", 14)}},
}
VISUAL_REGIONS = {"title_hook": ["body"], "explain_visual": ["visual"], "dialog": [], "worked_example": ["left", "right"]}
BACKGROUNDS = {"classroom": "Warm classroom paper tones.", "lab": "Cool blue laboratory tones."}
CHARACTERS = {"glint": "Guide, teaches.", "echo": "Learner, asks questions."}
POSES = ["stand", "point", "think"]
EXPRESSIONS = ["neutral", "happy", "thinking", "surprised"]
ANIMATIONS = {"fade": "enter: fade in", "rise": "enter: rise up while fading in", "pop": "enter: scale pop",
              "typewriter": "enter: text revealed left to right (text elements)", "highlight": "emphasis: flash highlight",
              "chart-grow": "motion: bars grow from zero (chart elements only)"}
DURATIONS = {"fast": 300, "normal": 600, "slow": 1000}
TRANSITIONS = ["fade", "slide"]
CHECKPOINTS = ["guess-first", "explain-why", "free-recall"]
STYLES = ["normal", "code", "math"]
POSITIONS = ["left", "right"]
MAX_SLIDE_WORDS = 40          # ADR 0027 teaching core
MAX_LINE_WORDS = 14           # dialog line
MAX_NARRATION_WORDS = 120
MS_PER_WORD = 420

def catalog():
    """Compact catalogue the model sees: id and purpose, never markup."""
    return {
        "layout": {k: {"purpose": v["purpose"], "regions": {r: f"<= {m} words" for r, (_, _, m) in v["regions"].items()},
                       "visual_regions": VISUAL_REGIONS[k]} for k, v in LAYOUTS.items()},
        "background": BACKGROUNDS, "character": {k: {"purpose": v, "poses": POSES, "expressions": EXPRESSIONS} for k, v in CHARACTERS.items()},
        "animation": ANIMATIONS, "transition": TRANSITIONS, "checkpoint": CHECKPOINTS,
        "widget": {"chart.bar": "bar chart: data.x labels (<=6), data.y numbers, label"},
    }
