# Using Twin profiles with an earlier desktop release

The previous desktop release reads Twin profile schema 2 and rejects approved aliases inside a lesson. Use the following commands from the checkout with Node and the project dependencies installed. Stop the desktop app and server before copying either workspace. Keep the original private workspace intact until you have verified the upgraded workspace.

1. Make a separate private copy of the full workspace data directory for the older app. Keep it outside the original workspace. The regular workspace backup excludes the private Twin directory.
2. Run `node scripts/twin-rollback.ts downgrade ORIGINAL_DATA_DIR OUTPUT_PARENT`. The command creates a new private export under the output parent and prints its path as `root`. Source profiles with an unresolved legacy sidecar require migration with the current app first.
3. In the offline workspace copy, replace its `ai-twin` directory with the exported `root/ai-twin` directory. Launch the earlier app against this copy. It can read and edit lessons. The original workspace retains all approved aliases.
4. To return, stop the earlier app and run `node scripts/twin-rollback.ts upgrade OLD_DATA_DIR OUTPUT_PARENT ORIGINAL_DATA_DIR`. The export preserves the older app's latest lessons, controls and revision. It restores aliases to unchanged lessons belonging to the same Twin. It withholds aliases for edited, deleted or conflicting lessons and prints both counts. Review any withheld aliases before approving new ones.
5. Place this exported `ai-twin` directory into a fresh private copy of the latest workspace used by the older app. Open that copy with the current app and verify the lessons. Keep both source workspaces until you finish verification.

Each command creates a private directory, verifies its written profile, and prints a result only after completing the export. After an interruption, run the command again and use the newly reported path.
