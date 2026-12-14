import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { runCli, runCliOrFail } from "./helpers/cli.ts";
import { startCouchdb, stopCouchdb } from "./helpers/docker.ts";
import { applyCouchdbSettings, initSettingsFile } from "./helpers/settings.ts";
import { TempDir } from "./helpers/temp.ts";

test("fetch-fast only applies retained logical deletions on explicit request", { timeout: 180_000 }, async () => {
    await using dir = await TempDir.create("livesync-fetch-fast");
    const uri = "http://127.0.0.1:5989";
    const user = "admin";
    const password = randomUUID();
    const database = "livesync-fetch-fast";
    const file = "resources/probe.png";
    const fixture = dir.join("probe.png");
    const bytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64"
    );
    await writeFile(fixture, bytes);

    async function client(name: string) {
        const db = dir.join(name, "db");
        const vault = dir.join(name, "vault");
        const settings = dir.join(name, "settings.json");
        await mkdir(db, { recursive: true });
        await mkdir(vault);
        await initSettingsFile(settings);
        await applyCouchdbSettings(settings, uri, user, password, database);
        const config = JSON.parse(await readFile(settings, "utf8"));
        config.deleteMetadataOfDeletedFiles = false;
        config.doNotSuspendOnFetching = true;
        await writeFile(settings, JSON.stringify(config));
        return { vault, settings, args: [db, "--vault", vault, "--settings", settings] };
    }

    try {
        await startCouchdb(uri, user, password, database);
        const source = await client("source");
        const receiver = await client("receiver");
        const target = join(receiver.vault, file);
        const localOnly = join(receiver.vault, "local.md");
        const fast = [...receiver.args, "fetch-fast", "--force"];
        await runCliOrFail(...source.args, "push", fixture, file);
        await runCliOrFail(...source.args, "sync");
        const initial = await runCli(...fast);
        assert.equal(initial.code, 0, initial.combined);
        assert.match(initial.combined, /Fast database fetch completed/);
        assert.deepEqual(await readFile(target), bytes);
        const settings = JSON.parse(await readFile(receiver.settings, "utf8"));
        assert.equal(settings.additionalSuffixOfDatabaseName, "headless-app");
        assert.equal(settings.doNotSuspendOnFetching, true);
        async function revision(args: string[]): Promise<string> {
            const info = JSON.parse(await runCliOrFail(...args, "info", file));
            assert.match(info.revision, /^1-/);
            return info.revision;
        }
        assert.equal(await revision(receiver.args), await revision(source.args));

        await runCliOrFail(...source.args, "rm", file);
        await runCliOrFail(...source.args, "sync");
        await runCliOrFail(...fast);
        assert.match((await runCli(...receiver.args, "info", file)).combined, /File not found/);
        assert.deepEqual(await readFile(target), bytes);
        await writeFile(localOnly, "unique local edit");
        await runCliOrFail(...fast, "--delete-remote-deleted");
        await assert.rejects(stat(target), { code: "ENOENT" });
        assert.equal(await readFile(localOnly, "utf8"), "unique local edit");
        await runCliOrFail(...receiver.args, "sync");
        await assert.rejects(stat(target), { code: "ENOENT" });
        assert.match((await runCli(...receiver.args, "info", file)).combined, /File not found/);
    } finally {
        await stopCouchdb();
    }
});
