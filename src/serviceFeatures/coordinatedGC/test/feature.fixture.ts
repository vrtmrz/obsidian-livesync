import "fake-indexeddb/auto";
import { PouchDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/pouchdb-browser";
import { afterEach, expect, vi } from "vitest";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import { reactiveSource } from "octagonal-wheels/dataobject/reactive";
import { MemoryValueStore } from "@vrtmrz/value-store";
import { type ChunkCandidateParticipant } from "@vrtmrz/livesync-commonlib/diagnostics";
import type {
    DeviceAgreementAuthority,
    DeviceSyncSummaryResource,
    DeviceSyncSummarySession,
    ReplicationStatics,
} from "@vrtmrz/livesync-commonlib/replication";
import { publishDeviceSyncSummary } from "@vrtmrz/livesync-commonlib/replication";
import { ServiceContext } from "@vrtmrz/livesync-commonlib/context";
import { createNewVaultSettings } from "@vrtmrz/livesync-commonlib/settings";
import {
    REMOTE_COUCHDB,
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
import { useCoordinatedGC, type DeviceSyncPreparationView } from "..";

class AppLifecycle extends InjectableAppLifecycleService {}
class TestKeyValueDBService extends KeyValueDBService {}
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const close of cleanups.splice(0).reverse()) {
        await close();
    }
});

export async function setup(adapter = "idb", config = new MemoryValueStore()) {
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
        onSettingSaved: handlers<ISettingService>().bailFirstFailure("onSettingSaved"),
    };
    const replication = {
        onCheckReplicationReady: handlers<IReplicationService>().bailFirstFailure("onCheckReplicationReady"),
        onFiniteReplicationCompleted: handlers<IReplicationService>().bailFirstFailure("onFiniteReplicationCompleted"),
        onCouchDBGcApplied:
            handlers<Required<Pick<IReplicationService, "onCouchDBGcApplied">>>().allSettled("onCouchDBGcApplied"),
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
        config,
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
    const provenance = createFileReflectionProvenance(keyValueDB, true);
    const feature = useCoordinatedGC({ services, serviceModules: { fileReflectionProvenance: provenance } } as unknown as Parameters<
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
        provenance,
        get db() {
            return owner.localDatabase as PouchDB.Database;
        },
        replace: () => owner.resetDatabase(),
    };
}

export async function atPosition(feature: DeviceSyncPreparationView, through: number) {
    return await vi.waitFor(
        () => {
            const prepared = feature.getPrepared();
            expect(prepared?.through).toBe(through);
            return prepared!;
        },
        { timeout: 4000 }
    );
}

export function blockNextWrite(kv: KeyValueDatabase) {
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

export function setupSummaryRemote(deviceId = "laptop", deviceIds = [deviceId]) {
    const documents = new Map<string, { payload: unknown; rev: string }>();
    const read = vi.fn(async (id: string) => documents.get(id));
    const write = vi.fn(async (id: string, payload: unknown) => {
        documents.set(id, { payload, rev: "0-1" });
    });
    const remote: DeviceSyncSummarySession = {
        deviceId,
        deviceIds,
        remoteId: "remote",
        store: {
            read,
            prepare: async (id, payload) => ({ bytes: 250, write: () => write(id, payload) }),
            remove: async () => {},
        },
    };
    const dispose = vi.fn(async () => {});
    const resource: DeviceSyncSummaryResource = { withSession: (use) => use(remote), dispose };
    return { remote, resource, read, write, dispose };
}

type TestHost = Awaited<ReturnType<typeof setup>>;
export type SummaryObservation = NonNullable<ReturnType<TestHost["feature"]["getObservedSummaries"]>>;
type GCObserver = {
    deviceId: string;
    host: TestHost;
    provenance: ReturnType<typeof createFileReflectionProvenance>;
    prepared: Awaited<ReturnType<typeof atPosition>>;
    dispose: ReturnType<typeof vi.fn>;
};

export async function setupFourObserverFixture(readAppliedGC?: (deviceId: string) => Promise<number | null>) {
    const roster = ["A", "B", "C", "D"];
    const file = { _id: "f:asymmetric.md", path: "asymmetric.md", type: "plain" };
    const path = file.path as FilePathWithPrefix;
    const chunkIds = ["h:x", "h:y", "h:discarded", "h:orphan"];
    const states: [string, string[]][] = [
        ["root", []],
        ["RA", ["h:x"]],
        ["discarded", ["h:discarded"]],
        ["RB", ["h:y"]],
        ["RC", []],
        ["latest", []],
    ];
    const hosts = await Promise.all(roster.map(() => setup()));
    const [hostA, ...peers] = hosts;
    await hostA.db.bulkDocs(chunkIds.map((_id) => ({ _id, type: "leaf", data: _id })));
    const revisions: Record<string, string> = {};
    let parentRevision: string | undefined;
    for (const [name, children] of states) {
        const written = await hostA.db.put({
            ...file,
            ...(parentRevision === undefined ? {} : { _rev: parentRevision }),
            children,
        });
        revisions[name] = written.rev;
        parentRevision = written.rev;
        // Each peer receives this revision while it is a leaf and can later prove its observed ancestry.
        for (const peer of peers) {
            await hostA.db.replicate.to(peer.db);
        }
    }

    const { remote, read, write } = setupSummaryRemote("A", roster);
    const readAgreementAuthority = vi.fn(
        async (): Promise<DeviceAgreementAuthority> => ({
            revision: null,
            deviceIds: roster,
        })
    );
    remote.readAgreementAuthority = readAgreementAuthority;
    const observers: GCObserver[] = [];
    async function addObserver(deviceId: string, host: TestHost) {
        const { provenance } = host;
        await provenance.set(path, { revision: revisions.latest });
        await host.services.databaseEvents.onDatabaseHasReady();
        const prepared = await atPosition(host.feature, Number((await host.db.info()).update_seq));
        const dispose = vi.fn(async () => {});
        const resource: DeviceSyncSummaryResource = {
            withSession: (use) =>
                use({ ...remote, deviceId, readAppliedGC: readAppliedGC && (() => readAppliedGC(deviceId)) }),
            dispose,
        };
        host.services.replicator.createRemoteResource.mockResolvedValue(resource);
        observers.push({ deviceId, host, provenance, prepared, dispose });
    }

    for (const [index, deviceId] of roster.entries()) {
        await addObserver(deviceId, hosts[index]);
    }

    const byId = new Map(observers.map((observer) => [observer.deviceId, observer]));
    const publications = new Map<string, Awaited<ReturnType<typeof publishDeviceSyncSummary>>>();
    const snapshots = new Map<string, SummaryObservation>();
    async function publishHead(deviceId: string, revision: string) {
        const observer = byId.get(deviceId)!;
        await observer.provenance.set(path, { revision });
        const receipt = await publishDeviceSyncSummary(
            { ...remote, deviceId },
            {
                databaseId: observer.prepared.databaseId,
                through: observer.prepared.through,
                lastAppliedGC: null,
                anchors: [{ id: file._id, rev: revision }],
            },
            publications.get(deviceId)
        );
        expect(receipt).toBeDefined();
        publications.set(deviceId, receipt!);
        return receipt!;
    }
    async function publishAll(revision: string) {
        for (const deviceId of roster) {
            await publishHead(deviceId, revision);
        }
    }
    async function observe(deviceId: string) {
        const observer = byId.get(deviceId)!;
        const expectedCount = observer.dispose.mock.calls.length + 1;
        await observer.host.services.replication.onCheckReplicationReady(false);
        const current = await vi.waitFor(() => {
            expect(observer.dispose).toHaveBeenCalledTimes(expectedCount);
            const completed = observer.host.feature.getObservedSummaries();
            expect(completed).toBeDefined();
            return completed!;
        });
        snapshots.set(deviceId, current);
        return current;
    }
    return {
        roster,
        file,
        chunkIds,
        revisions,
        remote,
        read,
        write,
        readAgreementAuthority,
        hostA,
        byId,
        snapshots,
        publishHead,
        publishAll,
        observe,
    };
}

export function verifiedSummary(view: SummaryObservation, deviceId: string) {
    const report = view.participants.find((item) => item.deviceId === deviceId);
    if (report?.status !== "verified") throw new Error(`No verified summary for ${deviceId}`);
    return report;
}

export function inspectorParticipant(
    fileId: string,
    deviceId: string,
    report: ReturnType<typeof verifiedSummary>,
    agreements: { latest: string; previous?: string } | undefined,
    coverage: "complete" | "partial"
): ChunkCandidateParticipant {
    const anchor = report.evidence.anchors.find(({ id }) => id === fileId);
    if (!anchor) throw new Error(`Missing anchor for ${deviceId} and ${fileId}`);
    return {
        id: deviceId,
        evidence: {
            coverage: { status: coverage },
            pendingChunkIds: [],
            files: [
                {
                    id: fileId,
                    anchor: anchor.rev,
                    ...(agreements ? { agreements } : {}),
                    ...(anchor.chunkIds === undefined
                        ? {}
                        : { revisions: [{ revision: anchor.rev, chunkIds: anchor.chunkIds }] }),
                },
            ],
        },
    };
}

export async function collect<T>(values: AsyncIterable<T>) {
    const result: T[] = [];
    for await (const value of values) {
        result.push(value);
    }
    return result;
}
