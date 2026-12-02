import "fake-indexeddb/auto";
import { PouchDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/pouchdb-browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import { reactiveSource } from "octagonal-wheels/dataobject/reactive";
import type {
    DeviceSyncSummaryResource,
    DeviceSyncSummarySession,
    ReplicationStatics,
} from "@vrtmrz/livesync-commonlib/replication";
import { ServiceContext } from "@vrtmrz/livesync-commonlib/context";
import { createNewVaultSettings } from "@vrtmrz/livesync-commonlib/settings";
import {
    REMOTE_COUCHDB,
    REMOTE_P2P,
    type FilePathWithPrefix,
    type ObsidianLiveSyncSettings,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { LiveSyncLocalDB, type LiveSyncLocalDBEnv } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import type { KeyValueDatabase } from "@vrtmrz/livesync-commonlib/compat/interfaces/KeyValueDatabase";
import type {
    IReplicationService,
    ISettingService,
    IVaultService,
} from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { InjectableDatabaseEventService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableDatabaseEventService";
import { InjectableAppLifecycleService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableAppLifecycleService";
import { KeyValueDBService } from "@vrtmrz/livesync-commonlib/compat/services/base/KeyValueDBService";
import { handlers } from "@vrtmrz/livesync-commonlib/compat/services/lib/HandlerUtils";
import { createBrowserKeyValueDatabaseFactory } from "@/apps/browser/BrowserKeyValueDatabase";
import { createFileReflectionProvenance } from "@/serviceModules/FileReflectionProvenance";
import { useCoordinatedGC, type DeviceSyncPreparationView } from ".";

class AppLifecycle extends InjectableAppLifecycleService {}
class TestKeyValueDBService extends KeyValueDBService {}
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const close of cleanups.splice(0).reverse()) {
        await close();
    }
});

async function setup(adapter = "idb") {
    const name = crypto.randomUUID();
    const settings: ObsidianLiveSyncSettings = {
        ...createNewVaultSettings(),
        remoteType: REMOTE_COUCHDB,
        isConfigured: true,
        syncOnSave: false,
    };
    const context = new ServiceContext();
    const databaseEvents = new InjectableDatabaseEventService(context);
    const setting = {
        currentSettings: () => settings,
        onSettingChanged: handlers<ISettingService>().bailFirstFailure("onSettingChanged"),
    };
    const replication = {
        onCheckReplicationReady: handlers<IReplicationService>().bailFirstFailure("onCheckReplicationReady"),
        onFiniteReplicationCompleted: handlers<IReplicationService>().bailFirstFailure("onFiniteReplicationCompleted"),
    };
    const appLifecycle = new AppLifecycle(context, { settingService: setting as unknown as ISettingService });
    const keyValueDB = new TestKeyValueDBService(context, {
        openKeyValueDatabase: createBrowserKeyValueDatabaseFactory(),
        databaseEvents,
        vault: { getVaultName: () => name } as IVaultService,
        appLifecycle,
    });
    await appLifecycle.onSettingLoaded();
    const database = {
        get localDatabaseDirect(): LiveSyncLocalDB {
            return owner;
        },
        isDatabaseReady: () => owner.isReady,
        createPouchDBInstance: <T extends object>(
            dbName: string,
            options: PouchDB.Configuration.DatabaseConfiguration
        ) => new PouchDB<T>(dbName, { ...options, adapter }),
    };
    const services = {
        API: { addLog: vi.fn() },
        context,
        database,
        databaseEvents,
        replication,
        setting,
        appLifecycle,
        keyValueDB,
        path: { path2id: async (path: string) => "f:" + path },
        replicator: {
            onCloseActiveReplication: async () => true,
            replicationStatics: reactiveSource<Pick<ReplicationStatics, "syncStatus" | "couchDB">>({
                syncStatus: "NOT_CONNECTED",
            }),
            createRemoteResource: vi.fn(async (): Promise<DeviceSyncSummaryResource | undefined> => undefined),
        },
    };
    const owner = new LiveSyncLocalDB(name, { services } as unknown as LiveSyncLocalDBEnv);
    await owner.initializeDatabase();
    const feature = useCoordinatedGC({ services, serviceModules: {} } as unknown as Parameters<
        typeof useCoordinatedGC
    >[0]);
    cleanups.push(async () => {
        await appLifecycle.onBeforeUnload();
        const kv = keyValueDB.kvDB;
        await appLifecycle.onUnload();
        await kv.destroy();
        await owner.managers.teardownManagers();
        await owner.localDatabase.destroy();
    });
    return {
        feature,
        settings,
        services,
        get db() {
            return owner.localDatabase as PouchDB.Database;
        },
        replace: () => owner.resetDatabase(),
    };
}

async function atPosition(feature: DeviceSyncPreparationView, through: number) {
    return await vi.waitFor(
        () => {
            const prepared = feature.getPrepared();
            expect(prepared?.through).toBe(through);
            return prepared!;
        },
        { timeout: 4000 }
    );
}

function blockNextWrite(kv: KeyValueDatabase) {
    const started = promiseWithResolvers<void>();
    const release = promiseWithResolvers<void>();
    const set = kv.set.bind(kv);
    vi.spyOn(kv, "set").mockImplementationOnce(async (key, value) => {
        started.resolve();
        await release.promise;
        return await set(key, value);
    });
    return { started: started.promise, release: release.resolve };
}

async function collect<T>(values: AsyncIterable<T>) {
    const result: T[] = [];
    for await (const value of values) {
        result.push(value);
    }
    return result;
}

describe("Coordinated GC observation preparation", () => {
    it.each(["idb", "indexeddb"])(
        "coalesces changes and exposes references and branch anchors on %s",
        async (adapter) => {
            const { db, feature, services } = await setup(adapter);
            await services.databaseEvents.onDatabaseHasReady();
            await atPosition(feature, 0);
            const feed = vi.spyOn(db, "changes");
            const first = await db.put({ _id: "f:note.md", type: "plain", children: ["h:available"] });
            const second = await db.put({ _id: first.id, _rev: first.rev, type: "plain", children: ["h:needed"] });
            const localChunk = await db.put({ _id: "h:available", type: "leaf", data: "private" });
            const provenance = createFileReflectionProvenance(services.keyValueDB);
            const path = "note.md" as FilePathWithPrefix;
            await provenance.set(path, { revision: first.rev });

            const prepared = await atPosition(feature, 3);
            const preparationReads = feed.mock.calls
                .map(([options]) => options)
                .filter((options) => options?.style === "all_docs");
            expect(preparationReads).toEqual([expect.objectContaining({ since: 0, include_docs: false })]);
            expect(await prepared.listDocumentIds()).toEqual([first.id, localChunk.id]);
            expect(await prepared.readDocument(localChunk.id)).toEqual({ kind: "chunk", revisions: [localChunk.rev] });
            expect(await prepared.readDocument("h:needed")).toBeUndefined();
            expect(await prepared.readDocument(first.id)).toMatchObject({
                revisions: [
                    { rev: second.rev, chunkIds: ["h:needed"] },
                    { rev: first.rev, chunkIds: ["h:available"] },
                ],
            });
            expect(await collect(prepared.branchAnchors())).toEqual([{ id: first.id, rev: first.rev }]);
            await provenance.set(path, { revision: second.rev });
            expect(await collect(prepared.branchAnchors())).toEqual([{ id: first.id, rev: second.rev }]);
        }
    );

    it("admits Periodic synchronisation at the previous verified position while the next page waits for storage", async () => {
        const { db, feature, services } = await setup();
        await db.put({ _id: "h:first", type: "leaf", data: "first" });
        await services.databaseEvents.onDatabaseHasReady();
        const initial = await atPosition(feature, 1);
        const blocked = blockNextWrite(services.keyValueDB.kvDB);
        try {
            await db.put({ _id: "h:second", type: "leaf", data: "second" });
            await blocked.started;
            expect(await services.replication.onFiniteReplicationCompleted()).toBe(true);
            expect(await services.replication.onCheckReplicationReady(false)).toBe(true);
            expect(feature.getPrepared()?.through).toBe(initial.through);
        } finally {
            blocked.release();
        }
        await atPosition(feature, 2);
    });

    it("admits Periodic sync while exchanging only confirmed anchors with the joined devices", async () => {
        const { db, services, feature } = await setup();
        const file = await db.put({ _id: "f:known.md", type: "plain", children: ["h:on-demand"] });
        const provenance = createFileReflectionProvenance(services.keyValueDB);
        await provenance.set("known.md" as FilePathWithPrefix, { revision: file.rev });
        await provenance.set("unread.md" as FilePathWithPrefix, { revision: "2-0123456789abcdef0123456789abcdef" });
        await services.databaseEvents.onDatabaseHasReady();
        const prepared = await atPosition(feature, 1);
        const enter = promiseWithResolvers<void>();
        const release = promiseWithResolvers<void>();
        const documents = new Map<string, { payload: unknown; rev: string }>();
        let rejectWrites = false;
        const remote: DeviceSyncSummarySession = {
            remoteId: "remote",
            deviceId: "laptop",
            deviceIds: ["laptop", "phone", "tablet", "desktop"],
            store: {
                read: async (id) => documents.get(id),
                prepare: async (id, payload) => ({
                    bytes: new TextEncoder().encode(JSON.stringify(payload)).length,
                    write: async () => {
                        enter.resolve();
                        await release.promise;
                        if (rejectWrites) throw new Error("Offline during the next PUT");
                        documents.set(id, { rev: "0-1", payload });
                    },
                }),
                remove: async () => {
                    throw new Error("Small publication has no pages");
                },
            },
        };
        const dispose = vi.fn(async () => {});
        services.replicator.createRemoteResource.mockResolvedValue({ withSession: (use) => use(remote), dispose });
        try {
            await expect(services.replication.onCheckReplicationReady(false)).resolves.toBe(true);
            await enter.promise;
            expect(feature.getObservedSummaries()).toBeUndefined();
            await expect(services.replication.onFiniteReplicationCompleted()).resolves.toBe(true);
        } finally {
            release.resolve();
        }
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
        const reports = feature.getObservedSummaries()?.participants;
        expect(
            reports
                ?.filter((report) => report.status === "unknown")
                .map((report) => report.deviceId)
                .sort()
        ).toEqual(["desktop", "phone", "tablet"]);
        expect(reports?.find((report) => report.deviceId === "laptop")).toMatchObject({
            status: "verified",
            evidence: {
                databaseId: prepared.databaseId,
                through: 1,
                lastAppliedGC: null,
                anchors: [
                    { id: file.id, rev: file.rev, chunkIds: ["h:on-demand"] },
                    { id: "f:unread.md", rev: "2-0123456789abcdef0123456789abcdef" },
                ],
            },
        });
        expect(documents.size).toBe(1);
        rejectWrites = true;
        const edit = await db.put({ _id: file.id, _rev: file.rev, type: "plain", children: ["h:new"] });
        await provenance.set("known.md" as FilePathWithPrefix, { revision: edit.rev });
        await atPosition(feature, 2);
        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2));
        expect(feature.getObservedSummaries()?.participants.find((report) => report.deviceId === "laptop")).toEqual({
            deviceId: "laptop",
            status: "unknown",
        });
        expect(documents.size).toBe(1);
        await services.appLifecycle.onSuspending();
        expect(feature.getObservedSummaries()).toBeUndefined();
    });

    it("resumes from the stored cursor, rejects retired views, and starts from zero after same-name replacement", async () => {
        const host = await setup();
        const { services, settings, feature } = host;
        await host.db.put({ _id: "h:old", type: "leaf", data: "old" });
        await services.databaseEvents.onDatabaseHasReady();
        const first = await atPosition(feature, 1);
        await services.appLifecycle.onSuspending();
        await expect(first.readDocument("h:old")).rejects.toThrow();
        const feed = vi.spyOn(host.db, "changes");
        await services.appLifecycle.onResumed();
        await atPosition(feature, 1);
        expect(feed.mock.calls[0][0]).toMatchObject({ since: 1 });
        settings.remoteType = REMOTE_P2P;
        await services.setting.onSettingChanged(settings);
        await services.replication.onCheckReplicationReady(true);
        expect(feature.getPrepared()).toBeUndefined();
        settings.remoteType = REMOTE_COUCHDB;
        await services.setting.onSettingChanged(settings);
        const beforeReset = await atPosition(feature, 1);
        const blocked = blockNextWrite(services.keyValueDB.kvDB);
        try {
            await host.db.put({ _id: "h:pending", type: "leaf", data: "pending" });
            await blocked.started;
            await host.replace();
            expect(feature.getPrepared()).toBeUndefined();
            await expect(beforeReset.listDocumentIds()).rejects.toThrow();
            expect(await services.replication.onCheckReplicationReady(false)).toBe(true);
        } finally {
            blocked.release();
        }
        const replacement = await atPosition(feature, 0);
        expect(replacement.databaseId).not.toBe(first.databaseId);
        expect(await replacement.listDocumentIds()).toEqual([]);
    });

    it("discards a prepared remote write when the Vault settings change before PUT", async () => {
        const { settings, feature, services } = await setup();
        await services.databaseEvents.onDatabaseHasReady();
        await atPosition(feature, 0);
        const entered = promiseWithResolvers<void>();
        const release = promiseWithResolvers<void>();
        const write = vi.fn(async () => {});
        const dispose = vi.fn(async () => {});
        const remote: DeviceSyncSummarySession = {
            deviceId: "laptop",
            deviceIds: ["laptop"],
            remoteId: "old-remote",
            store: {
                read: async () => undefined,
                prepare: async () => {
                    entered.resolve();
                    await release.promise;
                    return { bytes: 250, write };
                },
                remove: async () => {},
            },
        };
        services.replicator.createRemoteResource.mockResolvedValue({ withSession: (use) => use(remote), dispose });
        try {
            await services.replication.onCheckReplicationReady(false);
            await entered.promise;
            settings.couchDB_DBNAME = "another-database";
            await services.setting.onSettingChanged(settings);
        } finally {
            release.resolve();
        }
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
        expect(write).not.toHaveBeenCalled();
        expect(feature.getObservedSummaries()).toBeUndefined();
    });

    it("refreshes on entering continuous replication and coalesces saves until the next exchange", async () => {
        const { services, db, feature } = await setup();
        await services.databaseEvents.onDatabaseHasReady();
        await atPosition(feature, 0);
        const { replicationStatics, createRemoteResource } = services.replicator;
        replicationStatics.value = { syncStatus: "CONNECTED", couchDB: { phase: "continuous" } };
        await vi.waitFor(() => expect(createRemoteResource).toHaveBeenCalledOnce());
        await db.put({ _id: "h:one", type: "leaf", data: "1" });
        await db.put({ _id: "h:two", type: "leaf", data: "2" });
        await atPosition(feature, 2);
        expect(createRemoteResource).toHaveBeenCalledOnce();
        replicationStatics.value = { syncStatus: "CLOSED", couchDB: { phase: "idle" } };
        replicationStatics.value = { syncStatus: "PAUSED", couchDB: { phase: "continuous" } };
        await vi.waitFor(() => expect(createRemoteResource).toHaveBeenCalledTimes(2));
    });
});
