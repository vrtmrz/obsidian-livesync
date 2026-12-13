import { describe, expect, it, vi } from "vitest";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import { MemoryValueStore } from "@vrtmrz/value-store";
import { SettingService } from "@vrtmrz/livesync-commonlib/compat/services/base/SettingService";
import { createServiceContext } from "@vrtmrz/livesync-commonlib/context";
import { DEFAULT_SETTINGS, type ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/settings";
import { NODEINFO_DOCID } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { LOG_LEVEL_INFO, LOG_LEVEL_NOTICE } from "octagonal-wheels/common/logger";
import { encodeIdentity, readPouchIdentity } from "@vrtmrz/livesync-commonlib/compat/pouchdb/localDatabaseIdentity";
import { prepareAcceptedSetupSettings, mergeMarkdownSettings, createMarkdownSettings } from "@vrtmrz/livesync-commonlib/settings";
import PouchDB from "pouchdb-core";
import MemoryAdapter from "pouchdb-adapter-memory";
import { useLocalDatabaseIdentityFeature } from "./localDatabaseIdentity";
import { ObsidianRebuilder } from "@/serviceModules/ObsidianRebuilder";

PouchDB.plugin(MemoryAdapter);

class FixtureSettings extends SettingService {
    lastSavedSetting: unknown;
    failNextSave = false;
    protected async saveData(setting: unknown): Promise<void> {
        if (this.failNextSave) {
            this.failNextSave = false;
            throw new Error("settings could not be saved");
        }
        this.lastSavedSetting = JSON.parse(JSON.stringify(setting));
    }
    protected async loadData(): Promise<ObsidianLiveSyncSettings | undefined> {
        if (this.lastSavedSetting === undefined) return undefined;
        return JSON.parse(JSON.stringify(this.lastSavedSetting)) as ObsidianLiveSyncSettings;
    }
}

function createSetting(initial: Record<string, unknown> = {}) {
    const setting = new FixtureSettings(createServiceContext(), {
        deviceValues: new MemoryValueStore(),
        APIService: {
            getSystemVaultName: () => "vault",
            getAppID: () => "app",
            addLog: vi.fn(),
            confirm: { askString: vi.fn(async () => "") },
        },
    } as any);
    setting.settings = { ...DEFAULT_SETTINGS, isConfigured: true, remoteConfigurations: {}, activeConfigurationId: "" } as never;
    Object.assign(setting.settings, initial);
    return setting;
}

function pouchMock(name: string, pouchId: string | Error, node: string | null | Error) {
    return {
        name,
        id: async () => {
            if (pouchId instanceof Error) throw pouchId;
            return pouchId;
        },
        get: async (docId: string) => {
            if (docId !== NODEINFO_DOCID) throw new Error(`unexpected get ${docId}`);
            if (node instanceof Error) throw node;
            if (node === null) throw Object.assign(new Error("missing"), { status: 404, name: "not_found" });
            return { _id: docId, nodeid: node };
        },
    };
}

function dbMock(pouch: any) {
    return {
        isReady: true,
        readFromDatabase: async <T>(operation: (pouch: any) => Promise<T>): Promise<T> =>
            await operation(pouch),
    };
}

function setup(initialSettings: Record<string, unknown>, current: unknown) {
    const setting = createSetting(initialSettings);
    const handlers = new Map<string, Array<{ callback: (...args: any[]) => Promise<unknown>; priority?: number }>>();
    const event = (name: string) => ({
        addHandler: (callback: (...args: any[]) => Promise<unknown>, priority?: number) => {
            const list = handlers.get(name) ?? [];
            list.push({ callback, priority });
            handlers.set(name, list);
        },
    });
    const askSelectStringDialogue = vi.fn(async () => "Close and stay paused");
    let selection = { isCurrent: () => true };
    const services = {
        API: { addLog: vi.fn() },
        UI: { confirm: { askSelectStringDialogue } },
        setting,
        database: {
            localDatabaseDirect: current,
            isDatabaseReady: () => (current as { isReady?: boolean } | null)?.isReady === true,
            readiness: { capture: () => selection },
        },
        databaseEvents: {
            onDatabaseInitialisation: event("initialisation"),
            onAfterDatabaseRecovery: event("recovery"),
        },
        appLifecycle: {
            performRestart: vi.fn(),
            onLayoutReady: event("layout"),
        },
    };
    const serviceModules = {
        rebuilder: { clearFastFetchCheckpoint: vi.fn(async () => {}) },
    };
    const host = { services, serviceModules } as never;
    useLocalDatabaseIdentityFeature(host);
    const initHandlers = () => (handlers.get("initialisation") ?? []).map((entry) => entry.callback);
    const recoveryHandlers = () => (handlers.get("recovery") ?? []).map((entry) => entry.callback);
    const retireSelection = () => {
        selection.isCurrent = () => false;
        selection = { isCurrent: () => true };
    };
    return { setting, services, serviceModules, askSelectStringDialogue, initHandlers, recoveryHandlers, retireSelection };
}

describe("recording a rebuilt local database", () => {
    /** Binds the inherited recreation hook so tests can pass controlled Pouch reads to the real host override. */
    class TestObsidianRebuilder extends ObsidianRebuilder {
        recordRecreated = this.onLocalDatabaseRecreated.bind(this);
    }

    function createRecorder(setting: ReturnType<typeof createSetting>) {
        const rebuilder = new TestObsidianRebuilder({
            setting,
            API: { addLog: vi.fn(), getAppID: () => "app" },
            UI: { confirm: { askInPopup: vi.fn(), confirmWithMessage: vi.fn() } },
            database: { onDatabaseReset: { addHandler: vi.fn() } },
        } as never);
        return rebuilder.recordRecreated;
    }

    it("saves the selected Pouch name and ID in local settings", async () => {
        const pouch = new PouchDB(`rebuilt|${crypto.randomUUID()}`, { adapter: "memory" });
        const setting = createSetting({ localDatabaseIdentity: encodeIdentity("previous", "old-id") });
        const record = createRecorder(setting);
        try {
            const observed = await readPouchIdentity(pouch);
            expect(observed).toBeDefined();
            if (!observed) throw new Error("The rebuilt Pouch identity could not be read.");
            const expected = encodeIdentity(observed.name, observed.pouchId);
            await record(pouch);

            expect(setting.currentSettings().localDatabaseIdentity).toBe(expected);
            expect(setting.lastSavedSetting).toMatchObject({ localDatabaseIdentity: expected });
        } finally {
            await pouch.destroy();
        }
    });

    it("propagates a Pouch read failure without changing the saved identity", async () => {
        const failure = new DOMException("The database connection is closing.", "InvalidStateError");
        const pouch = pouchMock("recreated", failure, null);
        const previous = encodeIdentity("previous", "old-id");
        const setting = createSetting({ localDatabaseIdentity: previous });
        const save = vi.spyOn(setting, "savePartialSettings");

        await expect(createRecorder(setting)(pouch)).rejects.toBe(failure);

        expect(save).not.toHaveBeenCalled();
        expect(setting.currentSettings().localDatabaseIdentity).toBe(previous);
    });

    it("rejects an invalid identity before saving", async () => {
        const pouch = pouchMock("recreated", "", null);
        const setting = createSetting();
        const save = vi.spyOn(setting, "savePartialSettings");

        await expect(createRecorder(setting)(pouch)).rejects.toThrow(
            "The rebuilt local database identity could not be read."
        );
        expect(save).not.toHaveBeenCalled();
    });

    it("preserves live and persisted identity when the settings write fails", async () => {
        const pouch = pouchMock("recreated", "new-id", null);
        const previous = encodeIdentity("previous", "old-id");
        const setting = createSetting({ localDatabaseIdentity: previous });
        await setting.saveSettingData();
        setting.failNextSave = true;

        await expect(createRecorder(setting)(pouch)).rejects.toThrow(
            "settings could not be saved"
        );
        expect(setting.currentSettings().localDatabaseIdentity).toBe(previous);
        expect(setting.lastSavedSetting).toMatchObject({ localDatabaseIdentity: previous });
    });
});

describe("localDatabaseIdentity admission", () => {
    it("skips identity checks and all recovery work while the Vault is unconfigured", async () => {
        const db = dbMock(pouchMock("new", "new-id", null));
        const fixture = setup({ isConfigured: false }, db);
        const read = vi.spyOn(db, "readFromDatabase");
        const pause = vi.spyOn(fixture.setting, "applyPartial");
        const save = vi.spyOn(fixture.setting, "savePartialSettings");

        expect(fixture.initHandlers()).toHaveLength(1);
        await expect(fixture.initHandlers()[0](db, "ordinary")).resolves.toBe(true);

        expect(read).not.toHaveBeenCalled();
        expect(fixture.serviceModules.rebuilder.clearFastFetchCheckpoint).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
        expect(pause).not.toHaveBeenCalled();
        expect(fixture.askSelectStringDialogue).not.toHaveBeenCalled();
    });

    it("does not act on an identity read that finished after the selection changed", async () => {
        const pouch = pouchMock("other", "other-id", null);
        const db = dbMock(pouch);
        const fixture = setup({ localDatabaseIdentity: encodeIdentity("old", "old-id") }, db);
        const pause = vi.spyOn(fixture.setting, "applyPartial");
        const result = promiseWithResolvers<string>();
        vi.spyOn(pouch, "id").mockReturnValueOnce(result.promise);

        const check = fixture.initHandlers()[0](db, "ordinary");
        expect(pouch.id).toHaveBeenCalledOnce();
        fixture.retireSelection();
        result.resolve("other-id");

        await expect(check).resolves.toBe(false);
        expect(pause).not.toHaveBeenCalled();
        expect(fixture.askSelectStringDialogue).not.toHaveBeenCalled();
    });

    it.each(["unreadable node", "checkpoint failure"])(
        "pauses before prompting and never records a first identity after %s",
        async (failure) => {
            const node = failure === "unreadable node" ? new Error("node unavailable") : "existing-node";
            const db = dbMock(pouchMock("vault-db", "pouch-1", node));
            const fixture = setup({}, db);
            const clear = fixture.serviceModules.rebuilder.clearFastFetchCheckpoint;
            const save = vi.spyOn(fixture.setting, "savePartialSettings");
            const pause = vi.spyOn(fixture.setting, "applyPartial");
            if (failure === "checkpoint failure") {
                clear.mockRejectedValueOnce(new Error("checkpoint unavailable"));
            }

            await expect(fixture.initHandlers()[0](db, "ordinary")).resolves.toBe(false);

            expect(clear).toHaveBeenCalledTimes(failure === "checkpoint failure" ? 1 : 0);
            expect(save).not.toHaveBeenCalled();
            expect(fixture.setting.settings.localDatabaseIdentity).toBeUndefined();
            expect(pause).toHaveBeenCalledBefore(fixture.askSelectStringDialogue);
            const notices = fixture.services.API.addLog.mock.calls.filter(([, level]) => level === LOG_LEVEL_NOTICE);
            expect(notices).toHaveLength(failure === "checkpoint failure" ? 1 : 0);
            expect(fixture.askSelectStringDialogue).toHaveBeenCalledWith(
                expect.stringContaining("We could not confirm that this is the correct local database for this Vault."),
                ["Close and stay paused", "Restart Obsidian"],
                expect.any(Object)
            );
            expect(fixture.services.appLifecycle.performRestart).not.toHaveBeenCalled();
        }
    );

    it("keeps both opens paused with a single dialogue even if SCRAM settings cannot be saved", async () => {
        const db = dbMock(pouchMock("vault-db", "new-id", null));
        const fixture = setup({ localDatabaseIdentity: encodeIdentity("vault-db", "old-id") }, db);
        const reply = promiseWithResolvers<string>();
        fixture.askSelectStringDialogue.mockReturnValueOnce(reply.promise);
        fixture.setting.failNextSave = true;
        const [check] = fixture.initHandlers();

        try {
            await expect(check(db, "ordinary")).resolves.toBe(false);
            expect(fixture.setting.settings).toMatchObject({
                suspendFileWatching: true,
                suspendParseReplicationResult: true,
            });
            expect(fixture.services.API.addLog).toHaveBeenCalledWith(
                expect.stringContaining("Could not save the suspension settings. Staying paused for this session."),
                LOG_LEVEL_NOTICE,
                ""
            );
            await expect(check(db, "ordinary")).resolves.toBe(false);
            expect(fixture.askSelectStringDialogue).toHaveBeenCalledOnce();
        } finally {
            reply.resolve("Close and stay paused");
        }
    });

    it("leaves a successor alone when first registration loses its database selection", async () => {
        const db = dbMock(pouchMock("old", "old-id", "old-node"));
        const fixture = setup({}, db);
        fixture.serviceModules.rebuilder.clearFastFetchCheckpoint.mockImplementationOnce(async () => {
            fixture.retireSelection();
        });

        const [check] = fixture.initHandlers();
        await expect(check(db, "ordinary")).resolves.toBe(false);

        expect(fixture.setting.settings.localDatabaseIdentity).toBeUndefined();
        expect(fixture.setting.settings.suspendFileWatching).toBe(false);
        expect(fixture.askSelectStringDialogue).not.toHaveBeenCalled();
    });

    it("continues with the same database without touching settings or dialogue", async () => {
        const stored = encodeIdentity("vault-db", "pouch-1");
        const fixture = setup({ localDatabaseIdentity: stored }, dbMock(pouchMock("vault-db", "pouch-1", "node-1")));
        for (const handler of fixture.initHandlers()) {
            await expect(handler(fixture.services.database.localDatabaseDirect, "ordinary")).resolves.toBe(true);
        }
        expect(fixture.askSelectStringDialogue).not.toHaveBeenCalled();
        expect(fixture.setting.settings.localDatabaseIdentity).toBe(stored);
    });

    it("pauses on a different Pouch ID and offers explicit acceptance", async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const stored = encodeIdentity("vault-db", "pouch-1");
        const fixture = setup({ localDatabaseIdentity: stored }, dbMock(pouchMock("vault-db", "pouch-2", "node-1")));
        for (const handler of fixture.initHandlers()) {
            await expect(handler(fixture.services.database.localDatabaseDirect, "ordinary")).resolves.toBe(false);
        }
        await vi.waitFor(() => expect(fixture.askSelectStringDialogue).toHaveBeenCalled());
        expect(fixture.services.setting.currentSettings().suspendFileWatching).toBe(true);
        expect(fixture.services.setting.currentSettings().suspendParseReplicationResult).toBe(true);
        expect(fixture.askSelectStringDialogue).toHaveBeenCalledOnce();
        const optionsCall = fixture.askSelectStringDialogue.mock.calls[0] as unknown as [string, string[], object];
        expect(optionsCall[1]).toEqual(["Close and stay paused", "Use this local database", "Restart Obsidian"]);
        expect(optionsCall[2]).toMatchObject({
            defaultAction: "Close and stay paused",
            title: "Local database mismatch detected",
        });
        expect(optionsCall[0]).toContain("pauses file updates and synchronisation");
        expect(optionsCall[0]).toContain("wrong version of a note");
        expect(optionsCall[0]).toContain("The local database does not match the saved record for this Vault.");
        expect(optionsCall[0]).toContain("search for **Generate full report** in the command palette");
        expect(optionsCall[0]).toContain("troubleshooting guide in the Self-hosted LiveSync repository");
        const paragraphs = optionsCall[0].split("\n\n");
        const adoptionParagraph = paragraphs[paragraphs.length - 1];
        expect(adoptionParagraph).toContain("copying, editing, or restoring this plug-in's `data.json`");
        expect(adoptionParagraph).toContain("can leave a record for a different database");
        expect(adoptionParagraph).toContain("back up the Vault, then select **Use this local database**");
        expect(adoptionParagraph).toContain("records this database for future checks and restarts Obsidian");
        expect(adoptionParagraph).toContain("resume file monitoring and apply database changes to your Vault");
        expect(adoptionParagraph).toContain("Resuming these operations requires another restart.");
        expect(fixture.services.API.addLog).toHaveBeenCalledWith(
            expect.stringContaining("DB Name Matched"),
            LOG_LEVEL_INFO,
            expect.any(String)
        );
        expect(JSON.stringify(fixture.services.API.addLog.mock.calls)).not.toMatch(/vault-db|pouch-[12]/);
    });

    it("adopts the checked database only through an explicit choice, then restarts", async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const stored = encodeIdentity("vault-db", "pouch-1");
        const fixture = setup({ localDatabaseIdentity: stored }, dbMock(pouchMock("vault-db", "pouch-2", "node-1")));
        const order: string[] = [];
        fixture.serviceModules.rebuilder.clearFastFetchCheckpoint.mockImplementationOnce(async () => {
            order.push("checkpoint");
        });
        const originalSave = fixture.setting.savePartialSettings.bind(fixture.setting);
        vi.spyOn(fixture.setting, "savePartialSettings").mockImplementationOnce(async (partial: any) => {
            order.push("save");
            return originalSave(partial);
        });
        let accept!: (choice: string) => void;
        fixture.askSelectStringDialogue.mockReturnValueOnce(new Promise((resolve) => (accept = resolve)));
        for (const handler of fixture.initHandlers()) {
            await expect(handler(fixture.services.database.localDatabaseDirect, "ordinary")).resolves.toBe(false);
        }
        // The rejecting open has already rolled back the physical wrapper when the user answers.
        fixture.services.database.localDatabaseDirect = null;
        accept("Use this local database");
        await vi.waitFor(() => expect(fixture.services.appLifecycle.performRestart).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(order).toEqual(["checkpoint", "save"]);
        expect(fixture.setting.settings.localDatabaseIdentity).toBe(encodeIdentity("vault-db", "pouch-2"));
        expect(fixture.services.appLifecycle.performRestart).toHaveBeenCalledOnce();
    });

    it.each(["selected another handle", "retired the selection", "saved another identity"])(
        "ignores an old acceptance after it %s",
        async (change) => {
            const stored = encodeIdentity("vault-db", "pouch-1");
            const laterIdentity = encodeIdentity("vault-db", "pouch-3");
            const fixture = setup({ localDatabaseIdentity: stored }, dbMock(pouchMock("vault-db", "pouch-2", "node-1")));
            let accept!: (choice: string) => void;
            fixture.askSelectStringDialogue.mockReturnValueOnce(new Promise((resolve) => (accept = resolve)));

            await expect(fixture.initHandlers()[0](fixture.services.database.localDatabaseDirect)).resolves.toBe(false);
            fixture.services.database.localDatabaseDirect = null;
            switch (change) {
                case "selected another handle":
                    fixture.services.database.localDatabaseDirect = dbMock(pouchMock("vault-db", "pouch-3", "node-1"));
                    break;
                case "retired the selection":
                    fixture.retireSelection();
                    break;
                case "saved another identity":
                    await fixture.setting.savePartialSettings({ localDatabaseIdentity: laterIdentity });
                    break;
            }
            accept("Use this local database");
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(fixture.serviceModules.rebuilder.clearFastFetchCheckpoint).not.toHaveBeenCalled();
            expect(fixture.setting.settings.localDatabaseIdentity).toBe(
                change === "saved another identity" ? laterIdentity : stored
            );
            expect(fixture.services.appLifecycle.performRestart).not.toHaveBeenCalled();
        }
    );

    it("distinguishes an encoded pipe name boundary from its prefix", async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const stored = encodeIdentity("a|b", "pouch-1");
        const fixture = setup({ localDatabaseIdentity: stored }, dbMock(pouchMock("a", "pouch-1", "node-1")));
        for (const handler of fixture.initHandlers()) {
            await expect(handler(fixture.services.database.localDatabaseDirect, "ordinary")).resolves.toBe(false);
        }
        await vi.waitFor(() => expect(fixture.askSelectStringDialogue).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(fixture.askSelectStringDialogue).toHaveBeenCalledOnce();
        expect(fixture.services.API.addLog).toHaveBeenCalledWith(
            expect.stringContaining("No Match"),
            LOG_LEVEL_INFO,
            expect.any(String)
        );
    });

    it("never adopts a malformed record or an unreadable database", async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        for (const saved of [null, 42, "not|enough|parts", "%%|bad"] as const) {
            const fixture = setup(
                { localDatabaseIdentity: saved as never },
                dbMock(pouchMock("vault-db", "pouch-1", "node-1"))
            );
            for (const handler of fixture.initHandlers()) {
                await expect(handler(fixture.services.database.localDatabaseDirect, "ordinary")).resolves.toBe(false);
            }
            await vi.waitFor(() => expect(fixture.askSelectStringDialogue).toHaveBeenCalled());
            await new Promise((resolve) => setTimeout(resolve, 0));
            const options = (fixture.askSelectStringDialogue.mock.calls[0] as unknown as [string, string[], object])[1];
            expect(options).toEqual(["Close and stay paused", "Restart Obsidian"]);
            expect(fixture.setting.settings.localDatabaseIdentity).toBe(saved);
        }
        const unreadable = setup(
            { localDatabaseIdentity: encodeIdentity("vault-db", "pouch-1") },
            dbMock(pouchMock("vault-db", new Error("closed"), "node-1"))
        );
        for (const handler of unreadable.initHandlers()) {
            await expect(handler(unreadable.services.database.localDatabaseDirect, "ordinary")).resolves.toBe(false);
        }
        await vi.waitFor(() => expect(unreadable.askSelectStringDialogue).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 0));
        const unreadableOptions = (unreadable.askSelectStringDialogue.mock.calls[0] as unknown as [string, string[], object])[1];
        expect(unreadableOptions).not.toContain("Use this local database");
    });

    it("rejects a malformed record before reading the selected database", async () => {
        const pouch = pouchMock("vault-db", "pouch-1", "node-1");
        const database = dbMock(pouch);
        const read = vi.spyOn(database, "readFromDatabase");
        const fixture = setup({ localDatabaseIdentity: "not|enough|parts" }, database);
        for (const handler of fixture.initHandlers()) {
            await expect(handler(fixture.services.database.localDatabaseDirect, "ordinary")).resolves.toBe(false);
        }
        expect(read).not.toHaveBeenCalled();
        expect(fixture.setting.settings.localDatabaseIdentity).toBe("not|enough|parts");
        await vi.waitFor(() => expect(fixture.askSelectStringDialogue).toHaveBeenCalled());
    });

    it("registers an absent record only with an existing node ID", async () => {
        const fixture = setup({}, dbMock(pouchMock("vault-db", "pouch-9", "node-9")));
        for (const handler of fixture.initHandlers()) {
            await expect(handler(fixture.services.database.localDatabaseDirect, "ordinary")).resolves.toBe(true);
        }
        expect(fixture.setting.settings.localDatabaseIdentity).toBe(encodeIdentity("vault-db", "pouch-9"));
        expect(fixture.askSelectStringDialogue).not.toHaveBeenCalled();
        expect(fixture.serviceModules.rebuilder.clearFastFetchCheckpoint).toHaveBeenCalledOnce();
    });

    it("pauses an absent empty database without adopting it", async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const fixture = setup({}, dbMock(pouchMock("vault-db", "pouch-9", null)));
        for (const handler of fixture.initHandlers()) {
            await expect(handler(fixture.services.database.localDatabaseDirect, "ordinary")).resolves.toBe(false);
        }
        expect(fixture.setting.settings.localDatabaseIdentity).toBeUndefined();
        await vi.waitFor(() => expect(fixture.askSelectStringDialogue).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 0));
        const options = (fixture.askSelectStringDialogue.mock.calls[0] as unknown as [string, string[], object])[1];
        expect(options).not.toContain("Use this local database");
    });

    it("keeps a rejected identity out of later saves and fresh loads", async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const fixture = setup({}, dbMock(pouchMock("vault-db", "pouch-9", "node-9")));
        await fixture.setting.saveSettingData();
        fixture.setting.failNextSave = true;
        for (const handler of fixture.initHandlers()) {
            await expect(handler(fixture.services.database.localDatabaseDirect, "ordinary")).resolves.toBe(false);
        }
        expect(fixture.setting.settings.localDatabaseIdentity).toBeUndefined();
        expect(fixture.askSelectStringDialogue).toHaveBeenCalledWith(
            expect.stringContaining("We could not confirm that this is the correct local database for this Vault."),
            ["Close and stay paused", "Restart Obsidian"],
            expect.any(Object)
        );
        expect(fixture.services.API.addLog).toHaveBeenCalledWith(
            expect.stringContaining("Could not save the local database identity."),
            LOG_LEVEL_NOTICE,
            ""
        );
        await fixture.setting.saveSettingData();
        expect(fixture.setting.lastSavedSetting).not.toHaveProperty("localDatabaseIdentity");
        const reader = createSetting();
        vi.spyOn(reader as any, "loadData").mockResolvedValue(
            JSON.parse(JSON.stringify(fixture.setting.lastSavedSetting))
        );
        await reader.loadSettings();
        expect(reader.settings.localDatabaseIdentity).toBeUndefined();
    });

    it("allows the authorised destructive target without reading the database", async () => {
        const stored = encodeIdentity("vault-db", "pouch-1");
        const pouch = pouchMock("other-db", "other-id", null);
        const get = vi.spyOn(pouch, "get");
        const id = vi.spyOn(pouch, "id");
        const fixture = setup({ localDatabaseIdentity: stored }, dbMock(pouch));
        for (const handler of fixture.initHandlers()) {
            await expect(handler(fixture.services.database.localDatabaseDirect, "reset-target")).resolves.toBe(true);
        }
        expect(get).not.toHaveBeenCalled();
        expect(id).not.toHaveBeenCalled();
        expect(fixture.askSelectStringDialogue).not.toHaveBeenCalled();
    });

    it("leaves the admitted database alone after foreground recovery", () => {
        const stored = encodeIdentity("vault-db", "pouch-1");
        const fixture = setup({ localDatabaseIdentity: stored }, dbMock(pouchMock("vault-db", "pouch-1", "node-1")));
        expect(fixture.recoveryHandlers()).toHaveLength(0);
    });

    it("keeps shared settings free of the private identity", async () => {
        const stored = encodeIdentity("vault-db", "pouch-1");
        const incoming = { localDatabaseIdentity: encodeIdentity("other-db", "other-id"), syncOnSave: true };
        const prepared = prepareAcceptedSetupSettings(incoming, { importsCredentials: false });
        expect(prepared.settings).not.toHaveProperty("localDatabaseIdentity");
        const merged = mergeMarkdownSettings({ localDatabaseIdentity: stored } as never, {
            ...({} as Record<string, unknown>),
        } as never);
        expect(merged).not.toHaveProperty("localDatabaseIdentity");
        const markdown = createMarkdownSettings({ localDatabaseIdentity: stored } as never);
        expect(markdown).not.toHaveProperty("localDatabaseIdentity");
    });
});
