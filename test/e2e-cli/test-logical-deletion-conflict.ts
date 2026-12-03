import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { runCli, runCliOrFail, runCliWithInputOrFail, sanitiseCatStdout } from "./helpers/cli.ts";
import { initSettingsFile } from "./helpers/settings.ts";
import { TempDir } from "./helpers/temp.ts";

type Revision = {
    _rev: string;
    _deleted?: boolean;
    deleted?: boolean;
    _conflicts?: string[];
    _revisions?: { ids: string[] };
};

interface FixtureDatabase {
    get(id: string, options: { conflicts?: boolean; revs?: boolean }): Promise<Revision>;
    replicate: { to(target: FixtureDatabase): Promise<{ ok: boolean }> };
    close(): Promise<void>;
}

// PouchDB's ambient Buffer declarations conflict with Node's types in the CLI test runner.
const require = createRequire(import.meta.url);
const PouchDB: new (path: string, options: { adapter: "leveldb" }) => FixtureDatabase = require("pouchdb-core")
    .plugin(require("pouchdb-adapter-leveldb"))
    .plugin(require("pouchdb-replication"));

async function withDatabase<T>(directory: string, operation: (db: FixtureDatabase) => Promise<T>): Promise<T> {
    const names = (await readdir(directory)).filter((name) => name.endsWith("-livesync-v2"));
    assert.equal(names.length, 1, "Expected one CLI LevelDB database");
    const db = new PouchDB(join(directory, names[0]), { adapter: "leveldb" });
    try {
        return await operation(db);
    } finally {
        await db.close();
    }
}

async function replicate(source: string, target: string): Promise<void> {
    await withDatabase(source, (from) =>
        withDatabase(target, async (to) => {
            const result = await from.replicate.to(to);
            assert.equal(result.ok, true);
        })
    );
}

for (const choice of ["edit", "deletion"] as const) {
    test("CLI keeps the " + choice + " when a logical deletion is the conflict winner", async () => {
        await using workDir = await TempDir.create("livesync-cli-deletion-conflict");
        const editDb = workDir.join("edit-db");
        const editVault = workDir.join("edit-vault");
        const deletionDb = workDir.join("deletion-db");
        const deletionVault = workDir.join("deletion-vault");
        const settingsFile = workDir.join("settings.json");
        const storedPath = "Plan.md";
        const editedText = "independent edit\n";

        await Promise.all([editDb, editVault, deletionDb, deletionVault].map((dir) => mkdir(dir)));
        await initSettingsFile(settingsFile);
        const settings = JSON.parse(await readFile(settingsFile, "utf8"));
        Object.assign(settings, { isConfigured: true, deleteMetadataOfDeletedFiles: false });
        await writeFile(settingsFile, JSON.stringify(settings));

        const editArgs = [editDb, "--vault", editVault, "--settings", settingsFile];
        const deletionArgs = [deletionDb, "--vault", deletionVault, "--settings", settingsFile];
        await runCliWithInputOrFail("common base\n", ...editArgs, "put", storedPath);
        const base = JSON.parse(await runCliOrFail(...editArgs, "info", storedPath));
        await runCliOrFail(...deletionArgs, "ls");
        await replicate(editDb, deletionDb);

        await runCliWithInputOrFail(editedText, ...editArgs, "put", storedPath);
        await runCliOrFail(...editArgs, "mirror");
        assert.equal(await readFile(join(editVault, storedPath), "utf8"), editedText);
        const edited = await withDatabase(editDb, (db) => db.get(base.id, { revs: true }));
        assert.equal(edited._revisions?.ids[1], base.revision.split("-")[1]);

        await runCliWithInputOrFail("edit before deletion\n", ...deletionArgs, "put", storedPath);
        await runCliOrFail(...deletionArgs, "rm", storedPath);
        const deleted = await withDatabase(deletionDb, (db) => db.get(base.id, { revs: true }));
        assert.equal(deleted._revisions?.ids[2], base.revision.split("-")[1]);
        assert.equal(deleted.deleted, true);
        assert.equal(deleted._deleted, undefined);
        assert.deepEqual(await readdir(deletionVault), []);

        const targetArgs = choice === "edit" ? deletionArgs : editArgs;
        const targetDb = choice === "edit" ? deletionDb : editDb;
        const targetVault = choice === "edit" ? deletionVault : editVault;
        await replicate(choice === "edit" ? editDb : deletionDb, targetDb);
        const readCurrentTree = () => withDatabase(targetDb, (db) => db.get(base.id, { conflicts: true }));
        const conflict = await readCurrentTree();
        assert.equal(conflict._rev, deleted._rev);
        assert.deepEqual(conflict._conflicts, [edited._rev]);

        const info = JSON.parse(await runCliOrFail(...targetArgs, "info", storedPath));
        assert.equal(info.revision, deleted._rev);
        assert.equal(info.conflicts, edited._rev);
        assert.deepEqual(info.conflictCandidates, [
            { revision: deleted._rev, path: storedPath, deleted: true },
            { revision: edited._rev, path: storedPath },
        ]);

        const unavailable = await runCli(...targetArgs, "resolve", storedPath, base.revision);
        assert.equal(unavailable.code, 1);
        assert.match(unavailable.stderr, /Revision not found/);
        assert.deepEqual(await readCurrentTree(), conflict);

        const selected = choice === "edit" ? edited : deleted;
        await runCliOrFail(...targetArgs, "resolve", storedPath, selected._rev);
        const assertResolved = async () => {
            const current = await readCurrentTree();
            assert.equal(current._rev, selected._rev);
            assert.deepEqual(current._conflicts ?? [], []);
            assert.equal(current._deleted, undefined);
            assert.equal(current.deleted === true, choice === "deletion");
            if (choice === "edit") {
                assert.equal(await readFile(join(targetVault, storedPath), "utf8"), editedText);
                assert.equal(sanitiseCatStdout(await runCliOrFail(...targetArgs, "cat", storedPath)), editedText);
                const resolved = JSON.parse(await runCliOrFail(...targetArgs, "info", storedPath));
                assert.equal(resolved.revision, selected._rev);
                assert.deepEqual(resolved.conflictCandidates, []);
            } else {
                assert.deepEqual(await readdir(targetVault), []);
                const absent = await runCli(...targetArgs, "info", storedPath);
                assert.equal(absent.code, 1);
                assert.match(absent.stderr, /File not found/);
            }
        };
        await assertResolved();

        const repeated = await runCli(...targetArgs, "resolve", storedPath, selected._rev);
        assert.equal(repeated.code, 0, repeated.stderr);
        assert.match(repeated.stderr, /already resolved/);
        await assertResolved();
    });
}
