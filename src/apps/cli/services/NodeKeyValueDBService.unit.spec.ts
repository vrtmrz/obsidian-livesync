import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
