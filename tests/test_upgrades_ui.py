"""Run Node UI contract tests for dataset curation, writing audit, venue pack, and Electron hooks."""
from pathlib import Path
import shutil
import subprocess
import unittest


class UpgradesUiTests(unittest.TestCase):
    def test_upgrades_ui_contracts(self):
        node = shutil.which('node')
        if not node:
            self.skipTest('node not available')
        script = Path(__file__).with_name('test_upgrades_ui.js')
        result = subprocess.run([node, str(script)], capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
