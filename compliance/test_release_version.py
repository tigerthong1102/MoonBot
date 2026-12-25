import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import prepare_version

from guard import (FORMAT_RECORD, IOS_PROJECT, PRODUCT_MANIFESTS, VERSION_FILES,
                   Guard, git, sha, tree, version_inputs, version_plan)


class VersionOnly(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name)
        self.guard = Guard()
        self.guard.policy['notices'] = {}
        self.guard.policy['imports'] = {}
        self.guard.policy['projectAuthors'] = ['Test']
        self.before = {
            'package.json': b'{\n  "version": "1.0.1",\n  "name": "startupbot"\n}\n',
            'android/app/build.gradle.kts': b'private val appVersionName = "1.0.1"\n',
            IOS_PROJECT: b'    MARKETING_VERSION: "1.0.1"\n    CURRENT_PROJECT_VERSION: "18"\n',
            FORMAT_RECORD: b'{"version":"1.0.1","writes":1,"reads":2}',
        }
        for path in PRODUCT_MANIFESTS:
            self.guard.policy['reviews'][path] = dict(category='C', evidence='test',
                versionAnchor='1.0.1', sha256=sha(self.before[path]))
        self.after = version_plan(self.before, b'1.0.3', b'27', b'1.0.2', self.guard.policy)
        git(self.repo, 'init', '-q')
        git(self.repo, 'config', 'user.name', 'Test')
        git(self.repo, 'config', 'user.email', 'test@example.invalid')
        git(self.repo, 'config', 'core.autocrlf', 'false')
        self.base = self.commit(self.before)

    def commit(self, files):
        for path, data in files.items():
            file = self.repo / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(data)
        git(self.repo, 'add', '.')
        git(self.repo, 'commit', '-qm', 'fixture', '--no-gpg-sign')
        return git(self.repo, 'rev-parse', 'HEAD').decode().strip()

    def test_successive_versions_and_no_import_exception(self):
        first = self.commit(self.after)
        self.assertEqual([], self.guard.post(self.repo, self.base, first))
        later = version_plan(self.after, b'1.0.4', b'28', b'1.0.3', self.guard.policy)
        last = self.commit(later)
        self.assertEqual([], self.guard.post(self.repo, first, last))
        self.assertTrue(self.guard.scan(self.repo, tree(self.repo, last), {}, pre=True, source_reviews={}))
        self.assertTrue(self.guard.post(self.repo, self.base, last))

    def test_reject_mixed_edits_and_modes(self):
        previous = tree(self.repo, self.base)
        current = tree(self.repo, self.commit(self.after))
        for path, extra in [('package.json', b'\n'), ('package.json', b'"scripts":{"install":"x"}'),
                            ('package.json', b'"dependencies":{"extra":"1"}'),
                            ('android/app/build.gradle.kts', b'signingConfig = other'),
                            (IOS_PROJECT, b'CODE_SIGN_IDENTITY: changed'), ('extra.txt', b'x'),
                            (FORMAT_RECORD, b' ')]:
            with self.subTest(path=path, extra=extra):
                file = self.repo / path
                file.write_bytes(self.after.get(path, b'') + extra)
                oid = git(self.repo, 'hash-object', '-w', path).decode().strip()
                changed = {**current, path: ('100644', oid)}
                self.assertFalse(version_inputs(self.repo, previous, changed, self.guard.policy))
        for path in VERSION_FILES:
            for mode in ('100755', '120000'):
                changed = {**current, path: (mode, current[path][1])}
                self.assertFalse(version_inputs(self.repo, previous, changed, self.guard.policy))

    def test_bad_numbers_or_missing_review(self):
        for version, build in [(b'1.0.01', b'27'), (b'1.0.0', b'27'), (b'1.0.100', b'27'),
                               (b'1.0.3-beta', b'27'), (b'1.0.3', b'18'), (b'1.0.3', b'27\n')]:
            with self.assertRaises(ValueError):
                version_plan(self.before, version, build, b'1.0.2', self.guard.policy)
        for key in ('sha256', 'category', 'evidence', 'versionAnchor'):
            policy = json.loads(json.dumps(self.guard.policy))
            del policy['reviews']['package.json'][key]
            with self.assertRaises(ValueError):
                version_plan(self.before, b'1.0.3', b'27', b'1.0.2', policy)

    def test_reverted_dependency_still_fails_history(self):
        self.commit({'package.json': self.before['package.json'] + b'new dependency'})
        self.assertTrue(self.guard.post(self.repo, self.base, self.commit(self.after)))

    def test_version_plan_rejects_invalid_and_unsynchronized_inputs(self):
        for path, old, replacement in [
            (IOS_PROJECT, b'1.0.1', b'1.0.0'),
            ('android/app/build.gradle.kts', b'1.0.1', b'1.0.0'),
            (FORMAT_RECORD, b'1.0.1', b'1.0.2'),
            ('package.json', b'startupbot', b'changed'),
            ('package.json', b'1.0.1', b'01.0.1'),
        ]:
            files = {**self.before, path: self.before[path].replace(old, replacement)}
            with self.subTest(path=path), self.assertRaises(ValueError):
                version_plan(files, b'1.0.3', b'27', b'1.0.2', self.guard.policy)
        with self.assertRaises(ValueError):
            version_plan(self.before, b'1.0.5', b'28', b'1.0.4', self.guard.policy)

    def test_data_migration_or_signing_edits_do_not_get_version_relief(self):
        previous = tree(self.repo, self.base)
        for path, old, replacement in [
            (FORMAT_RECORD, b'"writes": 1', b'"writes": 2'),
            (IOS_PROJECT, b'1.0.3', b'1.0.2'),
            (IOS_PROJECT, b'27', b'18'),
            (IOS_PROJECT, b'27"', b'27"\n    CODE_SIGN_STYLE: Manual'),
            ('android/app/build.gradle.kts', b'1.0.3', b'1.0.4'),
        ]:
            files = {**self.after, path: self.after[path].replace(old, replacement)}
            current = tree(self.repo, self.commit(files))
            with self.subTest(path=path):
                self.assertFalse(version_inputs(self.repo, previous, current, self.guard.policy))

    def test_excluded_blob_still_fails(self):
        head = self.commit(self.after)
        self.guard.forbidden.add(tree(self.repo, head)['package.json'][1])
        self.assertIn('package.json: excluded path or blob', self.guard.post(self.repo, self.base, head))

    def test_planner_dry_run_and_write_require_clean_current_release_branch(self):
        git(self.repo, 'branch', '-M', 'main')
        git(self.repo, 'switch', '-qc', 'published/fixture')
        published = self.commit({
            FORMAT_RECORD: b'{"version":"1.0.2","writes":1,"reads":2}',
            IOS_PROJECT: b'    MARKETING_VERSION: "1.0.2"\n    CURRENT_PROJECT_VERSION: "26"\n',
        })
        git(self.repo, 'switch', 'main')
        git(self.repo, 'update-ref', 'refs/remotes/origin/main', self.base)
        def run(write, prior=published, build='27'):
            with patch.object(prepare_version, 'ROOT', self.repo), patch.object(
                    prepare_version, 'Guard', return_value=self.guard), patch('builtins.print'):
                prepare_version.prepare('1.0.3', build, prior, write)

        with self.assertRaisesRegex(ValueError, 'dedicated'):
            run(True)
        git(self.repo, 'switch', '-qc', 'release/fixture')
        with self.assertRaisesRegex(ValueError, 'Unexpected previous version'):
            run(False, prior=self.base)
        with self.assertRaisesRegex(ValueError, 'Increase iOS build'):
            run(False, build='26')
        run(False)
        self.assertFalse(git(self.repo, 'status', '--porcelain'))
        (self.repo / 'unrelated.txt').write_text('do not overwrite')
        with self.assertRaisesRegex(ValueError, 'clean worktree'):
            run(True)
        self.assertFalse(git(self.repo, 'diff'))
        (self.repo / 'unrelated.txt').unlink()
        run(True)
        expected = version_plan(self.before, b'1.0.3', b'27', b'1.0.2', self.guard.policy)
        self.assertEqual(expected, {p: (self.repo / p).read_bytes() for p in VERSION_FILES})
        self.commit(expected)
        with self.assertRaisesRegex(ValueError, 'origin/main'):
            run(True)

    def test_known_publication_cannot_be_reused(self):
        for version, build, published in [
            (b'1.0.2', b'27', b'1.0.1'),
            (b'1.0.3', b'27', b'1.0.1'),
            (b'1.0.3', b'26', b'1.0.2'),
        ]:
            with self.subTest(version=version, build=build, published=published), self.assertRaises(ValueError):
                version_plan(self.before, version, build, published, self.guard.policy)

    def test_unknown_format_fields_cannot_be_dropped(self):
        for fields in [{'future': 1}, {'published': {'future': 1}}]:
            record = dict(json.loads(self.before[FORMAT_RECORD]), **fields)
            files = {**self.before, FORMAT_RECORD: json.dumps(record).encode()}
            with self.assertRaises(ValueError):
                version_plan(files, b'1.0.3', b'27', b'1.0.2', self.guard.policy)
