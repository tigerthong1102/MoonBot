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
        self.previous = {path: ('100644', 'previous-' + path) for path in self.inputs}
        self.digests = {path: guard.sha(oid.encode()) for path, (_, oid) in self.previous.items()}
        self.original = {path: ('100644', 'old-' + path) for path in self.inputs}
        self.tip = {path: ('100644', path) for path in self.inputs}
        self.history = {ws_transition.BASE: self.original, 'first': self.original, 'middle': dict(self.tip),
                        'tip': self.tip}
        self.legacy.tree.side_effect = lambda repo, ref, *paths: self.history[ref]
        self.published = b'middle\nfirst\n'
        self.legacy.git.side_effect = lambda repo, action, *args: (
            args[-1].encode() if action != 'rev-list' else
            (self.published if args[0] == ws_transition.PUBLISHED else b'tip\nmiddle\nfirst\n'))

    def run_check(self, base=ws_transition.BASE):
        with patch.object(ws_transition, 'INPUTS', self.inputs), patch.object(ws_transition, 'PREVIOUS', self.digests):
            ws_transition.check(self.legacy, '.', base, 'tip')

    def test_retains_the_legacy_check_and_unrelated_records(self):
        self.run_check()
        self.checker.post.assert_called_once_with('.', ws_transition.BASE, 'tip')
        self.assertEqual(self.checker.policy['reviews']['NOTICE'], {'category': 'A'})
        self.checker.post.return_value = ['unrelated finding']
        with self.assertRaises(ValueError):
            self.run_check()

    def test_prior_release_is_accepted_only_as_a_complete_historical_set(self):
        self.history['first'] = dict(self.previous)
        self.history['middle'] = self.previous
        self.run_check()
        policy = self.checker.policy
        self.assertEqual(set(policy['historicalReviews']), {'first', 'middle'})
        for path in self.inputs:
            for commit in ('first', 'middle'):
                self.assertEqual(policy['historicalReviews'][commit][path]['sha256'], self.digests[path])
            self.assertEqual(policy['reviews'][path]['sha256'], self.inputs[path])
            with patch.dict(self.previous, {path: self.tip[path]}), self.assertRaises(ValueError):
                self.run_check()
            with patch.dict(self.previous, {path: ('100755', self.previous[path][1])}), self.assertRaises(ValueError):
                self.run_check()
        self.history['tip'] = self.previous
        with self.assertRaises(ValueError):
            self.run_check()
        self.checker.post.assert_called_once()

    def test_rejects_prior_release_reintroduced_after_publication(self):
        self.history['middle'] = self.previous
        self.published = b'first\n'
        with self.assertRaisesRegex(ValueError, 'Unexpected ws history at middle'):
            self.run_check()
        self.checker.post.assert_not_called()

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
