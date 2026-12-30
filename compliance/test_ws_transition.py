import unittest
from unittest.mock import Mock, patch

import guard
import ws_transition


class WorkspaceTransition(unittest.TestCase):
    def setUp(self):
        self.legacy = Mock(require=guard.require, sha=guard.sha, enforce=guard.enforce)
        self.checker = self.legacy.Guard.return_value
        self.checker.policy = {'reviews': {'NOTICE': {'category': 'A'}}}
        self.checker.post.return_value = []
        self.inputs = {path: guard.sha(path.encode()) for path in ws_transition.INPUTS}
        self.original = {path: ('100644', 'old-' + path) for path in self.inputs}
        self.tip = {path: ('100644', path) for path in self.inputs}
        self.history = {ws_transition.BASE: self.original, 'middle': dict(self.tip), 'tip': self.tip}
        self.legacy.tree.side_effect = lambda repo, ref, *paths: self.history[ref]
        self.legacy.git.side_effect = lambda repo, action, *args: (
            b'tip\nmiddle\n' if action == 'rev-list' else args[-1].encode())

    def run_check(self, base=ws_transition.BASE):
        with patch.object(ws_transition, 'INPUTS', self.inputs):
            ws_transition.check(self.legacy, '.', base, 'tip')

    def test_retains_the_legacy_check_and_unrelated_records(self):
        self.run_check()
        self.checker.post.assert_called_once_with('.', ws_transition.BASE, 'tip')
        self.assertEqual(self.checker.policy['reviews']['NOTICE'], {'category': 'A'})
        self.checker.post.return_value = ['unrelated finding']
        with self.assertRaises(ValueError):
            self.run_check()

    def test_rejects_wrong_base_contents_and_modes_throughout_history(self):
        with self.assertRaises(ValueError):
            self.run_check('other')
        for path in self.inputs:
            for ref in ('tip', 'middle'):
                for entry in [('100755', path), ('100644', 'different')]:
                    with self.subTest(path=path, ref=ref, entry=entry), patch.dict(self.history[ref], {path: entry}):
                        with self.assertRaises(ValueError):
                            self.run_check()
        self.checker.post.assert_not_called()
