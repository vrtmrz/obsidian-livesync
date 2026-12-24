/**
 * Node.js port of test-decoupled-vault-linux.sh
 *
 * Tests push, pull, mirror, and device-name command behaviour when the vault
 * directory is decoupled (separated) from the database directory.
 *
 * Run:
 *   node --test test-decoupled-vault.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";

import { join } from "node:path";
import { TempDir } from "./helpers/temp.ts";
import { startCliInBackground } from "./helpers/backgroundCli.ts";
import { runCli, runCliOrFail } from "./helpers/cli.ts";
import { applyCouchdbSettings, initSettingsFile, markSettingsConfigured } from "./helpers/settings.ts";
import { startCouchdb, stopCouchdb } from "./helpers/docker.ts";

const REMOTE_PATH = process.env["REMOTE_PATH"] ?? "test/push-pull-decoupled.txt";

/** Read the device names recorded in the remote milestone document. */
async function readRecordedDeviceNames(
    uri: string,
    user: string,
    password: string,
    dbname: string
): Promise<(string | undefined)[]> {
    const response = await fetch(`${uri.replace(/\/$/, "")}/${dbname}/_local/obsydian_livesync_milestone`, {
        headers: { Authorization: `Basic ${btoa(`${user}:${password}`)}` },
    });
    if (response.status === 404) return [];
    assert.ok(response.ok, `Could not read the milestone document: ${response.status}`);
    const { node_info } = (await response.json()) as { node_info?: Record<string, { display_name?: string }> };
    return Object.values(node_info ?? {}).map((info) => info.display_name);
}

test("decoupled database and vault", async () => {
    await using workDir = await TempDir.create("livesync-cli-decoupled");

    const settingsFile = workDir.join("data.json");
    const vaultDir = workDir.join("vault");
    const dbDir = workDir.join("db");

    await mkdir(join(vaultDir, "test"), { recursive: true });
    await mkdir(dbDir, { recursive: true });

    const uri = process.env["COUCHDB_URI"] ?? "http://127.0.0.1:5989/";
    const user = process.env["COUCHDB_USER"] ?? "admin";
    const password = process.env["COUCHDB_PASSWORD"] ?? "testpassword";
    const dbname = process.env["COUCHDB_DBNAME"] ?? `decoupled-${Date.now()}`;

    const shouldStartDocker = process.env["LIVESYNC_START_DOCKER"] !== "0";
    const keepDocker = process.env["LIVESYNC_DEBUG_KEEP_DOCKER"] === "1";

    if (shouldStartDocker) {
        await startCouchdb(uri, user, password, dbname);
    }

    try {
        await initSettingsFile(settingsFile);

        if (uri && user && password && dbname) {
            console.log("[INFO] applying CouchDB environment variables to settings");
            await applyCouchdbSettings(settingsFile, uri, user, password, dbname);
        } else {
            console.warn("[WARN] CouchDB environment variables are not fully set. Push and pull operations may fail.");
            await markSettingsConfigured(settingsFile);
        }

        const srcFile = workDir.join("push-source.txt");
        const pulledFile = workDir.join("pull-result.txt");
        const content = `push-pull-decoupled-test ${new Date().toISOString()}\n`;
        await writeFile(srcFile, content);

        // 1. Test push command with decoupled vault directory
        console.log(`[INFO] push with decoupled vault -> ${REMOTE_PATH}`);
        await runCliOrFail(dbDir, "--vault", vaultDir, "--settings", settingsFile, "push", srcFile, REMOTE_PATH);

        // 2. Test pull command with decoupled vault directory
        console.log(`[INFO] pull with decoupled vault <- ${REMOTE_PATH}`);
        await runCliOrFail(dbDir, "--vault", vaultDir, "--settings", settingsFile, "pull", REMOTE_PATH, pulledFile);

        const pulled = await readFile(pulledFile, "utf8");
        assert.deepStrictEqual(pulled, content, "push/pull roundtrip with decoupled vault content mismatch");
        console.log("[PASS] push/pull roundtrip with decoupled vault matched");

        // 3. Clean up pulled file and vault test directory to verify mirror
        await unlink(pulledFile).catch(() => {});
        await rm(join(vaultDir, "test"), { recursive: true }).catch(() => {});

        // 4. Test mirror command with decoupled vault directory
        console.log("[INFO] mirror with decoupled vault");
        await runCliOrFail(dbDir, "--vault", vaultDir, "--settings", settingsFile, "mirror");

        const restoredFile = join(vaultDir, REMOTE_PATH);
        const restored = await readFile(restoredFile, "utf8");
        assert.deepStrictEqual(restored, content, "mirror with decoupled vault content mismatch");
        console.log("[PASS] mirror with decoupled vault matched");

        // 5. A name set without --vault must reach the remote from a daemon which selects the decoupled vault
        console.log("[INFO] device-name without --vault, then daemon with decoupled vault");
        await runCliOrFail(dbDir, "--settings", settingsFile, "device-name", "Decoupled server");
        const daemon = startCliInBackground(dbDir, "--vault", vaultDir, "--settings", settingsFile, "daemon");
        try {
            const deadline = Date.now() + 20000;
            let names: (string | undefined)[] = [];
            while (Date.now() < deadline && !names.includes("Decoupled server")) {
                await new Promise((resolve) => setTimeout(resolve, 250));
                names = await readRecordedDeviceNames(uri, user, password, dbname);
            }
            assert.deepStrictEqual(names, ["Decoupled server"], `device name was not recorded\n${daemon.combined}`);

            // The daemon owns the local database, so a concurrent rename must fail instead of reporting success
            const concurrent = await runCli(dbDir, "--settings", settingsFile, "device-name", "Ignored name");
            assert.notStrictEqual(concurrent.code, 0, "device-name succeeded while the daemon was running");
            assert.ok(concurrent.combined.includes("Failed to initialize LiveSync"), concurrent.combined);
        } finally {
            await daemon.stop();
        }
        const retained = await runCliOrFail(dbDir, "--settings", settingsFile, "device-name");
        assert.ok(retained.includes("Decoupled server"), "the refused command changed the device name");
        console.log("[PASS] device name with decoupled vault recorded");

        // 6. Fast Fetch selects another local database, and the same device must keep its name there
        await runCliOrFail(dbDir, "--vault", vaultDir, "--settings", settingsFile, "--force", "fetch-fast");
        const { additionalSuffixOfDatabaseName } = JSON.parse(await readFile(settingsFile, "utf8")) as {
            additionalSuffixOfDatabaseName?: string;
        };
        assert.ok(additionalSuffixOfDatabaseName, "Fast Fetch did not select another local database");
        const fetched = await runCliOrFail(dbDir, "--settings", settingsFile, "device-name");
        assert.ok(fetched.includes("Decoupled server"), "Fast Fetch lost the device name");
        console.log("[PASS] device name retained after Fast Fetch");
    } finally {
        if (shouldStartDocker && !keepDocker) {
            await stopCouchdb().catch(() => {});
        }
    }
});
