import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fs, os, path } from "@vrtmrz/livesync-commonlib/node";
import { createServiceContext } from "@vrtmrz/livesync-commonlib/compat/services/base/ServiceBase";
import type { NodeKeyValueDBDependencies } from "./NodeKeyValueDBService";
import { NodeKeyValueDBService } from "./NodeKeyValueDBService";

describe("NodeKeyValueDBService.openSimpleStore", () => {
    it("creates a namespaced store handle before the backing database is initialised", () => {
        const dependencies = {
            appLifecycle: { onSettingLoaded: { addHandler: vi.fn() } },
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
            appLifecycle: { onSettingLoaded: { addHandler: vi.fn() } },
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
            appLifecycle: { onSettingLoaded: event("load") },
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

    it("lists namespaced keys in order, applying inclusive bounds before the count", async () => {
        const filePath = path.join(directory, "state.json");
        const { service, handlers } = compose(filePath);
        expect(await handlers.load()).toBe(true);
        const unrelated = service.openSimpleStore<boolean>("unrelated");
        await unrelated.set("first", true);
        await unrelated.set("second", true);

        const observations = service.openSimpleStore<boolean>("observations");
        for (const key of ["document:z", "document:a", "\uffff.md", "document:b", ""]) {
            await observations.set(key, true);
        }

        const reopened = compose(filePath);
        expect(await reopened.handlers.load()).toBe(true);
        const store = reopened.service.openSimpleStore("observations");
        await expect(store.keys("document:b", undefined, 2)).resolves.toEqual(["document:b", "document:z"]);
        await expect(store.keys("document:b", "document:z")).resolves.toEqual(["document:b", "document:z"]);
        await expect(store.keys(undefined, undefined)).resolves.toEqual([
            "",
            "document:a",
            "document:b",
            "document:z",
            "\uffff.md",
        ]);
    });

    it("keeps the last committed state visible after a write fails and permits retry", async () => {
        const filePath = path.join(directory, "state.json");
        const { service, handlers } = compose(filePath);
        expect(await handlers.load()).toBe(true);
        const store = service.openSimpleStore<string>("observations");
        await store.set("checkpoint", "committed");
        await store.set("document:note", "observed");

        const backup = path.join(directory, "previous.json");
        fs.renameSync(filePath, backup);
        fs.mkdirSync(filePath);
        try {
            await expect(store.set("checkpoint", "next")).rejects.toThrow();
            await expect(store.get("checkpoint")).resolves.toBe("committed");
            const anotherHandle = service.openSimpleStore<string>("observations");
            await expect(anotherHandle.get("checkpoint")).resolves.toBe("committed");

            await expect(store.delete("document:note")).rejects.toThrow();
            await expect(store.get("document:note")).resolves.toBe("observed");
            await expect(service.kvDB.clear()).rejects.toThrow();
            await expect(store.keys(undefined, undefined)).resolves.toEqual(["checkpoint", "document:note"]);
        } finally {
            fs.rmdirSync(filePath);
            fs.renameSync(backup, filePath);
        }

        await store.set("checkpoint", "next");
        await store.delete("document:note");
        await expect(store.get("checkpoint")).resolves.toBe("next");
        const reopened = compose(filePath);
        expect(await reopened.handlers.load()).toBe(true);
        const persisted = reopened.service.openSimpleStore<string>("observations");
        await expect(persisted.get("checkpoint")).resolves.toBe("next");
        await expect(persisted.get("document:note")).resolves.toBeUndefined();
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
        expect(JSON.parse(fs.readFileSync(filePath, "utf-8"))["queued-files"]).toEqual(["unique-edit.md"]);
    });

    it.each(["{", "null", "[]"])("refuses corrupt state %s without replacing it", async (contents) => {
        const filePath = path.join(directory, "state.json");
        fs.writeFileSync(filePath, contents);
        const { service, handlers } = compose(filePath);
        expect(await handlers.load()).toBe(false);
        expect(() => service.kvDB).toThrow("not initialized");
        expect(fs.readFileSync(filePath, "utf-8")).toBe(contents);
    });
});
