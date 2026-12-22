import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSqliteFileValueStore } from "@vrtmrz/value-store/node-sqlite";
import { fs, os, path } from "@vrtmrz/livesync-commonlib/node";
import { createServiceContext } from "@vrtmrz/livesync-commonlib/compat/services/base/ServiceBase";
import type { NodeKeyValueDBDependencies } from "./NodeKeyValueDBService";
import { NodeKeyValueDBService } from "./NodeKeyValueDBService";

describe("NodeKeyValueDBService.openSimpleStore", () => {
    it("creates a namespaced store handle before the backing database is initialised", () => {
        const dependencies = {
            appLifecycle: { onSettingLoaded: { addHandler: vi.fn() }, onUnload: { addHandler: vi.fn() } },
            databaseEvents: {
                onResetDatabase: { addHandler: vi.fn() },
                onDatabaseInitialisation: { addHandler: vi.fn() },
                onUnloadDatabase: { addHandler: vi.fn() },
                onCloseDatabase: { addHandler: vi.fn() },
            },
            vault: {},
        } as unknown as NodeKeyValueDBDependencies;
        const service = new NodeKeyValueDBService(
            createServiceContext(),
            dependencies,
            "/tmp/obsidian-livesync-node-kv-handle-test.json"
        );

        expect(() => service.openSimpleStore("early-composition")).not.toThrow();
    });

    it("fails store operations promptly instead of waiting for lifecycle initialisation", async () => {
        const dependencies = {
            appLifecycle: { onSettingLoaded: { addHandler: vi.fn() }, onUnload: { addHandler: vi.fn() } },
            databaseEvents: {
                onResetDatabase: { addHandler: vi.fn() },
                onDatabaseInitialisation: { addHandler: vi.fn() },
                onUnloadDatabase: { addHandler: vi.fn() },
                onCloseDatabase: { addHandler: vi.fn() },
            },
            vault: {},
        } as unknown as NodeKeyValueDBDependencies;
        const service = new NodeKeyValueDBService(
            createServiceContext(),
            dependencies,
            "/tmp/obsidian-livesync-node-kv-uninitialised-test.json"
        );
        const store = service.openSimpleStore("early-composition");

        await expect(store.get("key")).rejects.toThrow("KeyValueDB is not initialized yet");
    });
});

describe("NodeKeyValueDBService persistence", () => {
    let directory: string;

    beforeEach(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), "livesync-node-kv-"));
    });
    afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

    function compose(filePath: string | (() => string)) {
        const handlers: Record<string, () => Promise<boolean>> = {};
        const event = (name: string) => ({
            addHandler: (handler: () => Promise<boolean>) => {
                handlers[name] = handler;
            },
        });
        const dependencies = {
            appLifecycle: { onSettingLoaded: event("load"), onUnload: event("appUnload") },
            databaseEvents: {
                onResetDatabase: event("reset"),
                onDatabaseInitialisation: event("initialise"),
                onUnloadDatabase: event("unload"),
                onCloseDatabase: event("close"),
            },
            vault: {},
        } as unknown as NodeKeyValueDBDependencies;
        return { service: new NodeKeyValueDBService(createServiceContext(), dependencies, filePath), handlers };
    }

    it("retargets existing SimpleStore handles after database selection and resets only the selected file", async () => {
        let selected = path.join(directory, "first.json");
        const { service, handlers } = compose(() => selected);
        const store = service.openSimpleStore("journal");
        expect(await handlers.load()).toBe(true);
        await store.set("checkpoint", new Set(["first"]));
        selected = path.join(directory, "second.json");
        expect(await handlers.initialise()).toBe(true);
        expect(await store.get("checkpoint")).toBeUndefined();
        await store.set("checkpoint", "second");
        expect(await handlers.reset()).toBe(true);
        expect(await store.get("checkpoint")).toBeUndefined();
        selected = path.join(directory, "first.json");
        expect(await handlers.initialise()).toBe(true);
        expect(await store.get("checkpoint")).toEqual(new Set(["first"]));
    });

    it("does not overwrite newer data when a stale handle closes", async () => {
        const filePath = path.join(directory, "state.json");
        const first = compose(filePath);
        await first.handlers.load();
        await first.service.kvDB.set("queued-files", ["original.md"]);
        const second = compose(filePath);
        await second.handlers.load();
        await first.service.kvDB.set("queued-files", ["unique-edit.md"]);
        await second.handlers.close();
        await first.handlers.close();
        const third = compose(filePath);
        await third.handlers.load();
        expect(await third.service.kvDB.get("queued-files")).toEqual(["unique-edit.md"]);
    });

    it("stores entries in SQLite beside the JSON path, visible to a new handle at once", async () => {
        const filePath = path.join(directory, "state.json");
        const first = compose(filePath);
        await first.handlers.load();
        for (let i = 0; i < 100; i++) await first.service.kvDB.set(`key-${i}`, i);
        expect(fs.existsSync(filePath)).toBe(false);
        expect(fs.existsSync(path.join(directory, "state.sqlite"))).toBe(true);
        const second = compose(filePath);
        await second.handlers.load();
        expect(await second.service.kvDB.get("key-99")).toBe(99);
    });

    it("releases its store when the app unloads, and reopens it if used again", async () => {
        const filePath = path.join(directory, "state.json");
        const sqlitePath = path.join(directory, "state.sqlite");
        const first = compose(filePath);
        await first.handlers.load();
        await first.service.kvDB.set("key", "stored");
        expect(await first.handlers.appUnload()).toBe(true);
        expect(await first.service.kvDB.get("key")).toBe("stored");
        await first.handlers.appUnload();
        // The store shares one connection per file across the process: an unreleased handle would keep it open, and
        // a later handle would read the removed database through it.
        for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(sqlitePath + suffix, { force: true });
        const second = compose(filePath);
        await second.handlers.load();
        expect(await second.service.kvDB.get("key")).toBeUndefined();
    });

    it("imports an existing JSON file once, keeping its value encoding", async () => {
        const filePath = path.join(directory, "keyvalue-db.json");
        fs.writeFileSync(
            filePath,
            JSON.stringify({
                "os-checkpoint": { __nodeKvType: "Set", values: ["a.md", "b.md"] },
                bytes: { __nodeKvType: "Uint8Array", values: [1, 2, 3] },
                buffer: { __nodeKvType: "ArrayBuffer", values: [4, 5] },
                plain: { nested: [1, "two", null] },
            })
        );
        const first = compose(filePath);
        expect(await first.handlers.load()).toBe(true);
        expect(await first.service.kvDB.get("os-checkpoint")).toEqual(new Set(["a.md", "b.md"]));
        expect(await first.service.kvDB.get("bytes")).toEqual(Uint8Array.from([1, 2, 3]));
        expect(new Uint8Array(await first.service.kvDB.get<ArrayBuffer>("buffer"))).toEqual(Uint8Array.from([4, 5]));
        expect(await first.service.kvDB.get("plain")).toEqual({ nested: [1, "two", null] });
        expect(fs.existsSync(filePath)).toBe(false);
        expect(fs.existsSync(`${filePath}.imported`)).toBe(true);

        // A JSON file appearing later is not imported over the database
        await first.service.kvDB.set("plain", "changed");
        fs.writeFileSync(filePath, JSON.stringify({ plain: "stale" }));
        const second = compose(filePath);
        expect(await second.handlers.load()).toBe(true);
        expect(await second.service.kvDB.get("plain")).toBe("changed");
    });

    it("resets to an empty store, removing a JSON file not imported yet", async () => {
        const filePath = path.join(directory, "keyvalue-db.json");
        const { service, handlers } = compose(filePath);
        await handlers.load();
        await service.kvDB.set("key", "value");
        fs.writeFileSync(filePath, JSON.stringify({ key: "stale" }));
        expect(await handlers.reset()).toBe(true);
        expect(await service.kvDB.get("key")).toBeUndefined();
        expect(fs.existsSync(filePath)).toBe(false);
    });

    it("keeps the replication result queue through a reset, and lists none of it as ordinary keys", async () => {
        const { service, handlers } = compose(path.join(directory, "keyvalue-db.json"));
        await handlers.load();
        const queue = service.replicationResultQueue;
        await queue.load();
        const row = { kind: "queued", id: "one", order: 0, payload: { _id: "note", tags: new Set(["a"]) } } as const;
        await queue.commit([{ kind: "upsert", row }]);
        await service.kvDB.set("file-reflection-provenance-v1-note", "provenance");

        expect(await handlers.reset()).toBe(true);

        expect(await service.kvDB.get("file-reflection-provenance-v1-note")).toBeUndefined();
        expect(await service.replicationResultQueue.load()).toEqual([row]);
        await service.replicationResultQueue.discard();
        expect(await service.kvDB.keys()).toEqual([]);
    });

    it("commits a batch of queue rows together, and migrates a snapshot imported from the JSON file", async () => {
        const filePath = path.join(directory, "keyvalue-db.json");
        const snapshot = { queued: [{ _id: "b", _rev: "1-b" }], processing: [{ _id: "a", _rev: "1-a" }] };
        fs.writeFileSync(filePath, JSON.stringify({ replicationResultProcessorSnapshot: snapshot, other: 1 }));
        const { service, handlers } = compose(filePath);
        await handlers.load();

        const rows = await service.replicationResultQueue.load();

        expect(rows.map((row) => [row.kind, row.payload])).toEqual([
            ["processing", snapshot.processing[0]],
            ["queued", snapshot.queued[0]],
        ]);
        expect(await service.kvDB.get("replicationResultProcessorSnapshot")).toBeUndefined();
        expect(await service.kvDB.get("other")).toBe(1);
        await expect(
            service.replicationResultQueue.commit([
                { kind: "delete", id: rows[0].id },
                { kind: "upsert", row: { kind: "queued", id: "", order: 0, payload: {} } },
            ])
        ).rejects.toThrow();
        expect(await service.replicationResultQueue.load()).toHaveLength(2);
    });

    it("finishes an import which stopped before the JSON file was renamed, without copying it again", async () => {
        const filePath = path.join(directory, "keyvalue-db.json");
        const contents = JSON.stringify({ plain: "from-json" });
        fs.writeFileSync(filePath, contents);
        const first = compose(filePath);
        await first.handlers.load();
        await first.service.kvDB.set("plain", "newer");
        await first.handlers.appUnload();
        // The values and the receipt were committed, and the process stopped before the rename.
        fs.renameSync(`${filePath}.imported`, filePath);

        const second = compose(filePath);
        expect(await second.handlers.load()).toBe(true);

        expect(await second.service.kvDB.get("plain")).toBe("newer");
        expect(fs.existsSync(filePath)).toBe(false);
        expect(fs.readFileSync(`${filePath}.imported`, "utf-8")).toBe(contents);
        expect(await second.service.kvDB.keys()).toEqual(["plain"]);
    });

    it("leaves a JSON file of unknown ownership beside a database which already holds entries", async () => {
        const filePath = path.join(directory, "keyvalue-db.json");
        const first = compose(filePath);
        await first.handlers.load();
        await first.service.kvDB.set("plain", "current");
        await first.handlers.appUnload();
        fs.writeFileSync(filePath, JSON.stringify({ plain: "from-another-version" }));

        const second = compose(filePath);
        expect(await second.handlers.load()).toBe(true);

        expect(await second.service.kvDB.get("plain")).toBe("current");
        expect(fs.existsSync(filePath)).toBe(true);
    });

    it.each(["del", "clear"])("keeps an ignored JSON file out after %s empties SQLite", async (operation) => {
        const filePath = path.join(directory, "keyvalue-db.json");
        const first = compose(filePath);
        await first.handlers.load();
        await first.service.kvDB.set("plain", "current");
        await first.handlers.appUnload();
        const stale = JSON.stringify({ plain: "old" });
        fs.writeFileSync(filePath, stale);

        const second = compose(filePath);
        expect(await second.handlers.load()).toBe(true);
        expect(await second.service.kvDB.get("plain")).toBe("current");
        if (operation === "del") {
            await second.service.kvDB.del("plain");
        } else {
            await second.service.kvDB.clear();
        }
        expect(await second.service.kvDB.keys()).toEqual([]);
        await second.handlers.appUnload();

        const reopened = compose(filePath);
        expect(await reopened.handlers.load()).toBe(true);
        expect(await reopened.service.kvDB.get("plain")).toBeUndefined();
        expect(fs.readFileSync(filePath, "utf8")).toBe(stale);
    });

    it("remembers a skipped import for an existing SQLite database without a receipt", async () => {
        const filePath = path.join(directory, "keyvalue-db.json");
        const existing = createSqliteFileValueStore({
            filePath: path.join(directory, "keyvalue-db.sqlite"),
            namespace: "keyvalue-db",
            prefix: "",
        });
        await existing.setValue("plain", JSON.stringify("current"));
        await existing.dispose();
        fs.writeFileSync(filePath, JSON.stringify({ plain: "old" }));

        const first = compose(filePath);
        expect(await first.handlers.load()).toBe(true);
        expect(await first.service.kvDB.get("plain")).toBe("current");
        await first.service.kvDB.del("plain");
        await first.handlers.appUnload();

        const reopened = compose(filePath);
        expect(await reopened.handlers.load()).toBe(true);
        expect(await reopened.service.kvDB.get("plain")).toBeUndefined();
    });

    it("counts only visible keys when listing a page after JSON import", async () => {
        const filePath = path.join(directory, "keyvalue-db.json");
        fs.writeFileSync(filePath, JSON.stringify({ z: 1, zz: 2 }));
        const { service, handlers } = compose(filePath);
        expect(await handlers.load()).toBe(true);
        const db = service.kvDB;
        expect(await db.keys()).toEqual(["z", "zz"]);
        expect(await db.keys(undefined, 1)).toEqual(["z"]);
        expect(await db.keys(undefined, 0)).toEqual([]);
        expect(await db.keys({ lower: "z" } as IDBKeyRange, 1)).toEqual(["z"]);
        expect(await db.keys("node-kv-json-import-receipt")).toEqual([]);
    });

    it("applies operations in call order, and stores undefined as a deletion", async () => {
        const { service, handlers } = compose(path.join(directory, "state.json"));
        await handlers.load();
        const db = service.kvDB;
        void db.set("key", "first");
        void db.set("key", "second");
        expect(await db.get("key")).toBe("second");
        await db.set("key", undefined);
        expect(await db.keys()).toEqual([]);
    });

    it("lists a SimpleStore's keys within its prefix and range, counting after the range", async () => {
        const { service, handlers } = compose(path.join(directory, "state.json"));
        await handlers.load();
        const other = service.openSimpleStore("aa");
        const store = service.openSimpleStore("journal");
        for (const key of ["c", "a", "b"]) await other.set(key, 1);
        for (const key of ["c", "a", "b", "d"]) await store.set(key, 1);
        expect(await store.keys(undefined, undefined)).toEqual(["a", "b", "c", "d"]);
        expect(await store.keys("b", "c")).toEqual(["b", "c"]);
        expect(await store.keys(undefined, undefined, 2)).toEqual(["a", "b"]);
    });

    it.each(["{", "null", "[]"])("refuses corrupt state %s without replacing it", async (contents) => {
        const filePath = path.join(directory, "state.json");
        fs.writeFileSync(filePath, contents);
        const { service, handlers } = compose(filePath);
        expect(await handlers.load()).toBe(false);
        expect(() => service.kvDB).toThrow("not initialized");
        expect(fs.readFileSync(filePath, "utf-8")).toBe(contents);
        expect(fs.existsSync(path.join(directory, "state.sqlite"))).toBe(false);
    });
});
