"""SPIKE — throwaway, not production code. A valid sample .duo lesson (tests, and the example in the (b) prompt)."""
import copy

SAMPLE = {
    "schema": "duolify.studio/lesson@m0",
    "title": "Why ice floats",
    "scenes": [
        {"id": "s1", "layout": "title_hook", "background": "classroom", "topic_ids": ["density"],
         "elements": [{"id": "e1", "region": "title", "text": "Why does ice float?"},
                      {"id": "e2", "region": "body", "text": "Ice is solid water. Shouldn't it sink like a stone?"}],
         "cast": [], "script": [{"id": "l1", "who": "narrator", "say": "Picture an ice cube bobbing in your drink. Why does it stay on top?"}],
         "timeline": [{"at": "start", "do": "rise", "target": "e2"}], "transition_out": "fade"},
        {"id": "s2", "layout": "explain_visual", "background": "lab", "topic_ids": ["density"],
         "elements": [{"id": "e1", "region": "title", "text": "Density decides"},
                      {"id": "e2", "region": "text", "text": "Less dense things float on denser liquids."},
                      {"id": "c1", "region": "visual", "widget": "chart.bar", "data": {"x": ["water", "ice"], "y": [1.0, 0.92]}, "label": "Density g/cm3"}],
         "cast": [], "script": [{"id": "l1", "who": "narrator", "say": "Density is mass per volume. Water is 1.0. Ice is only 0.92, so it floats."}],
         "timeline": [{"at": "l1.start", "do": "chart-grow", "target": "c1", "dur": "slow"}, {"at": "l1.end", "do": "highlight", "target": "e2"}], "transition_out": "slide"},
        {"id": "s3", "layout": "dialog", "background": "classroom", "topic_ids": ["density"],
         "elements": [{"id": "e1", "region": "title", "text": "Ask the guide"}],
         "cast": [{"ref": "glint", "pos": "left", "pose": "point", "expr": "happy"}, {"ref": "echo", "pos": "right", "pose": "think", "expr": "thinking"}],
         "script": [{"id": "l1", "who": "echo", "say": "So ice is lighter than water?", "expr": "thinking"},
                    {"id": "l2", "who": "glint", "say": "Per cup, yes. It takes more room.", "expr": "happy"}],
         "timeline": [], "transition_out": "fade"},
        {"id": "s4", "layout": "worked_example", "background": "lab", "topic_ids": ["density"],
         "elements": [{"id": "e1", "region": "title", "text": "Worked example"},
                      {"id": "e2", "region": "left", "text": "Ice: 9 g in 10 cm3. Water: 10 g in 10 cm3."},
                      {"id": "e3", "region": "right", "text": "9 / 10 = 0.9 is less than 1.0, so it floats.", "style": "math"}],
         "cast": [], "script": [{"id": "l1", "who": "narrator", "say": "Divide mass by volume. Nine over ten is point nine, below water, so the ice floats."}],
         "timeline": [{"at": "l1.start", "do": "typewriter", "target": "e3"}], "checkpoint": {"kind": "guess-first"}, "transition_out": "fade"},
        {"id": "s5", "layout": "title_hook", "background": "classroom", "topic_ids": ["density"],
         "elements": [{"id": "e1", "region": "title", "text": "Summary"},
                      {"id": "e2", "region": "body", "text": "Lower density than the liquid means floating."}],
         "cast": [], "script": [{"id": "l1", "who": "narrator", "say": "Remember: lower density than the liquid means it floats."}],
         "timeline": [], "transition_out": "fade"},
    ],
    "test": [{"question_id": "q1", "topic_id": "density", "prompt": "Why does ice float on water?",
              "choices": ["It is less dense", "It is colder", "It is heavier", "It has air inside"], "answer_index": 0,
              "explanation": "Ice is less dense than liquid water, so it floats."}],
    "variant_pool": [{"topic_id": "density", "variants": [
        {"question_id": "q1v", "variant_of": "q1", "prompt": "What makes ice stay on top of water?",
         "choices": ["It is colder", "It is less dense", "It is heavier", "It has air inside"], "answer_index": 1}]}],
}

def sample():
    return copy.deepcopy(SAMPLE)
