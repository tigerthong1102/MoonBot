# Using Twin profiles with an earlier desktop release

The previous desktop release reads Twin profile schema 2 and rejects approved aliases inside a lesson. The release ships the self-contained tool at `resources/server/twin-rollback.js`. Create a private output directory outside both workspaces (mode 0700 on macOS and Linux, current-user access on Windows). Run the tool with the installed desktop runtime. On macOS, for example:

```sh
ELECTRON_RUN_AS_NODE=1 /Applications/StartupBot.app/Contents/MacOS/StartupBot /Applications/StartupBot.app/Contents/Resources/server/twin-rollback.js downgrade ORIGINAL_DATA_DIR OUTPUT_PARENT
```

On Windows set `$env:ELECTRON_RUN_AS_NODE = '1'` in PowerShell and call the installed StartupBot executable with its `resources/server/twin-rollback.js` path followed by the same arguments. On Linux use the installed executable and its corresponding resources directory. Save a copy of the bundled tool in the private output parent before installing the earlier release, so it remains available for the return trip. A standalone Node runtime can also run the bundled JavaScript. Stop the desktop app and server before copying either workspace. Keep the original private workspace intact until you have verified the upgraded workspace.

1. Make a separate private copy of the full workspace data directory for the older app. Keep it outside the original workspace. The regular workspace backup excludes the private Twin directory.
2. Run the tool with `downgrade ORIGINAL_DATA_DIR OUTPUT_PARENT`. The command creates a new private export under the output parent and prints its path as `root`. Source profiles with an unresolved legacy sidecar require migration with the current app first.
3. In the offline workspace copy, replace its `ai-twin` directory with the exported `root/ai-twin` directory. Launch the earlier app against this copy. It can read and edit lessons. The original workspace retains all approved aliases.
4. To return, stop the earlier app and run the saved tool with `upgrade OLD_DATA_DIR OUTPUT_PARENT ORIGINAL_DATA_DIR`. The export preserves the older app's latest lessons, controls and revision. It restores aliases to unchanged lessons belonging to the same Twin. It withholds aliases for edited, deleted or conflicting lessons and prints both counts. Review any withheld aliases before approving new ones.
5. Place this exported `ai-twin` directory into a fresh private copy of the latest workspace used by the older app. Open that copy with the current app and verify the lessons. Keep both source workspaces until you finish verification.

Each command creates a private directory, verifies its written profile, and prints a result only after completing the export. After an interruption, run the command again and use the newly reported path.

## SQLite backups

Stop the desktop app and server. Keep the original workspace and its private authority directory. The following commands use the source checkout with its installed dependencies and a Node runtime with SQLite support.

```sh
node server/twin-sqlite-backup.ts backup ORIGINAL_DATA_DIR PRIVATE_OUTPUT_PARENT
node server/twin-sqlite-backup.ts restore ORIGINAL_DATA_DIR PRINTED_SNAPSHOT_DIRECTORY
```

Restore checks the signature, memory identity and current authority generation. A backup can replace a missing database in the same workspace while the authority is intact. A stale snapshot after a correction or withdrawal is rejected. Protect the authority directory independently. The older release supports at most 80 lessons and its existing file-size limit. Downgrade refuses an oversized profile before exporting it.

For loss of the data volume, keep the live `ai-twin/sqlite-v4/authority` directory on independently protected storage (for example, a separately mounted volume). With the original server stopped, mount the latest authority read-only. Supply that directory and the snapshot to rebuild the Twin in a private replacement workspace that has no Twin. Use the same workspace identity at startup.

```sh
node server/twin-sqlite-backup.ts recover REPLACEMENT_DATA_DIR SNAPSHOT_DIRECTORY CURRENT_AUTHORITY_DIRECTORY
```

The snapshot deliberately excludes authority. Restoring an old copy of authority would also restore old permissions. Keep the live authority current through the last mutation, including deletion. If it is lost or newer than the snapshot, recovery fails closed.
