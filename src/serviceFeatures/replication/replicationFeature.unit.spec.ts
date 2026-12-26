import { describe, expect, it, vi } from "vitest";
import { createServiceContext } from "@vrtmrz/livesync-commonlib/context";
import {
    DEFAULT_SETTINGS,
    LOG_LEVEL_VERBOSE,
    REMOTE_COUCHDB,
    type FilePathWithPrefix,
    VERSIONING_DOCID,
    type EntryDoc,
    type DocumentID,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
    ContentReadError,
    NO_INTERACTION,
    REMOTE_FEATURE_GENERATION,
    type ReplicationPreparationResult,
} from "@vrtmrz/livesync-commonlib/replication";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import { EVENT_APPLICATION_READY, EVENT_FILE_SAVED, EVENT_SETTING_SAVED, eventHub } from "@/common/events";
import * as syncParams from "@vrtmrz/livesync-commonlib/compat/replication/SyncParamsHandler";
import { EVENT_FILE_CHANGED } from "@vrtmrz/livesync-commonlib/compat/events/coreEvents";
import { createReplicateResultProcessor } from "@/serviceModules/replication/createReplicateResultProcessor";
import { useReplicationFeature } from "./index";
import { ReplicateResultProcessor } from "@/serviceModules/replication/ReplicateResultProcessor";

type PreparationHandler = (showMessage: boolean) => Promise<ReplicationPreparationResult>;
type ParseHandler = (documents: PouchDB.Core.ExistingDocument<EntryDoc>[]) => Promise<boolean>;
type KeyValueDBFixture = {
    readonly kvDB: {
        get: (key: string) => Promise<unknown>;
        set: (key: string, value: unknown) => Promise<unknown>;
    };
};
type SetupOptions = {
    readonly reflectionRecovery?: boolean;
    readonly defersSnapshotRestoration?: boolean;
    readonly deferComposition?: boolean;
    readonly getLocalDatabase?: () => object;
    readonly keyValueDB?: KeyValueDBFixture;
    readonly onCloseActiveReplication?: () => Promise<boolean>;
};

function setup(options: SetupOptions = {}) {
    const defaultLocalDatabase = {
        localDatabase: {},
        getRaw: vi.fn(async () => {
            throw { status: 404 };
        }),
    };
    const {
        getLocalDatabase = () => defaultLocalDatabase,
        keyValueDB = {
            kvDB: {
                get: vi.fn(async () => undefined),
                set: vi.fn(async () => undefined),
            },
        },
        onCloseActiveReplication = vi.fn(async () => true),
    } = options;
    const read = vi.fn(async () => new Uint8Array([1]));
    const dispose = vi.fn(async () => undefined);
    const createRemoteResource = vi.fn(async () => ({ read, dispose }));
    const beforeReplicateHandlers = new Map<number, PreparationHandler>();
    const centralRemoteHandlers: PreparationHandler[] = [];
    const failureHandlers: ((target: unknown, error: unknown) => Promise<boolean>)[] = [];
    const finiteSuccessHandlers: (() => Promise<boolean>)[] = [];
    let parseHandler: ParseHandler | undefined;
    const services = {
        API: { addLog: vi.fn(), isMobile: vi.fn(() => false), isOnline: true },
        appLifecycle: {
            getUnresolvedMessages: { addHandler: vi.fn<(handler: () => Promise<string[]>) => void>() },
            isReady: vi.fn(() => true),
            isSuspended: vi.fn(() => false),
            onSettingLoaded: { addHandler: vi.fn<(handler: () => Promise<boolean>) => void>() },
            onBeforeUnload: { addHandler: vi.fn<(handler: () => Promise<boolean>) => void>() },
        },
        database: {
            isDatabaseReady: vi.fn(() => true),
            onDatabaseReset: { addHandler: vi.fn((handler: () => Promise<boolean>) => handler) },
            get localDatabase() {
                return getLocalDatabase();
            },
        },
        conflict: { reportConflictStatus: vi.fn(), queueCheckForIfOpen: vi.fn(async () => undefined) },
        context: createServiceContext(),
        databaseEvents: {
            onDatabaseInitialised: { addHandler: vi.fn<(handler: () => Promise<boolean>) => void>() },
            onBeforeDatabaseRecovery: { addHandler: vi.fn((handler: () => Promise<boolean>) => handler) },
            onAfterDatabaseRecovery: { addHandler: vi.fn((handler: () => Promise<boolean>) => handler) },
        },
        keyValueDB,
        path: {
            getPath: vi.fn((entry: { path: string }) => entry.path),
            path2id: vi.fn(async (path: string) => ("id:" + path) as DocumentID),
        },
        replication: {
            replicationResultCount: { value: 0 },
            reflectionRecovery: options.reflectionRecovery
                ? {
                      canRetainFailedReflection: () => true,
                      canRetryResource: () => true,
                  }
                : undefined,
            defersSnapshotRestoration: options.defersSnapshotRestoration === true,
            onBeforeReplicate: {
                addHandler: vi.fn((handler: PreparationHandler, priority = 0) => {
                    beforeReplicateHandlers.set(priority, handler);
                }),
            },
            onPrepareCentralRemoteReplication: {
                addHandler: vi.fn((handler: PreparationHandler) => centralRemoteHandlers.push(handler)),
            },
            onReplicationFailed: { addHandler: vi.fn() },
            onFileReflectionFailed: {
                addHandler: vi.fn((handler: (target: unknown, error: unknown) => Promise<boolean>) =>
                    failureHandlers.push(handler)
                ),
            },
            onFiniteReplicationCompleted: {
                addHandler: vi.fn((handler: () => Promise<boolean>) => finiteSuccessHandlers.push(handler)),
            },
            parseSynchroniseResult: {
                addHandler: vi.fn((handler: ParseHandler) => {
                    parseHandler = handler;
                }),
            },
            replicateUnattendedByEvent: vi.fn(async () => ({ status: "completed" as const })),
        },
        replicator: {
            createRemoteResource,
            onBeforeReplicatorPublication: { addHandler: vi.fn<(handler: () => Promise<boolean>) => void>() },
            onCloseActiveReplication,
        },
        setting: { currentSettings: vi.fn(() => ({})) },
        tweakValue: {},
        UI: { confirm: {} },
        vault: {
            isTargetFile: vi.fn(async () => true),
            isFileSizeTooLarge: vi.fn(() => false),
        },
    };
    const serviceModules = {
        fileHandler: { inspectCurrentFileProvenance: vi.fn(async () => false) },
        rebuilder: {},
        storageAccess: { isExists: vi.fn(async () => false) },
    };
    const processor = createReplicateResultProcessor({ services, serviceModules } as never);
    const host = { services, serviceModules: { ...serviceModules, replicateResultProcessor: processor } };
    if (!options.deferComposition) {
        useReplicationFeature(host as never);
    }

    return {
        host,
        services,
        failureHandlers,
        finiteSuccessHandlers,
        beforeReplicateHandlers,
        centralRemoteHandlers,
        context: services.context,
        createRemoteResource,
        dispose,
        get parseHandler() {
            return parseHandler;
        },
        onCloseActiveReplication,
        read,
    };
}

function deletionRecoveryHarness(source: "received" | "scan" = "received") {
    const entry = {
        _id: "deleted-target",
        _rev: "1-deletion",
        path: "deleted-target.md",
        type: "plain",
        deleted: true,
    };
    let current = entry;
    const original = { getRaw: vi.fn(async () => current) };
    const context = setup({
        reflectionRecovery: true,
        deferComposition: true,
        getLocalDatabase: () => original,
        keyValueDB: {
            kvDB: {
                get: async () => ({
                    queued: [],
                    processing: [],
                    pendingReflections: [
                        {
                            documentId: entry._id as DocumentID,
                            revision: entry._rev,
                            source,
                            state: "waiting",
                            automaticAttempted: false,
                            reason: "local-database",
                        },
                    ],
                }),
                set: async () => undefined,
            },
        },
    });
    const processor = context.host.serviceModules.replicateResultProcessor;
    useReplicationFeature(context.host as never);
    return {
        context,
        processor,
        entry,
        original,
        setCurrent(value: typeof entry) {
            current = value;
        },
    };
}

describe("reflection service resolution", () => {
    it("uses the host processor when registering handlers", async () => {
        const { host } = setup({ deferComposition: true });
        const enqueue = vi.spyOn(host.serviceModules.replicateResultProcessor, "enqueueAll");
        useReplicationFeature(host as never);
        await host.services.replication.parseSynchroniseResult.addHandler.mock.calls[0][0]([]);
        expect(enqueue).toHaveBeenCalledExactlyOnceWith([]);
    });

    it("keeps the composed storage capability when inspecting retained work", async () => {
        const { context, processor } = deletionRecoveryHarness();
        const previous = context.host.serviceModules.storageAccess;
        const current = { isExists: vi.fn(async () => true) };
        context.host.serviceModules = { ...context.host.serviceModules, storageAccess: current };

        await processor.recovery.reconcile();

        expect(previous.isExists).toHaveBeenCalledExactlyOnceWith("deleted-target.md");
        expect(current.isExists).not.toHaveBeenCalled();
        expect(processor.recovery.list()).toEqual([]);
    });
});

describe("replication event handlers", () => {
    const change = { file: "note.md" as FilePathWithPrefix, automated: false };

    it("clears the previous key handlers at publication, not at registration", async () => {
        const clear = vi.spyOn(syncParams, "clearHandlers").mockImplementation(() => {});
        try {
            const { services } = setup();
            const [[publish]] = services.replicator.onBeforeReplicatorPublication.addHandler.mock.calls;
            expect(clear).not.toHaveBeenCalled();
            await expect(publish()).resolves.toBe(true);
            expect(clear).toHaveBeenCalledOnce();
        } finally {
            clear.mockRestore();
        }
    });

    it("starts restoration on initialisation and clears errors only after a successful preflight restore", async () => {
        const { host, services, beforeReplicateHandlers } = setup();
        const [[initialised]] = services.databaseEvents.onDatabaseInitialised.addHandler.mock.calls;
        const [[messages]] = services.appLifecycle.getUnresolvedMessages.addHandler.mock.calls;
        const restore = vi.spyOn(host.serviceModules.replicateResultProcessor, "restoreFromSnapshotOnce");
        const pending = promiseWithResolvers<void>();
        restore.mockReturnValueOnce(pending.promise);
        try {
            await expect(initialised()).resolves.toBe(true);
            expect(restore).toHaveBeenCalledOnce();
        } finally {
            pending.resolve();
        }

        services.API.isOnline = false;
        await beforeReplicateHandlers.get(10)!(false);
        const errors = await messages();
        expect(errors).not.toHaveLength(0);
        const prepare = beforeReplicateHandlers.get(100)!;
        const failure = new Error("snapshot unavailable");
        restore.mockRejectedValueOnce(failure);
        await expect(prepare(false)).rejects.toBe(failure);
        await expect(messages()).resolves.toEqual(errors);

        restore.mockResolvedValueOnce(undefined);
        await expect(prepare(false)).resolves.toBe(true);
        await expect(messages()).resolves.toEqual([]);
    });

    it("waits for the pause and resumes without retrying when reflection recovery is unavailable", async () => {
        const { host, services } = setup();
        const processor = host.serviceModules.replicateResultProcessor;
        const paused = promiseWithResolvers<void>();
        const pause = vi.spyOn(processor, "pauseForDatabaseRecovery").mockReturnValue(paused.promise);
        const resume = vi.spyOn(processor, "resumeAfterDatabaseRecovery").mockImplementation(() => {});
        const retry = vi.spyOn(processor, "retryWaitingReflections");
        const [[before]] = services.databaseEvents.onBeforeDatabaseRecovery.addHandler.mock.calls;
        const [[after]] = services.databaseEvents.onAfterDatabaseRecovery.addHandler.mock.calls;
        const acknowledged = vi.fn();

        const pending = before().then(acknowledged);
        await Promise.resolve();
        expect(pause).toHaveBeenCalledOnce();
        expect(acknowledged).not.toHaveBeenCalled();
        paused.resolve();
        await pending;
        expect(acknowledged).toHaveBeenCalledExactlyOnceWith(true);
        await expect(after()).resolves.toBe(true);
        expect(resume).toHaveBeenCalledOnce();
        expect(retry).not.toHaveBeenCalled();
        expect(services.database.onDatabaseReset.addHandler).not.toHaveBeenCalled();
        expect(services.appLifecycle.onBeforeUnload.addHandler).not.toHaveBeenCalled();
    });

    it("looks up only pending changes and unsubscribes before flushing the processor", async () => {
        const { host, services, context } = setup({ reflectionRecovery: true });
        const processor = host.serviceModules.replicateResultProcessor;
        const pending = vi.spyOn(processor, "hasPendingReflections", "get").mockReturnValue(false);
        const reconcile = vi.spyOn(processor, "reconcilePendingDocument").mockResolvedValue(undefined);
        const stop = vi.spyOn(processor, "stop").mockImplementation(async () => {
            context.events.emitEvent(EVENT_FILE_CHANGED, change);
        });

        context.events.emitEvent(EVENT_FILE_CHANGED, change);
        expect(services.path.path2id).not.toHaveBeenCalled();
        pending.mockReturnValue(true);
        context.events.emitEvent(EVENT_FILE_CHANGED, change);
        await vi.waitFor(() => expect(reconcile).toHaveBeenCalledExactlyOnceWith("id:note.md"));
        const [[unload]] = services.appLifecycle.onBeforeUnload.addHandler.mock.calls;
        await expect(unload()).resolves.toBe(true);
        expect(stop).toHaveBeenCalledOnce();
        expect(services.path.path2id).toHaveBeenCalledExactlyOnceWith(change.file);
        expect(pending).toHaveBeenCalledTimes(2);
    });

    it.each(["file change", "local recovery", "finite completion"])(
        "logs a detached %s failure without rejecting the producer",
        async (source) => {
            const { host, services, context, finiteSuccessHandlers } = setup({ reflectionRecovery: true });
            const processor = host.serviceModules.replicateResultProcessor;
            const failure = new Error("inspection unavailable");
            if (source === "file change") {
                vi.spyOn(processor, "hasPendingReflections", "get").mockReturnValue(true);
                services.path.path2id.mockRejectedValueOnce(failure);
                const reconcile = vi.spyOn(processor, "reconcilePendingDocument");
                context.events.emitEvent(EVENT_FILE_CHANGED, change);
                expect(reconcile).not.toHaveBeenCalled();
            } else {
                vi.spyOn(processor, "retryWaitingReflections").mockRejectedValueOnce(failure);
                const [[after]] = services.databaseEvents.onAfterDatabaseRecovery.addHandler.mock.calls;
                const handle = source === "local recovery" ? after : finiteSuccessHandlers[0];
                await expect(handle()).resolves.toBe(true);
            }
            await vi.waitFor(() =>
                expect(services.API.addLog).toHaveBeenCalledExactlyOnceWith(failure, LOG_LEVEL_VERBOSE, "")
            );
        }
    );

    it("routes saves and filter changes to the configured service and processor", async () => {
        const { services, host } = setup();
        const processor = host.serviceModules.replicateResultProcessor;
        const reprocess = vi.spyOn(processor, "reprocessStoredDocuments").mockResolvedValue(0);
        const settings = { ...DEFAULT_SETTINGS, syncOnSave: true };
        services.setting.currentSettings.mockReturnValue(settings);
        const [[loaded]] = services.appLifecycle.onSettingLoaded.addHandler.mock.calls;
        vi.useFakeTimers();
        try {
            await loaded();
            eventHub.emitEvent(EVENT_FILE_SAVED);
            await vi.runOnlyPendingTimersAsync();
            expect(services.replication.replicateUnattendedByEvent).toHaveBeenCalledExactlyOnceWith({
                trigger: "database-event",
                interaction: NO_INTERACTION,
            });

            eventHub.emitEvent(EVENT_SETTING_SAVED, { ...settings, useIgnoreFiles: !settings.useIgnoreFiles });
            expect(reprocess).toHaveBeenCalledOnce();
        } finally {
            eventHub.offAll();
            vi.useRealTimers();
        }
    });
});

describe("replication serviceFeature composition", () => {
    it("confirms a matching logical deletion only after observing storage absence", async () => {
        const { context, processor } = deletionRecoveryHarness();
        await processor.recovery.reconcile();
        expect(processor.recovery.list()).toEqual([]);
        expect(context.host.serviceModules.storageAccess.isExists).toHaveBeenCalledExactlyOnceWith("deleted-target.md");
        expect(context.host.serviceModules.fileHandler.inspectCurrentFileProvenance).not.toHaveBeenCalled();
    });

    it.each(["file", "folder"])("keeps a deletion pending while its path contains a %s", async () => {
        const { context, processor } = deletionRecoveryHarness();
        context.host.serviceModules.storageAccess.isExists.mockResolvedValue(true);
        await processor.recovery.reconcile();
        expect(processor.recovery.list()).toHaveLength(1);
    });

    it("does not confirm deletion if the current Metadata changes during the absence check", async () => {
        const { context, processor, entry, setCurrent } = deletionRecoveryHarness();
        context.host.serviceModules.storageAccess.isExists.mockImplementation(async () => {
            setCurrent({ ...entry, _rev: "2-restored", deleted: false });
            return false;
        });
        await processor.recovery.reconcile();
        expect(processor.recovery.list()).toHaveLength(1);
    });

    it("keeps an inconclusive deletion absence check pending", async () => {
        const { context, processor } = deletionRecoveryHarness();
        context.host.serviceModules.storageAccess.isExists.mockRejectedValue(new Error("Storage is unavailable"));
        await processor.recovery.reconcile();
        expect(processor.recovery.list()).toHaveLength(1);
    });

    it("retains the scanner's existing deletion-completion policy", async () => {
        const { context, processor } = deletionRecoveryHarness("scan");
        await processor.recovery.reconcile();
        expect(processor.recovery.list()).toHaveLength(1);
        expect(context.host.serviceModules.storageAccess.isExists).not.toHaveBeenCalled();
        expect(context.host.serviceModules.fileHandler.inspectCurrentFileProvenance).toHaveBeenCalledOnce();
    });

    it("resumes held application before detached local recovery admission and acknowledges without waiting", async () => {
        const released = promiseWithResolvers<void>();
        const order: string[] = [];
        const resume = vi
            .spyOn(ReplicateResultProcessor.prototype, "resumeAfterDatabaseRecovery")
            .mockImplementation(() => {
                order.push("resume");
            });
        const retry = vi
            .spyOn(ReplicateResultProcessor.prototype, "retryWaitingReflections")
            .mockImplementation(async () => {
                order.push("retry");
                await released.promise;
            });
        try {
            const context = setup({ reflectionRecovery: true });
            const handler = context.services.databaseEvents.onAfterDatabaseRecovery.addHandler.mock.calls[0][0];
            await expect(handler()).resolves.toBe(true);
            await vi.waitFor(() => expect(retry).toHaveBeenCalledExactlyOnceWith("local-database"));
            expect(order).toEqual(["resume", "retry"]);
        } finally {
            released.resolve();
            resume.mockRestore();
            retry.mockRestore();
        }
    });

    it("keeps local database failure retention independent of remote Chunk settings", async () => {
        const entry = { _id: "local-only", _rev: "1-test", path: "local-only.md", type: "plain" };
        const context = setup({ reflectionRecovery: true, deferComposition: true });
        context.services.setting.currentSettings.mockReturnValue({
            remoteType: "other",
            readChunksOnline: false,
            maxMTimeForReflectEvents: 0,
        });
        context.services.database.isDatabaseReady.mockReturnValue(false);
        const processor = context.host.serviceModules.replicateResultProcessor;
        useReplicationFeature(context.host as never);
        await context.failureHandlers[0](
            { documentId: entry._id as DocumentID, revision: entry._rev },
            new ContentReadError({
                documentId: entry._id as DocumentID,
                revision: entry._rev,
                resources: ["local-database"],
                cause: undefined,
            })
        );
        expect(processor.recovery.list()).toEqual([
            expect.objectContaining({
                documentId: entry._id as DocumentID,
                reason: "local-database",
                automaticAttempted: false,
            }),
        ]);
    });

    it("exposes an inert recovery view while retaining late handler registration", () => {
        const context = setup({ reflectionRecovery: true, deferComposition: true });
        const processor = context.host.serviceModules.replicateResultProcessor;
        expect(processor.recovery.list()).toEqual([]);
        expect(context.beforeReplicateHandlers.size).toBe(0);
        expect(context.failureHandlers).toEqual([]);
        expect(context.services.databaseEvents.onBeforeDatabaseRecovery.addHandler).not.toHaveBeenCalled();
        expect(context.services.databaseEvents.onAfterDatabaseRecovery.addHandler).not.toHaveBeenCalled();
        useReplicationFeature(context.host as never);
        expect(context.beforeReplicateHandlers.size).toBe(2);
        expect(context.failureHandlers).toHaveLength(1);
        expect(context.finiteSuccessHandlers).toHaveLength(1);
    });

    it("awaits startup failure retention and schedules recovery only through the finite success port", async () => {
        const register = vi
            .spyOn(ReplicateResultProcessor.prototype, "registerReflectionFailure")
            .mockResolvedValue(undefined);
        const retry = vi
            .spyOn(ReplicateResultProcessor.prototype, "retryWaitingReflections")
            .mockResolvedValue(undefined);
        try {
            const context = setup({ reflectionRecovery: true });
            const target = { documentId: "pending", revision: "1-test" };
            const failure = new Error("Content unavailable");
            await expect(context.failureHandlers[0](target, failure)).resolves.toBe(true);
            expect(register).toHaveBeenCalledExactlyOnceWith(target, failure, "scan");
            expect(retry).not.toHaveBeenCalled();
            await expect(context.finiteSuccessHandlers[0]()).resolves.toBe(true);
            expect(retry).toHaveBeenCalledOnce();
        } finally {
            register.mockRestore();
            retry.mockRestore();
        }
    });

    it("acknowledges finite success while a recovery inspection still awaits the producer's release", async () => {
        const producerReleased = promiseWithResolvers<void>();
        const inspectionStarted = promiseWithResolvers<void>();
        const retry = vi
            .spyOn(ReplicateResultProcessor.prototype, "retryWaitingReflections")
            .mockImplementation(async () => {
                inspectionStarted.resolve();
                await producerReleased.promise;
            });
        let acknowledged = false;
        let completion: Promise<void> | undefined;
        try {
            const context = setup({ reflectionRecovery: true });
            completion = context.finiteSuccessHandlers[0]().then(() => {
                acknowledged = true;
                producerReleased.resolve();
            });
            await inspectionStarted.promise;
            await vi.waitFor(() => expect(acknowledged).toBe(true));
        } finally {
            producerReleased.resolve();
            await completion;
            retry.mockRestore();
        }
    });

    it("retires a conflicted target only after the existing conflict owner accepts it", async () => {
        const entry = {
            _id: "conflicted",
            _rev: "2-current",
            path: "conflicted.md",
            type: "plain",
            _conflicts: ["1-other"],
        };
        const context = setup({
            reflectionRecovery: true,
            deferComposition: true,
            getLocalDatabase: () => ({ getRaw: async () => entry }),
        });
        context.services.setting.currentSettings.mockReturnValue({
            remoteType: REMOTE_COUCHDB,
            readChunksOnline: true,
            maxMTimeForReflectEvents: 0,
        });
        const processor = context.host.serviceModules.replicateResultProcessor;
        useReplicationFeature(context.host as never);
        await context.failureHandlers[0](
            { documentId: entry._id as DocumentID, revision: entry._rev },
            new ContentReadError({
                documentId: entry._id as DocumentID,
                revision: entry._rev,
                resources: ["remote"],
                cause: undefined,
            })
        );
        expect(processor.recovery.list()).toHaveLength(1);
        const accepted = promiseWithResolvers<undefined>();
        context.services.conflict.queueCheckForIfOpen.mockImplementation(() => accepted.promise);
        const reconciliation = processor.recovery.reconcile();
        try {
            await vi.waitFor(() =>
                expect(context.services.conflict.queueCheckForIfOpen).toHaveBeenCalledExactlyOnceWith(entry.path)
            );
            expect(processor.recovery.list()).toHaveLength(1);
            accepted.resolve(undefined);
            await reconciliation;
            expect(processor.recovery.list()).toEqual([]);
        } finally {
            accepted.resolve(undefined);
            await reconciliation;
        }
    });

    it("does not acquire the local database while composing result handlers", () => {
        const acquireLocalDatabase = vi.fn(() => {
            throw new Error("Local database is not ready yet");
        });

        expect(() => setup({ getLocalDatabase: acquireLocalDatabase })).not.toThrow();
        expect(acquireLocalDatabase).not.toHaveBeenCalled();
    });

    it("uses the current local database when retained work is inspected after composition", async () => {
        const { context, processor, entry, original } = deletionRecoveryHarness();
        const replacement = { getRaw: vi.fn(async () => entry) };
        vi.spyOn(context.host.services.database, "localDatabase", "get").mockReturnValue(replacement);

        await processor.recovery.reconcile();

        expect(original.getRaw).not.toHaveBeenCalled();
        // Read the retained revision, then verify the deletion again after checking the Vault.
        expect(replacement.getRaw).toHaveBeenCalledTimes(2);
        expect(replacement.getRaw).toHaveBeenCalledWith(entry._id, { conflicts: true });
        expect(processor.recovery.list()).toEqual([]);
    });

    it("discards the old snapshot on startup reset without installing reflection recovery", async () => {
        const get = vi.fn(async () => ({ queued: [], processing: [] }));
        const set = vi.fn(async () => undefined);
        const context = setup({ defersSnapshotRestoration: true, keyValueDB: { kvDB: { get, set } } });
        const restoreSnapshot = context.beforeReplicateHandlers.get(100)!;

        await expect(restoreSnapshot(false)).resolves.toBe(true);
        expect(get).not.toHaveBeenCalled();
        expect(context.failureHandlers).toEqual([]);
        expect(context.finiteSuccessHandlers).toEqual([]);

        const [[reset]] = context.services.database.onDatabaseReset.addHandler.mock.calls;
        await expect(reset()).resolves.toBe(true);
        expect(set).toHaveBeenCalledExactlyOnceWith("replicationResultProcessorSnapshot", {
            queued: [],
            processing: [],
        });
        await expect(restoreSnapshot(false)).resolves.toBe(true);
        expect(get).not.toHaveBeenCalled();
    });

    it("acquires the current key-value database only when snapshot recovery starts", async () => {
        const backingDatabase = {
            get: vi.fn(async () => undefined),
            set: vi.fn(async () => undefined),
        };
        let isReady = false;
        const acquireKeyValueDB = vi.fn(() => {
            if (!isReady) throw new Error("KeyValueDB is not initialized yet");
            return backingDatabase;
        });
        const keyValueDB = {
            get kvDB() {
                return acquireKeyValueDB();
            },
        };

        const { beforeReplicateHandlers } = setup({ keyValueDB });

        expect(acquireKeyValueDB).not.toHaveBeenCalled();
        isReady = true;
        const restoreSnapshot = beforeReplicateHandlers.get(100);
        expect(restoreSnapshot).toBeDefined();
        await expect(restoreSnapshot!(false)).resolves.toBe(true);
        expect(acquireKeyValueDB).toHaveBeenCalledOnce();
        expect(backingDatabase.get).toHaveBeenCalledOnce();
    });

    it("refreshes and disposes the remote Security Seed before central replication", async () => {
        const { centralRemoteHandlers, createRemoteResource, dispose, read } = setup();

        await expect(centralRemoteHandlers[0](false)).resolves.toBe(true);

        expect(createRemoteResource).toHaveBeenCalledWith("security-seed", {});
        expect(read).toHaveBeenCalledOnce();
        expect(dispose).toHaveBeenCalledOnce();
    });

    it("refuses an unclassified seed read failure and still disposes the resource", async () => {
        const { centralRemoteHandlers, dispose, read } = setup();
        const error = new Error("remote read failed");
        read.mockRejectedValueOnce(error);
        await expect(centralRemoteHandlers[0](false)).resolves.toBe(false);
        expect(dispose).toHaveBeenCalledOnce();
    });

    it("keeps generic preflight separate from central-remote preparation", async () => {
        const { beforeReplicateHandlers, centralRemoteHandlers, createRemoteResource } = setup();
        const online = beforeReplicateHandlers.get(10);
        const general = beforeReplicateHandlers.get(100);

        expect(online).toBeDefined();
        expect(general).toBeDefined();
        expect(centralRemoteHandlers).toHaveLength(1);
        await expect(online!(false)).resolves.toBe(true);
        await expect(general!(false)).resolves.toBe(true);
        expect(createRemoteResource).not.toHaveBeenCalled();

        await expect(centralRemoteHandlers[0](false)).resolves.toBe(true);
        expect(createRemoteResource).toHaveBeenCalledOnce();
    });

    it("reports a disconnection observed by the host after the Security Seed was read", async () => {
        const { services, centralRemoteHandlers, beforeReplicateHandlers } = setup();
        const checkOnline = beforeReplicateHandlers.get(10)!;
        await expect(centralRemoteHandlers[0](false)).resolves.toBe(true);
        await expect(checkOnline(false)).resolves.toBe(true);

        services.API.isOnline = false;
        await expect(checkOnline(false)).resolves.toEqual({
            reason: "offline",
            hostOnlineAtFailure: false,
            failedAt: expect.any(Number),
        });
    });

    it("continues held results when Commonlib establishes application readiness", () => {
        const continueHeldDocuments = vi
            .spyOn(ReplicateResultProcessor.prototype, "continueHeldDocuments")
            .mockImplementation(() => undefined);
        try {
            const { context } = setup();
            expect(continueHeldDocuments).not.toHaveBeenCalled();

            context.events.emitEvent(EVENT_APPLICATION_READY);

            expect(continueHeldDocuments).toHaveBeenCalledOnce();
        } finally {
            continueHeldDocuments.mockRestore();
        }
    });

    it("requests owner retirement without awaiting the transition from result application", async () => {
        const retirement = promiseWithResolvers<boolean>();
        const onCloseActiveReplication = vi.fn(() => retirement.promise);
        const harness = setup({ onCloseActiveReplication });
        const versionInfo = {
            _id: VERSIONING_DOCID,
            _rev: "1-test",
            type: "versioninfo",
            version: REMOTE_FEATURE_GENERATION + 1,
        } as unknown as PouchDB.Core.ExistingDocument<EntryDoc>;

        expect(harness.parseHandler).toBeDefined();
        await expect(harness.parseHandler!([versionInfo])).resolves.toBe(true);
        expect(onCloseActiveReplication).toHaveBeenCalledOnce();

        retirement.resolve(true);
    });
});
