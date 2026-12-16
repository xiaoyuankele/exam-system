"""Cross-check original exercises against the same catalog and parser as the app."""

import json
import unittest
from collections import defaultdict
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from backend.bank_parser import parse_archive


CONTENT = Path(__file__).resolve().parents[1] / "content"


def content(name):
    return json.loads((CONTENT / name).read_text(encoding="utf-8"))


class ContentTests(unittest.TestCase):
    def test_catalog_alignment(self):
        groups = content("outline.json")
        cards = content("recall.json")
        prompts = content("review-prompts.json")
        categories = [g["category"] for g in groups]
        topics = [t for g in groups for t in g["topics"]]
        self.assertCountEqual(categories, list(prompts))
        self.assertCountEqual(topics, list(cards))
        self.assertEqual(len({c["question"] for c in cards.values()}), len(cards))
        for name, card in cards.items():
            self.assertTrue(card["question"].strip() and card["reference"].strip(), name)
        for category in categories:
            self.assertTrue(prompts[category].strip(), category)

    def test_starter_exercises_leave_fresh_material_for_retesting(self):
        raw = BytesIO()
        with ZipFile(raw, "w") as pack:
            pack.writestr("资料分析.md", (CONTENT / "analysis-starter.md").read_bytes())
        paper, questions, issues, _ = parse_archive(raw.getvalue())
        self.assertFalse(issues)
        self.assertIn("原创", paper)
        self.assertEqual([q["number"] for q in questions], list(range(1, 25)))
        self.assertEqual(len({q["qid"] for q in questions}), len(questions))
        self.assertEqual("".join(q["answer"] for q in questions), "BCAADDCBDBABADCCCBDAADAB")
        topics = {t for g in content("outline.json") if g["module"] == "资料分析" for t in g["topics"]}
        materials = defaultdict(set)
        for question in questions:
            self.assertIn(question["source_tag"], topics)
            self.assertTrue(question["explanation"].strip())
            self.assertEqual(len({o["text"] for o in question["options"]}), 4)
            materials[question["source_tag"]].add(question["material"]["text"])
        self.assertEqual(len(materials), 8)
        self.assertEqual({len(texts) for texts in materials.values()}, {3})


if __name__ == "__main__":
    unittest.main()
