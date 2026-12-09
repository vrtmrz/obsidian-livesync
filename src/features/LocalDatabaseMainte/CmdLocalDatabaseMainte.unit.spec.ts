import { describe, expect, it, onTestFinished, vi } from "vitest";
import PouchDB from "pouchdb-core";
import MemoryAdapter from "pouchdb-adapter-memory";

const { onEvent } = vi.hoisted(() => ({
    onEvent: vi.fn<(name: string, listener: () => unknown) => void>(),
}));

vi.mock("octagonal-wheels/number", () => ({
    sizeToHumanReadable: vi.fn((value: number) => `${value} B`),
}));
vi.mock("octagonal-wheels/concurrency/lock_v2", () => ({
    withLock: vi.fn((_key: string, task: () => unknown) => task()),
}));
vi.mock("octagonal-wheels/collection", () => ({
    arrayToChunkedArray: vi.fn((values: unknown[]) => [values]),
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/utils", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@vrtmrz/livesync-commonlib/compat/common/utils")>();
    return {
        ...actual,
        delay: vi.fn(async () => undefined),
    };
});
vi.mock("@/features/LiveSyncCommands", () => ({
    LiveSyncCommands: class LiveSyncCommands {
        core!: { settings: unknown; services: any; localDatabase: any };
        get settings() {
            return this.core.settings;
        }
        get services() {
            return this.core.services;
        }
        get localDatabase() {
            return this.core.localDatabase;
        }
        _isDatabaseReady() {
            return this.core.services.database.isDatabaseReady();
        }
    },
}));
vi.mock("@/common/events", () => ({
    EVENT_ANALYSE_DB_USAGE: "analyse",
    EVENT_REQUEST_PERFORM_GC_V3: "gc",
    eventHub: { onEvent },
}));
import {
    DEFAULT_SETTINGS,
    REMOTE_COUCHDB,
    REMOTE_MINIO,
    REMOTE_P2P,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { LocalDatabaseMaintenance } from "./CmdLocalDatabaseMainte";
import { ensureLocalDatabaseMaintenancePrerequisites } from "./maintenancePrerequisites";
import { EVENT_REQUEST_PERFORM_GC_V3 } from "@/common/events";
import { createServiceContext } from "@vrtmrz/livesync-commonlib/context";
import { InjectableReplicatorService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableReplicatorService";
import { readCouchDBGCControl } from "@vrtmrz/livesync-commonlib/replication";

PouchDB.plugin(MemoryAdapter);
const missingGCRecord = () => Promise.reject({ status: 404 });
const connectWithoutGC = async () => ({ db: { get: missingGCRecord }, close: async () => {} });

function createReplicatorService() {
    return new InjectableReplicatorService(createServiceContext(), {
        registerLifecycleHandlers: false,
        appLifecycleService: { getUnresolvedMessages: { addHandler: vi.fn() } },
    } as never);
}

function createPrerequisites(settingsOverride: Partial<typeof DEFAULT_SETTINGS> = {}) {
    const askSelectStringDialogue = vi.fn(
        async (
            _message: string,
            _buttons: readonly ["Apply and continue", "Cancel"],
            _options: { title: string; defaultAction: "Cancel" }
        ): Promise<"Apply and continue" | "Cancel" | false | undefined> => "Apply and continue"
    );
    const applyPartial = vi.fn(async () => undefined);
    const settings = {
        ...DEFAULT_SETTINGS,
        doNotUseFixedRevisionForChunks: false,
        readChunksOnline: true,
        ...settingsOverride,
    };

    return { settings, askSelectStringDialogue, applyPartial };
}

describe("LocalDatabaseMaintenance prerequisites", () => {
    it("shows Garbage Collection only in applicable Edge Case mode", () => {
        const commands: Array<{
            id: string;
            checkCallback?: (checking: boolean) => boolean | void;
        }> = [];
        const settings: {
            useAdvancedMode: boolean;
            useEdgeCaseMode: boolean;
            useCoordinatedGC: boolean;
            remoteType: string;
            couchDB_URI: string;
            couchDB_DBNAME: string;
        } = {
            useAdvancedMode: false,
            useEdgeCaseMode: false,
            useCoordinatedGC: false,
            remoteType: REMOTE_COUCHDB,
            couchDB_URI: "https://example.test",
            couchDB_DBNAME: "vault",
        };
        const maintenance = Object.create(LocalDatabaseMaintenance.prototype) as LocalDatabaseMaintenance;
        Object.assign(maintenance, {
            core: {
                settings,
                services: {
                    API: {
                        addCommand: vi.fn((command) => commands.push(command)),
                    },
                },
            },
            _isDatabaseReady: vi.fn(() => true),
        });

        onEvent.mockClear();
        maintenance.onload();
        expect(onEvent).toHaveBeenCalledTimes(1);
        expect(onEvent).toHaveBeenCalledWith(EVENT_REQUEST_PERFORM_GC_V3, expect.any(Function));

        const garbageCollect = commands.find(({ id }) => id === "gc-v3");
        expect(garbageCollect?.checkCallback?.(true)).toBe(false);

        settings.useAdvancedMode = true;
        expect(garbageCollect?.checkCallback?.(true)).toBe(false);

        settings.useEdgeCaseMode = true;
        expect(garbageCollect?.checkCallback?.(true)).toBe(true);

        settings.useCoordinatedGC = true;
        expect(garbageCollect?.checkCallback?.(true)).toBe(false);
        expect(garbageCollect?.checkCallback?.(false)).toBe(false);
        settings.useCoordinatedGC = false;

        settings.remoteType = REMOTE_P2P;
        expect(garbageCollect?.checkCallback?.(true)).toBe(false);

        settings.remoteType = REMOTE_MINIO;
        expect(garbageCollect?.checkCallback?.(true)).toBe(false);
    });

    it("asks to disable on-demand chunk fetching before maintenance actions", async () => {
        const { settings, askSelectStringDialogue, applyPartial } = createPrerequisites();

        const result = await ensureLocalDatabaseMaintenancePrerequisites({
            operationName: "Garbage Collection",
            settings: {
                readChunksOnline: settings.readChunksOnline,
            },
            askSelectStringDialogue,
            applyPartial,
        });

        expect(result).toBe(true);
        expect(askSelectStringDialogue).toHaveBeenCalledWith(
            expect.stringContaining("Garbage Collection requires the following settings"),
            ["Apply and continue", "Cancel"],
            {
                title: "Garbage Collection prerequisites",
                defaultAction: "Cancel",
            }
        );
        expect(applyPartial).toHaveBeenCalledWith(
            {
                readChunksOnline: false,
            },
            true
        );
        expect(vi.mocked(askSelectStringDialogue).mock.calls[0]?.[0]).not.toContain("Compute revisions for chunks");
    });

    it("cancels maintenance actions when prerequisite changes are rejected", async () => {
        const { settings, askSelectStringDialogue, applyPartial } = createPrerequisites();
        askSelectStringDialogue.mockResolvedValueOnce("Cancel");

        const result = await ensureLocalDatabaseMaintenancePrerequisites({
            operationName: "Garbage Collection",
            settings: {
                readChunksOnline: settings.readChunksOnline,
            },
            askSelectStringDialogue,
            applyPartial,
        });

        expect(result).toBe(false);
        expect(applyPartial).not.toHaveBeenCalled();
    });

    it("continues without asking when prerequisite settings already match", async () => {
        const { settings, askSelectStringDialogue, applyPartial } = createPrerequisites({
            doNotUseFixedRevisionForChunks: true,
            readChunksOnline: false,
        });

        const result = await ensureLocalDatabaseMaintenancePrerequisites({
            operationName: "Garbage Collection",
            settings: {
                readChunksOnline: settings.readChunksOnline,
            },
            askSelectStringDialogue,
            applyPartial,
        });

        expect(askSelectStringDialogue).not.toHaveBeenCalled();
        expect(applyPartial).not.toHaveBeenCalled();
    });

    it("retirement guard: ignores the obsolete fixed-revision key as a maintenance prerequisite", async () => {
        const { settings, askSelectStringDialogue, applyPartial } = createPrerequisites({
            doNotUseFixedRevisionForChunks: false,
            readChunksOnline: false,
        });

        const result = await ensureLocalDatabaseMaintenancePrerequisites({
            operationName: "Garbage Collection",
            settings: {
                readChunksOnline: settings.readChunksOnline,
            },
            askSelectStringDialogue,
            applyPartial,
        });

        expect(result).toBe(true);
        expect(askSelectStringDialogue).not.toHaveBeenCalled();
        expect(applyPartial).not.toHaveBeenCalled();
    });

    it("describes the current chunk-recreation action without promising historical recovery", async () => {
        const maintenance = Object.create(LocalDatabaseMaintenance.prototype) as LocalDatabaseMaintenance;
        const askSelectStringDialogue = vi.fn().mockResolvedValue("Cancel");
        Object.assign(maintenance, {
            core: {
                confirm: {
                    askSelectStringDialogue,
                },
            },
            _log: vi.fn(),
        });
        vi.spyOn(maintenance, "ensureAvailable").mockResolvedValue(true);
        vi.spyOn(maintenance, "trackChanges").mockResolvedValue(undefined);

        await maintenance.performGC();

        const message = vi.mocked(askSelectStringDialogue).mock.calls[0]?.[0] as string;
        expect(message).toContain("Hatch -> Recreate chunks for current Vault files");
        expect(message).toContain("only from files currently present in the Vault");
        expect(message).not.toContain("Recreate missing chunks for all files");
    });
});

describe("LocalDatabaseMaintenance Garbage Collection V3", () => {
    it("does not read the local database before readiness is confirmed", async () => {
        const maintenance = Object.create(LocalDatabaseMaintenance.prototype) as LocalDatabaseMaintenance;
        const localDatabase = vi.fn(() => {
            throw new Error("The local database is not ready.");
        });
        const connect = vi.fn();
        const replicate = vi.fn();
        Object.assign(maintenance, {
            core: {
                settings: { ...DEFAULT_SETTINGS, remoteType: REMOTE_COUCHDB },
                replicator: {
                    connectRemoteCouchDBWithSetting: connect,
                    openOneShotReplication: replicate,
                    getConnectedDeviceList: vi.fn(),
                },
                services: { database: { isDatabaseReady: vi.fn(() => false) } },
            },
            _notice: vi.fn(),
        });
        Object.defineProperty(maintenance.core, "localDatabase", { get: localDatabase });
        const ensureAvailable = vi.spyOn(maintenance, "ensureAvailable").mockResolvedValue(true);

        await expect(maintenance.gcv3()).resolves.toBeUndefined();

        expect(localDatabase).not.toHaveBeenCalled();
        expect(ensureAvailable).not.toHaveBeenCalled();
        expect(connect).not.toHaveBeenCalled();
        expect(replicate).not.toHaveBeenCalled();
    });

    it.each(["direct call", "event"])(
        "refuses legacy collection when Coordinated GC is enabled via %s",
        async (trigger) => {
            const maintenance = Object.create(LocalDatabaseMaintenance.prototype) as LocalDatabaseMaintenance;
            const localGet = vi.fn(missingGCRecord);
            const connect = vi.fn();
            const replicate = vi.fn();
            const getConnectedDeviceList = vi.fn();
            const confirm = vi.fn();
            const notice = vi.fn();
            const commandRegistration = vi.fn();
            const allChunks = vi.fn();
            Object.assign(maintenance, {
                core: {
                    settings: {
                        ...DEFAULT_SETTINGS,
                        remoteType: REMOTE_COUCHDB,
                        couchDB_URI: "https://example.test",
                        couchDB_DBNAME: "vault",
                        useCoordinatedGC: true,
                    },
                    replicator: {
                        connectRemoteCouchDBWithSetting: connect,
                        openOneShotReplication: replicate,
                        getConnectedDeviceList,
                    },
                    services: { API: { addCommand: commandRegistration } },
                    confirm: { askSelectStringDialogue: confirm },
                    localDatabase: {
                        localDatabase: { get: localGet, bulkDocs: vi.fn() },
                        allChunks,
                    },
                },
                _notice: notice,
                _log: vi.fn(),
            });
            const ensureAvailable = vi.spyOn(maintenance, "ensureAvailable");

            if (trigger === "direct call") {
                await maintenance.gcv3();
            } else {
                onEvent.mockClear();
                maintenance.onload();
                const registeredEvent = onEvent.mock.calls.find(([eventName]) => eventName === EVENT_REQUEST_PERFORM_GC_V3);
                expect(registeredEvent).toBeDefined();
                await registeredEvent?.[1]();
            }

            expect.soft(notice).toHaveBeenCalledWith(
                "Legacy garbage collection is unavailable when Coordinated GC is enabled. Please use 'Collect unused Chunks' in Coordinated garbage collection instead."
            );
            expect.soft(localGet).not.toHaveBeenCalled();
            expect.soft(connect).not.toHaveBeenCalled();
            expect.soft(allChunks).not.toHaveBeenCalled();
            expect.soft(replicate).not.toHaveBeenCalled();
            expect.soft(getConnectedDeviceList).not.toHaveBeenCalled();
            expect.soft(confirm).not.toHaveBeenCalled();
            expect.soft(ensureAvailable).not.toHaveBeenCalled();
            if (trigger === "event") expect.soft(commandRegistration).toHaveBeenCalledOnce();
        }
    );

    it("does not report remote compaction as successful after its completion wait times out", async () => {
        const maintenance = Object.create(LocalDatabaseMaintenance.prototype) as LocalDatabaseMaintenance;
        const notice = vi.fn();
        const remoteDatabase = {
            compact: vi.fn(async () => ({ ok: true })),
            info: vi.fn(async () => ({ compact_running: true })),
            close: vi.fn(async () => undefined),
        };
        Object.assign(maintenance, {
            core: {
                replicator: {
                    connectRemoteCouchDBWithSetting: vi.fn(async () => ({ db: remoteDatabase })),
                },
                settings: {
                    ...DEFAULT_SETTINGS,
                    remoteType: REMOTE_COUCHDB,
                },
            },
            _notice: notice,
        });

        await maintenance.compactDatabase();

        expect(notice).toHaveBeenCalledWith("Compaction on remote database timed out.", "gc-compact");
        expect(notice).not.toHaveBeenCalledWith(
            "Compaction on remote database completed successfully.",
            "gc-compact"
        );
        expect(remoteDatabase.close).toHaveBeenCalledOnce();
    });

    it.each([
        ["no device progress entries", {}],
        [
            "an unparseable device progress entry",
            {
                "device-a": {
                    progress: "",
                    device_name: "Device A",
                    app_version: "1.12.7",
                    plugin_version: "1.0.0-beta.0",
                },
            },
        ],
        [
            "a missing device progress entry",
            {
                "device-a": {
                    device_name: "Device A",
                    app_version: "1.12.7",
                    plugin_version: "1.0.0-beta.0",
                },
            },
        ],
    ] as const)("cancels before collection when the milestone has %s", async (_case, nodeInfo) => {
        const maintenance = Object.create(LocalDatabaseMaintenance.prototype) as LocalDatabaseMaintenance;
        const pushModes: string[] = [];
        const allChunks = vi.fn(async () => ({
            used: new Set<string>(),
            existing: new Map(),
        }));
        const replicator = {
            connectRemoteCouchDBWithSetting: connectWithoutGC,
            openOneShotReplication: vi.fn(async (...args: unknown[]) => {
                pushModes.push(String(args[3]));
                return true;
            }),
            getConnectedDeviceList: vi.fn(async () => ({
                accepted_nodes: Object.keys(nodeInfo),
                node_info: nodeInfo,
            })),
        };
        const notice = vi.fn();
        Object.assign(maintenance, {
            core: {
                settings: {
                    ...DEFAULT_SETTINGS,
                    remoteType: REMOTE_COUCHDB,
                },
                replicator,
                services: {
                    database: { isDatabaseReady: () => true },
                    replicator: createReplicatorService(),
                },
                confirm: {
                    askSelectStringDialogue: vi.fn(async () => "Proceed Garbage Collection"),
                },
                localDatabase: {
                    allChunks,
                    localDatabase: {
                        get: missingGCRecord,
                        bulkDocs: vi.fn(async () => []),
                    },
                },
            },
            _notice: notice,
        });
        vi.spyOn(maintenance, "ensureAvailable").mockResolvedValue(true);
        vi.spyOn(maintenance, "compactDatabase").mockResolvedValue(undefined);
        vi.spyOn(maintenance, "clearHash").mockImplementation(() => undefined);

        await maintenance.gcv3();

        expect(allChunks).not.toHaveBeenCalled();
        expect(pushModes).toEqual(["sync"]);
        expect(notice).toHaveBeenCalledWith(
            "No connected device information found. Cancelling Garbage Collection."
        );
    });

    it.each([
        "remote control",
        "remote admission",
        "applied",
        "applying",
        "owner",
        "opt-in during confirmation",
    ])(
        "leaves local Chunks intact when legacy GC is blocked by %s",
        async (binding) => {
            const local = new PouchDB(crypto.randomUUID(), { adapter: "memory" });
            const remote = new PouchDB(crypto.randomUUID(), { adapter: "memory" });
            try {
                const leaf = { _id: "h:retained", type: "leaf", data: "required by an offline device" };
                const { rev } = await local.put(leaf);
                const enableGC = () =>
                    remote.put({
                        _id: "/sys:gc:control-v1",
                        state: "open",
                        completedGeneration: 0,
                        members: [],
                    });
                const optInDuringConfirmation = binding === "opt-in during confirmation";
                const late = optInDuringConfirmation;
                if (binding === "remote control" || binding === "remote admission") {
                    await enableGC();
                } else if (!late) {
                    await local.put({
                        _id: "_local/livesync-gc-applied-v1",
                        deviceId: "device",
                        databaseId: "db",
                        remoteId: "remote",
                        lastAppliedGC: binding === "applied" ? 1 : 0,
                        ...(binding === "applying" ? { applyingGeneration: 1 } : {}),
                        ...(binding === "owner" ? { activeRun: { remoteId: "remote", runId: "run" } } : {}),
                    });
                }
                const close = vi.fn(async () => {});
                const open = vi.fn(async (settings: typeof DEFAULT_SETTINGS) => {
                    if (binding === "remote admission" && !settings.useCoordinatedGC && (await readCouchDBGCControl(remote))) {
                        return "The remote requires Coordinated GC.";
                    }
                    return { db: remote, close };
                });
                const replicate = vi.fn(async () => true);
                const scan = vi.fn(async () => ({
                    used: new Set(),
                    existing: new Map([[leaf._id, { ...leaf, _rev: rev }]]),
                }));
                const maintenance = Object.create(LocalDatabaseMaintenance.prototype) as LocalDatabaseMaintenance;
                const notice = vi.fn();
                const settings = { ...DEFAULT_SETTINGS, remoteType: REMOTE_COUCHDB, useCoordinatedGC: false };
                Object.assign(maintenance, {
                    core: {
                        settings,
                        replicator: {
                            connectRemoteCouchDBWithSetting: open,
                            openOneShotReplication: replicate,
                            getConnectedDeviceList: async () => ({
                                accepted_nodes: [],
                                node_info: { device: { progress: "1" } },
                            }),
                        },
                        services: {
                            database: { isDatabaseReady: () => true },
                            replicator: createReplicatorService(),
                        },
                        localDatabase: { localDatabase: local, allChunks: scan },
                        confirm: {
                            askSelectStringDialogue: async () => {
                                if (optInDuringConfirmation) {
                                    settings.useCoordinatedGC = true;
                                }
                                return "Proceed Garbage Collection";
                            },
                        },
                    },
                    _notice: notice,
                });
                vi.spyOn(maintenance, "ensureAvailable").mockResolvedValue(true);
                const compact = vi.spyOn(maintenance, "compactDatabase").mockResolvedValue(undefined);
                vi.spyOn(maintenance, "clearHash").mockImplementation(() => {});

                await maintenance.gcv3();

                await expect(local.get(leaf._id)).resolves.toMatchObject({ _rev: rev, data: leaf.data });
                if (binding === "remote admission") {
                    expect(notice).toHaveBeenCalledWith("The remote requires Coordinated GC.");
                } else if (!optInDuringConfirmation) {
                    expect(notice).toHaveBeenCalledWith(
                        "Legacy garbage collection is unavailable when Coordinated GC is enabled. Please use 'Collect unused Chunks' in Coordinated garbage collection instead."
                    );
                }
                if (binding === "remote control" || binding === "remote admission" || late) {
                    expect(open).toHaveBeenCalledExactlyOnceWith(
                        { ...settings, useCoordinatedGC: false }, false, false, true
                    );
                } else {
                    expect(open).not.toHaveBeenCalled();
                }
                expect(close).toHaveBeenCalledTimes(binding === "remote control" || late ? 1 : 0);
                expect(replicate).toHaveBeenCalledTimes(late ? 1 : 0);
                if (late) expect(replicate).toHaveBeenCalledWith(expect.anything(), false, false, "sync");
                expect(scan).not.toHaveBeenCalled();
                expect(compact).not.toHaveBeenCalled();
            } finally {
                await local.destroy();
                await remote.destroy();
            }
        }
    );

    const checkpoints = ["neither step", "pushOnly", "compaction"] as const;
    it.each(checkpoints)("checks GC and counts finite transfers (%s)", async (blocked) => {
        const maintenance = Object.create(LocalDatabaseMaintenance.prototype) as LocalDatabaseMaintenance;
        const service = createReplicatorService();
        const transfers: { mode: string; active: number }[] = [];
        const remote = new PouchDB(crypto.randomUUID(), { adapter: "memory" });
        onTestFinished(async () => {
            await remote.destroy();
        });
        const close = vi.fn(async () => {});
        const settings = { ...DEFAULT_SETTINGS, remoteType: REMOTE_COUCHDB };
        const open = vi.fn(async () => ({ db: remote, close }));
        const deletedChunks: Array<{ _id: string; _rev?: string; _deleted?: boolean }> = [];
        const allChunks = vi.fn(async () => ({
            used: new Set(["h:winner", "h:conflict"]),
            existing: new Map([
                ["h:winner", { _id: "h:winner", _rev: "1-winner", type: "leaf", data: "winner" }],
                ["h:conflict", { _id: "h:conflict", _rev: "1-conflict", type: "leaf", data: "conflict" }],
                ["h:obsolete", { _id: "h:obsolete", _rev: "1-obsolete", type: "leaf", data: "obsolete" }],
            ]),
        }));
        const rawDocuments = new Map<string, object>([
            [
                "note.md",
                {
                    _id: "note.md",
                    _rev: "2-winner",
                    _conflicts: ["2-conflict"],
                    type: "plain",
                    children: ["h:winner"],
                },
            ],
            ["h:winner", { _id: "h:winner", _rev: "1-winner", type: "leaf", data: "winner" }],
            ["h:conflict", { _id: "h:conflict", _rev: "1-conflict", type: "leaf", data: "conflict" }],
            ["h:obsolete", { _id: "h:obsolete", _rev: "1-obsolete", type: "leaf", data: "obsolete" }],
        ]);
        const findEntryNames = vi.fn(async function* () {
            yield* rawDocuments.keys();
        });
        const getRaw = vi.fn(async (id: string) => rawDocuments.get(id));
        const localDatabase = {
            allChunks,
            localDatabase: {
                get: missingGCRecord,
                info: vi.fn(async () => ({ doc_count: rawDocuments.size })),
                bulkDocs: vi.fn(async (docs: Array<{ _id: string; _rev?: string; _deleted?: boolean }>) => {
                    deletedChunks.push(...docs);
                    if (blocked === "pushOnly") settings.useCoordinatedGC = true;
                    return docs.map(({ _id }) => ({ ok: true, id: _id, rev: "2-deleted" }));
                }),
            },
            findEntryNames,
            getRaw,
        };
        const replicator = {
            connectRemoteCouchDBWithSetting: open,
            openOneShotReplication: vi.fn(
                async (
                    _settings: typeof DEFAULT_SETTINGS,
                    _showResult: boolean,
                    _ignoreCleanLock: boolean,
                    mode: string
                ) => {
                    transfers.push({ mode, active: service.finiteReplicationActivityCount.value });
                    if (mode === "pushOnly" && blocked === "compaction") settings.couchDB_DBNAME = "replacement";
                    return true;
                }
            ),
            getConnectedDeviceList: vi.fn(async () => ({
                accepted_nodes: ["device-a"],
                node_info: {
                    "device-a": {
                        progress: "10-local",
                        device_name: "Device A",
                        app_version: "1.12.7",
                        plugin_version: "1.0.0-beta.0",
                    },
                },
            })),
        };
        Object.assign(maintenance, {
            core: {
                settings,
                replicator,
                services: {
                    database: { isDatabaseReady: () => true },
                    replicator: service,
                },
                confirm: {
                    askSelectStringDialogue: vi.fn(async () => "Proceed Garbage Collection"),
                },
                localDatabase,
            },
            _notice: vi.fn(),
        });
        vi.spyOn(maintenance, "ensureAvailable").mockResolvedValue(true);
        vi.spyOn(maintenance, "compactDatabase").mockResolvedValue(undefined);
        vi.spyOn(maintenance, "clearHash").mockImplementation(() => undefined);

        await maintenance.gcv3();

        expect(allChunks).toHaveBeenCalledOnce();
        expect(findEntryNames).not.toHaveBeenCalled();
        expect(getRaw).not.toHaveBeenCalled();
        expect(deletedChunks).toEqual([
            {
                _id: "h:obsolete",
                _rev: "1-obsolete",
                _deleted: true,
            },
        ]);
        expect(replicator.openOneShotReplication).toHaveBeenCalledTimes(blocked === "pushOnly" ? 1 : 2);
        expect(maintenance.compactDatabase).toHaveBeenCalledTimes(blocked === "neither step" ? 1 : 0);
        const expectedModes = blocked === "pushOnly" ? ["sync"] : ["sync", "pushOnly"];
        expect(transfers).toEqual(expectedModes.map((mode) => ({ mode, active: 1 })));
        expect(service.finiteReplicationActivityCount.value).toBe(0);
        expect(open).toHaveBeenCalledOnce();
        expect(close).toHaveBeenCalledOnce();
    });
});
