import json
from functools import cache
from pathlib import Path


@cache
def demo_task() -> dict:
    path = Path(__file__).parent / "fixtures" / "demo.json"
    return json.loads(path.read_text(encoding="utf-8"))


def demo_explanation(question: dict) -> str:
    """Recognize the bundled version even in snapshots saved before explanations existed."""
    fields = ("question_key", "version", "stem", "options", "correct_option_id")
    for demo in demo_task()["questions"]:
        if all(question.get(key) == demo[key] for key in fields):
            return demo["explanation"]
    return ""
