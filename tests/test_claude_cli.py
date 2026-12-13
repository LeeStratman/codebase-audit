"""Finding the Lattice plugin Claude Code loads (lib/claude_cli.py, lattice_version).

Run: .venv/bin/python -m unittest discover -s tests
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
import claude_cli  # noqa: E402

SKILL = "architecture-compass"


class LatticeVersionTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        patcher = mock.patch("claude_cli.Path.home", return_value=self.home)
        patcher.start()
        self.addCleanup(patcher.stop)

    def plugin(self, root, name="lattice", version="2.1.0", skill=SKILL):
        (root / "skills" / skill).mkdir(parents=True)
        (root / "skills" / skill / "SKILL.md").write_text("---\nname: x\n---\n")
        (root / ".claude-plugin").mkdir()
        (root / ".claude-plugin" / "plugin.json").write_text(json.dumps({"name": name, "version": version}))

    def test_a_marketplace_install_is_named_by_its_folder(self):
        self.plugin(self.home / ".claude/plugins/cache/market/lattice/2.0.3")

        self.assertEqual(claude_cli.lattice_version(SKILL), "2.0.3")

    def test_a_plugin_synced_from_claude_ai_is_found_by_its_manifest(self):
        self.plugin(self.home / ".claude/plugins/synced/account/plugin-id")

        self.assertEqual(claude_cli.lattice_version(SKILL), "2.1.0")

    def test_another_synced_plugin_with_the_same_skill_name_is_not_lattice(self):
        self.plugin(self.home / ".claude/plugins/synced/account/other", name="not-lattice")

        self.assertIsNone(claude_cli.lattice_version(SKILL))

    def test_a_lattice_without_the_skill_is_not_enough(self):
        self.plugin(self.home / ".claude/plugins/synced/account/plugin-id", skill="review")

        self.assertIsNone(claude_cli.lattice_version(SKILL))


if __name__ == "__main__":
    unittest.main()
