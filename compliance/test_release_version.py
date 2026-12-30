import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import prepare_version

from guard import (FORMAT_RECORD, IOS_PROJECT, PRODUCT_MANIFESTS, VERSION_FILES,
                   Guard, git, project_input, sha, tree, version_inputs, version_plan)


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
        later = version_plan(self.after, b'1.1.8', b'28', b'1.0.2', self.guard.policy)
        self.assertEqual(json.loads(self.after[FORMAT_RECORD])['published'],
                         json.loads(later[FORMAT_RECORD])['published'])
        last = self.commit(later)
        self.assertEqual([], self.guard.post(self.repo, first, last))
        self.assertTrue(self.guard.scan(self.repo, tree(self.repo, last), {}, pre=True, source_reviews={}))
        self.assertTrue(self.guard.post(self.repo, self.base, last))
        next_release = version_plan(later, b'1.1.9', b'29', b'1.1.8', self.guard.policy)
        self.assertEqual([], self.guard.post(self.repo, last, self.commit(next_release)))
        with self.assertRaisesRegex(ValueError, 'Unexpected previous version'):
            version_plan(later, b'1.1.9', b'29', b'1.0.2', self.guard.policy)

    def test_project_updates_need_no_policy_pr_and_keep_the_next_bump_exact(self):
        def dependencies(version):
            dep = b'"dependencies": {"ws": "' + version + b'"}'
            lock = b'ws: ' + version + b'\n'
            return {'package.json': self.before['package.json'].replace(b'"startupbot"', b'"startupbot",\n  ' + dep),
                    'relay/package.json': b'{' + dep + b'}', 'pnpm-lock.yaml': lock, 'relay/pnpm-lock.yaml': lock}

        self.commit(dependencies(b'8.23.1'))
        update = dependencies(b'8.23.2')
        base = self.commit(update)
        self.assertEqual([], self.guard.post(self.repo, self.base, base))
        previous = tree(self.repo, base)
        self.assertTrue(self.guard.scan(self.repo, previous, tree(self.repo, self.base), pre=True))
        before = {**self.before, 'package.json': update['package.json']}
        plan = version_plan(before, b'1.0.3', b'27', b'1.0.2', self.guard.policy, committed_base=(self.repo, previous))
        self.assertIn(b'8.23.2', plan['package.json'])
        self.assertEqual([], self.guard.post(self.repo, base, self.commit(plan)))
        with self.assertRaisesRegex(ValueError, 'committed base'):
            version_plan(self.before, b'1.0.3', b'27', b'1.0.2', self.guard.policy, committed_base=(self.repo, previous))
        changed = self.commit({'package.json': plan['package.json'].replace(b'8.23.2', b'8.23.3')})
        self.assertTrue(self.guard.post(self.repo, base, changed))

    def test_project_scope_preserves_protected_inputs(self):
        baseline = tree(self.repo, self.base)
        for path, data in [('vendor/lib/package.json', b'{}'), ('x/third_party/y/yarn.lock', b'x'),
                           ('android/jniLibs/build.gradle', b'x'), ('LICENSE', b'notice'),
                           ('licenses/new/Package.swift', b'x'), ('pnpm-lock.yaml', b'x'*9000 + b'\0'),
                           ('pnpm-lock.yaml', b'\xff'), ('relay/package.json', b'not JSON'),
                           ('relay/package.json', b'{"license":"MIT"}'),
                           ('relay/package.json', b'{"license":"' + b'unknown"}'),
                           ('pyproject.toml', b'[project]\nlicense = "MIT"'),
                           ('x/Cargo.toml', b'[package]\nlicense = "Apache-2.0"'),
                           ('android/app/build.gradle.kts', self.before['android/app/build.gradle.kts'] +
                            b'versionName = "1.1.9"\n'),
                           ('x/Dockerfile', b'# SPDX-License-Identifier' + b': Custom\n'),
                           ('package.json', self.after['package.json'])]:
            with self.subTest(path=path):
                self.assertFalse(project_input(self.repo, path, data, '100644', baseline))
        for mode in ('100755', '120000', '160000'):
            self.assertFalse(project_input(self.repo, 'pnpm-lock.yaml', b'text', mode, baseline))

    def test_project_input_cannot_override_exclusion_or_notice(self):
        head = self.commit({'pnpm-lock.yaml': b'new'})
        self.guard.forbidden.add(tree(self.repo, head)['pnpm-lock.yaml'][1])
        self.guard.policy['notices']['pnpm-lock.yaml'] = sha(b'original')
        issues = self.guard.post(self.repo, self.base, head)
        self.assertIn('pnpm-lock.yaml: excluded path or blob', issues)
        self.assertIn('pnpm-lock.yaml: required notice missing or stale', issues)

    def test_intermediate_notice_remains_protected(self):
        base = self.commit({'Dockerfile': b'original'})
        self.guard.policy['notices']['Dockerfile'] = sha(b'original')
        middle = self.commit({'Dockerfile': b'changed'})
        head = self.commit({'Dockerfile': b'original'})
        self.assertTrue(any(issue.startswith(middle + ' Dockerfile:') for issue in self.guard.post(self.repo, base, head)))

    def test_unpublished_candidate_cannot_replace_or_roll_back_public_history(self):
        for version, build, published in [
            (b'1.0.3', b'28', b'1.0.2'), (b'1.0.2', b'28', b'1.0.2'),
            (b'1.1.8', b'27', b'1.0.2'), (b'1.1.8', b'28', b'1.0.1'),
            (b'1.1.8', b'28', b'1.0.3'),
        ]:
            with self.subTest(version=version, build=build, published=published), self.assertRaises(ValueError):
                version_plan(self.after, version, build, published, self.guard.policy)
        record = json.loads(self.after[FORMAT_RECORD])
        for baseline in [None, dict(record['published'], reads=1), dict(record['published'], version='1.0.1')]:
            changed = dict(record, published=baseline)
            if baseline is None:
                del changed['published']
            with self.subTest(baseline=baseline), self.assertRaises(ValueError):
                version_plan({**self.after, FORMAT_RECORD: json.dumps(changed).encode()},
                             b'1.1.8', b'28', b'1.0.2', self.guard.policy)
        with self.assertRaisesRegex(ValueError, 'unpublished'):
            version_plan({**self.after, IOS_PROJECT: self.after[IOS_PROJECT].replace(b'"27"', b'"28"')},
                         b'1.1.8', b'29', b'1.0.2', self.guard.policy)

    def test_unpublished_candidate_requires_exact_storage_levels(self):
        for key, value in [('reads', 3), ('writes', 2), ('writes', True), ('reads', 2.0)]:
            for rows in [('current',), ('published',), ('current', 'published')]:
                record = json.loads(self.after[FORMAT_RECORD])
                for row in rows:
                    (record if row == 'current' else record['published'])[key] = value
                with self.subTest(key=key, value=value, rows=rows), self.assertRaisesRegex(ValueError, 'unpublished'):
                    version_plan({**self.after, FORMAT_RECORD: json.dumps(record).encode()},
                                 b'1.1.8', b'28', b'1.0.2', self.guard.policy)

    def test_planner_checks_published_source_after_unreleased_candidate(self):
        published = self.commit({
            FORMAT_RECORD: b'{"version":"1.0.2","writes":1,"reads":2}',
            IOS_PROJECT: b'    MARKETING_VERSION: "1.0.2"\n    CURRENT_PROJECT_VERSION: "26"\n',
        })
        substitute = self.commit({'unrelated.txt': b'other source'})
        other_build = self.commit({IOS_PROJECT: git(self.repo, 'show', published + ':' + IOS_PROJECT)
                                   .replace(b'"26"', b'"25"')})
        candidate = self.commit(self.after)
        git(self.repo, 'update-ref', 'refs/remotes/origin/main', candidate)
        git(self.repo, 'switch', '-qc', 'release/fixture')
        git(self.repo, 'tag', 'release-102', published)
        with patch.object(prepare_version, 'ROOT', self.repo), patch.object(
                prepare_version, 'Guard', return_value=self.guard), patch('builtins.print'):
            with self.assertRaisesRegex(ValueError, 'published 1.0.2'):
                prepare_version.prepare('1.1.8', '28', published, True)
            with patch.object(prepare_version, 'PUBLISHED_102', published):
                with self.assertRaisesRegex(ValueError, 'published 1.0.2'):
                    prepare_version.prepare('1.1.8', '28', substitute, True)
                prepare_version.prepare('1.1.8', '28', 'release-102', False)
                self.assertFalse(git(self.repo, 'status', '--porcelain'))
            with patch.object(prepare_version, 'PUBLISHED_102', other_build), self.assertRaisesRegex(
                    ValueError, 'published 1.0.2'):
                prepare_version.prepare('1.1.8', '28', other_build, True)
            self.assertFalse(git(self.repo, 'status', '--porcelain'))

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
        invalid = self.commit({'package.json': self.before['package.json'] + b'new dependency'})
        valid = self.commit({'package.json': self.before['package.json'].replace(
            b'"startupbot"', b'"startupbot", "dependencies": {"ws":"8.23.2"}')})
        issues = self.guard.post(self.repo, self.base, self.commit(self.after))
        for commit in (invalid, valid):
            self.assertTrue(any(issue.startswith(commit + ' package.json:') for issue in issues))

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
