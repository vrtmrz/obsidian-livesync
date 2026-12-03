import "fake-indexeddb/auto";
import { PouchDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/pouchdb-browser";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { delay, promiseWithResolvers } from "octagonal-wheels/promises";
import { reactiveSource } from "octagonal-wheels/dataobject/reactive";
import { MemoryValueStore } from "@vrtmrz/value-store";
import {
    createCouchDBDiagnosticSource,
    createLocalDiagnosticSource,
    DiagnosticReadError,
    inspectChunkCandidates,
    type ChunkCandidateParticipant,
} from "@vrtmrz/livesync-commonlib/diagnostics";
import type {
    DeviceAgreementAuthority,
    DeviceSyncSummaryEvidence,
    DeviceSyncSummaryReadmissionEvidence,
    DeviceSyncSummaryResource,
    DeviceSyncSummarySession,
    ReplicationStatics,
} from "@vrtmrz/livesync-commonlib/replication";
import {
    publishDeviceSyncSummary,
    publishDeviceSyncSummaryForReadmission,
    readDeviceAgreementReports,
    readDeviceSyncSummaries,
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
import { exchangeDeviceSyncSummaries } from "./deviceSyncSummaries";
import { inspectAgreementReports } from "./inspectAgreementReports";
import { openHistoryPins } from "./historyPins";
import { readHistoryPins } from "./historyPinTransport";
import { createManagementReview } from "./managementReview";
import { useCoordinatedGC, type DeviceSyncPreparationView } from ".";

vi.mock("@vrtmrz/livesync-commonlib/diagnostics", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@vrtmrz/livesync-commonlib/diagnostics")>();
    return { ...actual, createCouchDBDiagnosticSource: vi.fn(actual.createCouchDBDiagnosticSource) };
});

class AppLifecycle extends InjectableAppLifecycleService {}
class TestKeyValueDBService extends KeyValueDBService {}
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const close of cleanups.splice(0).reverse()) {
        await close();
    }
});

async function setup(adapter = "idb", config = new MemoryValueStore()) {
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

function setupSummaryRemote(deviceId = "laptop", deviceIds = [deviceId]) {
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
type SummaryObservation = NonNullable<ReturnType<TestHost["feature"]["getObservedSummaries"]>>;
type GCObserver = {
    deviceId: string;
    host: TestHost;
    provenance: ReturnType<typeof createFileReflectionProvenance>;
    prepared: Awaited<ReturnType<typeof atPosition>>;
    dispose: ReturnType<typeof vi.fn>;
};

async function setupFourObserverFixture(readAppliedGC?: (deviceId: string) => Promise<number | null>) {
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
        const provenance = createFileReflectionProvenance(host.services.keyValueDB);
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

function verifiedSummary(view: SummaryObservation, deviceId: string) {
    const report = view.participants.find((item) => item.deviceId === deviceId);
    if (report?.status !== "verified") throw new Error(`No verified summary for ${deviceId}`);
    return report;
}

function inspectorParticipant(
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

async function collect<T>(values: AsyncIterable<T>) {
    const result: T[] = [];
    for await (const value of values) {
        result.push(value);
    }
    return result;
}

describe("Coordinated GC management status", () => {
    it("reads the observer ID and GC control without reading or writing summary documents", async () => {
        const { settings, services, feature } = await setup();
        settings.couchDB_URI = "https://couchdb.invalid";
        settings.couchDB_DBNAME = "gc-status";
        const { remote, resource, read, write } = setupSummaryRemote("observer", []);
        const control = {
            completedGeneration: 4,
            state: "preparing" as const,
            runId: "run-one",
            owner: "observer",
            started: 123,
        };
        const readAgreementAuthority = vi
            .fn()
            .mockResolvedValueOnce({ revision: "control-one", deviceIds: [], gc: control })
            .mockResolvedValueOnce({ revision: "control-two", deviceIds: [] });
        remote.readAgreementAuthority = readAgreementAuthority;
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await services.databaseEvents.onDatabaseHasReady();

        await expect(feature.management.readStatus()).resolves.toEqual({
            kind: "available",
            observerDeviceId: "observer",
            control,
        });
        await expect(feature.management.readStatus()).resolves.toEqual({
            kind: "available",
            observerDeviceId: "observer",
            control: undefined,
        });
        expect(readAgreementAuthority).toHaveBeenCalledTimes(2);
        expect(read).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
    });

    it("reports unavailable when no summary session or authority reader is available", async () => {
        const { services, feature } = await setup();
        await services.databaseEvents.onDatabaseHasReady();
        await expect(feature.management.readStatus()).resolves.toEqual({ kind: "unavailable" });

        const { remote, resource } = setupSummaryRemote();
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await expect(feature.management.readStatus()).resolves.toEqual({ kind: "unavailable" });
        expect(remote.readAgreementAuthority).toBeUndefined();
    });

    it("reports unavailable after an authority read failure or a settings change during the read", async () => {
        const { settings, services, feature } = await setup();
        settings.couchDB_URI = "https://couchdb.invalid";
        settings.couchDB_DBNAME = "gc-status-read-failure";
        const { remote, resource } = setupSummaryRemote();
        remote.readAgreementAuthority = vi.fn(async () => {
            throw new Error("authority read failed");
        });
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await services.databaseEvents.onDatabaseHasReady();
        await expect(feature.management.readStatus()).resolves.toEqual({ kind: "unavailable" });

        const started = promiseWithResolvers<void>();
        const release = promiseWithResolvers<void>();
        remote.readAgreementAuthority = vi.fn(async () => {
            started.resolve();
            await release.promise;
            return { revision: "control-one", deviceIds: [], gc: undefined };
        });
        const pending = feature.management.readStatus();
        await started.promise;
        settings.couchDB_DBNAME = "gc-status-after-switch";
        release.resolve();

        await expect(pending).resolves.toEqual({ kind: "unavailable" });
    });
});

describe("Coordinated GC observation preparation", () => {
    it("publishes the zero prefix during the first Periodic preflight even if preparation has not finished", async () => {
        const { services } = await setup();
        const { remote, resource, dispose } = setupSummaryRemote();
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await services.databaseEvents.onDatabaseHasReady();

        expect(await services.replication.onCheckReplicationReady(false)).toBe(true);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
        expect(await readDeviceSyncSummaries(remote)).toMatchObject([{ status: "verified", evidence: { through: 0 } }]);
    });

    it("defers ten Periodic saves until a scheduled local snapshot and skips draft and Chunk bodies", async () => {
        const { db, feature, services, settings } = await setup();
        settings.gcHistoryPinMaxCount = 0;
        await services.databaseEvents.onDatabaseHasReady();
        await atPosition(feature, 0);
        const changes = vi.spyOn(db, "changes");
        const get = vi.spyOn(db, "get");
        const bodyReads = () =>
            get.mock.calls.filter(
                ([id, options]) => (id === "f:draft.md" || id.startsWith("h:")) && options && "rev" in options
            );
        const provenance = createFileReflectionProvenance(services.keyValueDB);
        let revision: string | undefined;
        for (let index = 0; index < 10; index++) {
            const chunkId = `h:draft-${index}`;
            await db.put({ _id: chunkId, type: "leaf", data: "draft" });
            const edited = await db.put({ _id: "f:draft.md", _rev: revision, type: "plain", children: [chunkId] });
            revision = edited.rev;
            await provenance.set("draft.md" as FilePathWithPrefix, { revision });
        }
        await delay(350);
        expect(changes.mock.calls.filter(([options]) => options?.style === "all_docs")).toEqual([]);
        expect(bodyReads()).toEqual([]);
        expect(services.replicator.createRemoteResource).not.toHaveBeenCalled();

        await services.replication.onFiniteReplicationCompleted();
        await atPosition(feature, 20);
        expect(changes.mock.calls.filter(([options]) => options?.style === "all_docs")).toEqual([
            [expect.objectContaining({ since: 0, limit: 32, include_docs: false })],
        ]);
        expect(bodyReads()).toEqual([["f:draft.md", { rev: revision }]]);
    });

    it("publishes at preflight across suspend and resume with the old opt-out and Pins disabled", async () => {
        const config = new MemoryValueStore();
        await config.setValue("prepare-garbage-collection-in-background", "false");
        const readPreference = vi.spyOn(config, "getValue");
        const { db, services, settings, feature } = await setup("idb", config);
        settings.gcHistoryPinMaxCount = 0;
        const { remote, resource, dispose } = setupSummaryRemote();
        remote.readAgreementAuthority = async () => ({ revision: null, deviceIds: remote.deviceIds });
        services.replicator.createRemoteResource.mockResolvedValue(resource);

        await services.databaseEvents.onDatabaseHasReady();
        expect(await services.replication.onCheckReplicationReady(false)).toBe(true);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
        expect(await readDeviceSyncSummaries(remote)).toMatchObject([{ status: "verified", evidence: { through: 0 } }]);

        await db.put({ _id: "h:while-disabled", type: "leaf", data: "example" });
        await services.appLifecycle.onSuspending();
        expect(await services.replication.onCheckReplicationReady(false)).toBe(true);
        expect(dispose).toHaveBeenCalledOnce();
        await services.appLifecycle.onResumed();
        const { databaseId } = await atPosition(feature, 1);
        expect(await services.replication.onCheckReplicationReady(false)).toBe(true);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2));

        expect(await readDeviceSyncSummaries(remote)).toMatchObject([{ status: "verified", evidence: { through: 1 } }]);
        expect(await readHistoryPins(remote, { deviceId: remote.deviceId, databaseId }, Date.now())).toBeUndefined();
        expect(readPreference.mock.calls.some(([key]) => key === "prepare-garbage-collection-in-background")).toBe(
            false
        );
    });

    it("cancels an indexing page and an ordinary summary exchange, then resumes the verified prefix", async () => {
        const { db, feature, services } = await setup();
        const { remote, resource, write, dispose } = setupSummaryRemote();
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        const changes = vi.spyOn(db, "changes");
        const manager = services.database.localDatabaseDirect.managers.changeManager;
        const subscribe = manager.addCallback.bind(manager);
        const unsubscribe = vi.fn();
        const subscriptions = vi.spyOn(manager, "addCallback").mockImplementation((callback) => {
            const remove = subscribe(callback);
            return () => {
                unsubscribe();
                remove();
            };
        });

        await db.put({ _id: "h:first", type: "leaf", data: "first" });
        await services.databaseEvents.onDatabaseHasReady();
        const first = await atPosition(feature, 1);
        const summaryStarted = promiseWithResolvers<void>();
        const releaseSummary = promiseWithResolvers<void>();
        const prepare = remote.store.prepare.bind(remote.store);
        vi.spyOn(remote.store, "prepare").mockImplementationOnce(async (...args) => {
            summaryStarted.resolve();
            await releaseSummary.promise;
            return await prepare(...args);
        });
        await services.replication.onCheckReplicationReady(false);
        await summaryStarted.promise;
        const file = await db.put({ _id: "f:second.md", type: "plain", children: ["h:second"] });
        await createFileReflectionProvenance(services.keyValueDB).set("second.md" as FilePathWithPrefix, {
            revision: file.rev,
        });
        const page = blockNextWrite(services.keyValueDB.kvDB);
        try {
            await services.replication.onFiniteReplicationCompleted();
            await page.started;
            await services.appLifecycle.onSuspending();
            expect(unsubscribe).toHaveBeenCalledOnce();
            expect(feature.getPrepared()).toBeUndefined();
            await expect(collect(first.branchAnchors())).rejects.toThrow();
        } finally {
            page.release();
            releaseSummary.resolve();
        }
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
        expect(write).not.toHaveBeenCalled();
        expect(feature.getObservedSummaries()).toBeUndefined();

        changes.mockClear();
        await db.put({ _id: "h:third", type: "leaf", data: "third" });
        await services.replication.onFiniteReplicationCompleted();
        await delay(350);
        expect(feature.getPrepared()).toBeUndefined();
        expect(changes.mock.calls.filter(([options]) => options?.style === "all_docs")).toEqual([]);
        await services.appLifecycle.onResumed();

        const resumed = await atPosition(feature, 3);
        expect(resumed.databaseId).toBe(first.databaseId);
        expect(changes.mock.calls.filter(([options]) => options?.style === "all_docs")).toEqual([
            [expect.objectContaining({ since: 1, limit: 32 })],
        ]);
        expect(subscriptions).toHaveBeenCalledTimes(2);
        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    });

    it.each(["idb", "indexeddb"])("reads exact selected references and fresh branch anchors on %s", async (adapter) => {
        const { db, feature, services } = await setup(adapter);
        await services.databaseEvents.onDatabaseHasReady();
        await atPosition(feature, 0);
        const feed = vi.spyOn(db, "changes");
        const first = await db.put({ _id: "f:note.md", type: "plain", children: ["h:available"] });
        const second = await db.put({ _id: first.id, _rev: first.rev, type: "plain", children: ["h:needed"] });
        await db.put({ _id: "h:available", type: "leaf", data: "private" });
        const provenance = createFileReflectionProvenance(services.keyValueDB);
        const path = "note.md" as FilePathWithPrefix;
        await provenance.set(path, { revision: first.rev });

        await services.replication.onFiniteReplicationCompleted();
        const prepared = await atPosition(feature, 3);
        const preparationReads = feed.mock.calls
            .map(([options]) => options)
            .filter((options) => options?.style === "all_docs");
        expect(preparationReads).toEqual([expect.objectContaining({ since: 0, include_docs: false })]);
        expect(await prepared.readRevisionReferences("h:available", "1-chunk")).toBeUndefined();
        expect(await prepared.readRevisionReferences(first.id, first.rev)).toEqual(["h:available"]);
        expect(await prepared.readRevisionReferences(second.id, second.rev)).toEqual(["h:needed"]);
        expect(await collect(prepared.branchAnchors())).toEqual([{ id: first.id, rev: first.rev }]);
        await provenance.set(path, { revision: second.rev });
        expect(await collect(prepared.branchAnchors())).toEqual([{ id: first.id, rev: second.rev }]);
    });

    it("admits Periodic synchronisation at the previous verified position while the next page waits for storage", async () => {
        const { db, feature, services } = await setup();
        const { remote, resource, dispose } = setupSummaryRemote();
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await db.put({ _id: "h:first", type: "leaf", data: "first" });
        await services.databaseEvents.onDatabaseHasReady();
        const initial = await atPosition(feature, 1);
        const blocked = blockNextWrite(services.keyValueDB.kvDB);
        try {
            await db.put({ _id: "h:second", type: "leaf", data: "second" });
            expect(await services.replication.onFiniteReplicationCompleted()).toBe(true);
            await blocked.started;
            expect(await services.replication.onCheckReplicationReady(false)).toBe(true);
            expect(feature.getPrepared()?.through).toBe(initial.through);
            await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
            const [peer] = await readDeviceSyncSummaries(remote);
            expect(peer).toMatchObject({ status: "verified", evidence: { through: initial.through } });
        } finally {
            blocked.release();
        }
        await atPosition(feature, 2);
    });

    it("does not prepare the same oversized Pin on every ordinary sync", async () => {
        const { settings, db, services, feature } = await setup();
        settings.couchDB_URI = "https://couchdb.invalid";
        settings.couchDB_DBNAME = "pin-budget";
        const { remote, resource, dispose } = setupSummaryRemote();
        remote.readAgreementAuthority = async () => ({ revision: null, deviceIds: remote.deviceIds });
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        const prepare = remote.store.prepare.bind(remote.store);
        let pinPreparations = 0;
        vi.spyOn(remote.store, "prepare").mockImplementation(async (id, value, rev) => {
            const doc = await prepare(id, value, rev);
            if (value && typeof value === "object" && "kind" in value && value.kind === "pin") {
                pinPreparations++;
                return { ...doc, bytes: 17_000_000 };
            }
            return doc;
        });
        const file = await db.put({ _id: "f:large.md", type: "plain", children: ["h:known"] });
        const provenance = createFileReflectionProvenance(services.keyValueDB);
        await provenance.set("large.md" as FilePathWithPrefix, { revision: file.rev });
        await services.databaseEvents.onDatabaseHasReady();
        await atPosition(feature, 1);
        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
        expect(pinPreparations).toBeGreaterThan(0);
        const first = pinPreparations;
        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2));
        expect(pinPreparations).toBe(first);
    });

    it("captures the intermediate Periodic edit locally before the next Pin exchange", async () => {
        const { settings, db, services, feature } = await setup();
        settings.couchDB_URI = "https://couchdb.invalid";
        settings.couchDB_DBNAME = "pin-test";
        const { remote, resource } = setupSummaryRemote();
        remote.readAgreementAuthority = async () => ({ revision: null, deviceIds: remote.deviceIds });
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        const file = { _id: "f:draft.md", type: "plain" };
        const path = "draft.md" as FilePathWithPrefix;
        const provenance = createFileReflectionProvenance(services.keyValueDB);
        const first = await db.put({ ...file, children: ["h:first"] });
        await provenance.set(path, { revision: first.rev });
        await services.databaseEvents.onDatabaseHasReady();
        const { databaseId } = await atPosition(feature, 1);
        const binding = { deviceId: remote.deviceId, databaseId };
        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(async () => expect(await readHistoryPins(remote, binding, Date.now())).toHaveLength(1), {
            timeout: 4000,
        });

        const actualNow = Date.now.bind(Date);
        const clock = vi.spyOn(Date, "now").mockImplementation(() => actualNow() + 610_000);
        try {
            const draft = await db.put({ ...file, _rev: first.rev, children: ["h:intermediate"] });
            await provenance.set(path, { revision: draft.rev });
            await services.replication.onFiniteReplicationCompleted();
            const local = openHistoryPins(
                services.keyValueDB,
                JSON.stringify([databaseId, remote.remoteId, remote.deviceId])
            );
            await vi.waitFor(
                async () => {
                    const pins = await local.list(Date.now());
                    expect(pins[pins.length - 1]?.anchors).toEqual([
                        { id: file._id, rev: draft.rev, chunkIds: ["h:intermediate"] },
                    ]);
                },
                { timeout: 4000 }
            );
            expect(await readHistoryPins(remote, binding, Date.now())).toHaveLength(1);
            const latest = await db.put({ ...file, _rev: draft.rev, children: ["h:latest"] });
            await provenance.set(path, { revision: latest.rev });
            await services.replication.onCheckReplicationReady(false);
            await vi.waitFor(async () => expect((await readHistoryPins(remote, binding, Date.now()))?.length).toBe(2), {
                timeout: 4000,
            });
        } finally {
            clock.mockRestore();
        }
    });

    it("samples a changed offline anchor at the next Pin cadence without another edit or network request", async () => {
        const { settings, db, services, feature } = await setup();
        settings.couchDB_URI = "https://couchdb.invalid";
        settings.couchDB_DBNAME = "offline-pin";
        const { remote, resource, dispose } = setupSummaryRemote();
        remote.readAgreementAuthority = async () => ({ revision: null, deviceIds: remote.deviceIds });
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        const file = { _id: "f:offline.md", type: "plain" };
        const path = "offline.md" as FilePathWithPrefix;
        const provenance = createFileReflectionProvenance(services.keyValueDB);
        const original = await db.put({ ...file, children: ["h:initial"] });
        await provenance.set(path, { revision: original.rev });
        await services.databaseEvents.onDatabaseHasReady();
        const { databaseId } = await atPosition(feature, 1);
        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());

        const local = openHistoryPins(
            services.keyValueDB,
            JSON.stringify([databaseId, remote.remoteId, remote.deviceId])
        );
        const published = (await local.list(Date.now()))[0];
        expect(published?.anchors).toEqual([{ id: original.id, rev: original.rev, chunkIds: ["h:initial"] }]);
        const realNow = Date.now.bind(Date);
        const offset = published.capturedAt + 600_000 - 1_800 - realNow();
        const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + offset);
        onTestFinished(() => clock.mockRestore());
        await delay(350);
        const changes = vi.spyOn(db, "changes");
        const draft = await db.put({ ...file, _rev: original.rev, children: ["h:offline"] });

        await delay(350);
        expect(changes.mock.calls.filter(([options]) => options?.style === "all_docs")).toEqual([]);
        await provenance.set(path, { revision: draft.rev });
        await vi.waitFor(
            async () => {
                const pins = await local.list(Date.now());
                expect(pins[pins.length - 1]?.anchors).toEqual([
                    { id: draft.id, rev: draft.rev, chunkIds: ["h:offline"] },
                ]);
            },
            { timeout: 3000 }
        );
        expect(changes.mock.calls.filter(([options]) => options?.style === "all_docs")).toHaveLength(1);
        expect(services.replicator.createRemoteResource).toHaveBeenCalledOnce();
        expect(await readHistoryPins(remote, { deviceId: remote.deviceId, databaseId }, Date.now())).toHaveLength(1);
    });

    it("uses current LiveSync Pin preferences at each exchange", async () => {
        const { settings, db, services, feature } = await setup();
        settings.couchDB_URI = "https://couchdb.invalid";
        settings.couchDB_DBNAME = "pin-test";
        settings.gcHistoryPinIntervalMinutes = 60;
        const { remote, resource, dispose } = setupSummaryRemote();
        remote.readAgreementAuthority = async () => ({ revision: null, deviceIds: remote.deviceIds });
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        const file = { _id: "f:pin-settings.md", type: "plain" };
        const path = "pin-settings.md" as FilePathWithPrefix;
        const provenance = createFileReflectionProvenance(services.keyValueDB);
        const first = await db.put({ ...file, children: ["h:first"] });
        await provenance.set(path, { revision: first.rev });
        await services.databaseEvents.onDatabaseHasReady();
        const { databaseId } = await atPosition(feature, 1);
        const binding = { deviceId: remote.deviceId, databaseId };
        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
        expect(await readHistoryPins(remote, binding, Date.now())).toHaveLength(1);

        const actualNow = Date.now.bind(Date);
        const clock = vi.spyOn(Date, "now").mockImplementation(() => actualNow() + 610_000);
        onTestFinished(() => clock.mockRestore());
        const edited = await db.put({ ...file, _rev: first.rev, children: ["h:edited"] });
        await provenance.set(path, { revision: edited.rev });
        await services.replication.onFiniteReplicationCompleted();
        await atPosition(feature, 2);
        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2));
        expect(await readHistoryPins(remote, binding, Date.now())).toHaveLength(1);

        settings.gcHistoryPinIntervalMinutes = 10;
        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(3));
        expect(await readHistoryPins(remote, binding, Date.now())).toHaveLength(2);

        settings.gcHistoryPinMaxCount = -1;
        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(4));
        expect(await readHistoryPins(remote, binding, Date.now())).toHaveLength(2);

        const local = openHistoryPins(
            services.keyValueDB,
            JSON.stringify([databaseId, remote.remoteId, remote.deviceId])
        );
        settings.gcHistoryPinMaxCount = 0;
        await services.setting.onSettingSaved(settings);
        await vi.waitFor(async () => expect(await local.list(Date.now())).toEqual([]));
        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(5));
        expect(await readHistoryPins(remote, binding, Date.now())).toEqual([]);
        expect(await readDeviceSyncSummaries(remote)).toContainEqual(
            expect.objectContaining({
                status: "verified",
                deviceId: remote.deviceId,
                evidence: expect.objectContaining({ databaseId, through: 2 }),
            })
        );
    });

    it("admits Periodic sync while exchanging only confirmed anchors without reading their references", async () => {
        const { db, services, feature } = await setup();
        const file = await db.put({ _id: "f:known.md", type: "plain", children: ["h:on-demand"] });
        const provenance = createFileReflectionProvenance(services.keyValueDB);
        await provenance.set("known.md" as FilePathWithPrefix, { revision: file.rev });
        await provenance.set("unread.md" as FilePathWithPrefix, { revision: "2-0123456789abcdef0123456789abcdef" });
        await services.databaseEvents.onDatabaseHasReady();
        const prepared = await atPosition(feature, 1);
        const readReferences = vi.spyOn(prepared, "readRevisionReferences");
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
                    { id: file.id, rev: file.rev },
                    { id: "f:unread.md", rev: "2-0123456789abcdef0123456789abcdef" },
                ],
            },
        });
        await exchangeDeviceSyncSummaries(remote, prepared, services.keyValueDB, () => {});
        expect(readReferences).not.toHaveBeenCalled();
        expect(documents.size).toBe(1);
        rejectWrites = true;
        const edit = await db.put({ _id: file.id, _rev: file.rev, type: "plain", children: ["h:new"] });
        await provenance.set("known.md" as FilePathWithPrefix, { revision: edit.rev });
        await services.replication.onFiniteReplicationCompleted();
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
        await expect(first.readRevisionReferences("h:old", "1-old")).rejects.toThrow();
        const feed = vi.spyOn(host.db, "changes");
        await services.appLifecycle.onResumed();
        await atPosition(feature, 1);
        await vi.waitFor(() => expect(feed).toHaveBeenCalledWith(expect.objectContaining({ since: 1 })));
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
            await services.replication.onFiniteReplicationCompleted();
            await blocked.started;
            await host.replace();
            expect(feature.getPrepared()).toBeUndefined();
            await expect(collect(beforeReset.branchAnchors())).rejects.toThrow();
            expect(await services.replication.onCheckReplicationReady(false)).toBe(true);
        } finally {
            blocked.release();
        }
        const replacement = await atPosition(feature, 0);
        expect(replacement.databaseId).not.toBe(first.databaseId);
        expect(await collect(replacement.branchAnchors())).toEqual([]);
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
        // Let the initial connection snapshot settle before testing spaced saves within the LiveSync interval.
        await delay(350);
        const changes = vi.spyOn(db, "changes");
        const path2id = vi.spyOn(services.path, "path2id");
        const first = await db.put({ _id: "f:live.md", type: "plain", children: ["h:one"] });
        const provenance = createFileReflectionProvenance(services.keyValueDB);
        await provenance.set("live.md" as FilePathWithPrefix, { revision: first.rev });
        await delay(350);
        const second = await db.put({ _id: first.id, _rev: first.rev, type: "plain", children: ["h:two"] });
        await provenance.set("live.md" as FilePathWithPrefix, { revision: second.rev });
        await delay(350);
        expect(changes.mock.calls.filter(([options]) => options?.style === "all_docs")).toEqual([]);
        expect(path2id).not.toHaveBeenCalled();

        await services.replication.onFiniteReplicationCompleted();
        await atPosition(feature, 2);
        expect(changes.mock.calls.filter(([options]) => options?.style === "all_docs")).toHaveLength(1);
        expect(path2id).toHaveBeenCalledOnce();
        expect(createRemoteResource).toHaveBeenCalledOnce();
        replicationStatics.value = { syncStatus: "CLOSED", couchDB: { phase: "idle" } };
        replicationStatics.value = { syncStatus: "PAUSED", couchDB: { phase: "continuous" } };
        await vi.waitFor(() => expect(createRemoteResource).toHaveBeenCalledTimes(2));
    });
});

describe("Coordinated GC summary publication", () => {
    it("finishes all four matching reports on applied generations without edits or another sync", async () => {
        const applied = new Map<string, number>();
        const { roster, byId, remote, observe, publishAll, revisions, hostA, readAgreementAuthority } =
            await setupFourObserverFixture(async (id) => applied.get(id) ?? null);
        const members = roster.map((deviceId) => ({ deviceId, databaseId: byId.get(deviceId)!.prepared.databaseId }));
        const setGeneration = (completedGeneration: number) =>
            readAgreementAuthority.mockResolvedValue({
                revision: `1-g${completedGeneration}`,
                deviceIds: roster,
                members,
                gc: { state: "open", completedGeneration },
            });
        const acknowledge = async (deviceId: string, lastAppliedGC: number) => {
            const { host, prepared } = byId.get(deviceId)!;
            applied.set(deviceId, lastAppliedGC);
            await host.services.replication.onCouchDBGcApplied({
                remoteId: remote.remoteId,
                deviceId,
                databaseId: prepared.databaseId,
                lastAppliedGC,
            });
        };
        const inspect = () =>
            inspectAgreementReports({
                source: createLocalDiagnosticSource(hostA.db),
                withSession: (use) => use(remote),
                readPreviousSummaries: async () => ({}),
                readPendingReferences: async () =>
                    roster.map((deviceId) => ({
                        deviceId,
                        chunkIds: [],
                        coverage: "complete",
                        localObservation: "complete",
                    })),
                plannedCollection: true,
            });
        const review = (inspection: Awaited<ReturnType<typeof inspect>>) =>
            createManagementReview(inspection, members[0].databaseId, [], []);

        await publishAll(revisions.latest);
        setGeneration(9);
        for (const id of roster) {
            byId.get(id)!.host.settings.gcHistoryPinMaxCount = 0;
            applied.set(id, 9);
            await observe(id);
        }
        expect((await inspect()).planned?.historyComplete).toBe(true);

        setGeneration(10);
        await Promise.all(roster.slice(0, 3).map((id) => acknowledge(id, 10)));
        await vi.waitFor(async () => {
            const inspection = await inspect();
            expect(inspection.planned?.participants).toMatchObject(
                members.map(({ deviceId }) => ({
                    deviceId,
                    lastAppliedGC: deviceId === "D" ? 9 : 10,
                    historyCoverage: "complete",
                }))
            );
            expect(review(inspection).blockers).toMatchObject([{ code: "pending-generation", participantIds: ["D"] }]);
        });

        const reportStarted = promiseWithResolvers<void>();
        const releaseReport = promiseWithResolvers<void>();
        const prepare = remote.store.prepare.bind(remote.store);
        const blocked = vi.spyOn(remote.store, "prepare").mockImplementation(async (id, payload, rev) => {
            if ((payload as { kind?: string }).kind === "agreement-report") {
                reportStarted.resolve();
                await releaseReport.promise;
            }
            return prepare(id, payload, rev);
        });
        try {
            await acknowledge("D", 10);
            await reportStarted.promise;
            const waiting = await inspect();
            expect(waiting.planned?.historyComplete).toBe(false);
            expect(waiting.planned?.participants.find(({ deviceId }) => deviceId === "D")).toMatchObject({
                lastAppliedGC: 10,
                historyCoverage: "partial",
            });
            expect(review(waiting).blockers).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ code: "participants-unverified", participantIds: ["D"] }),
                ])
            );
        } finally {
            releaseReport.resolve();
            blocked.mockRestore();
        }
        await vi.waitFor(async () => {
            const complete = await inspect();
            expect(complete.planned?.historyComplete).toBe(true);
            expect(complete.planned?.participants).toMatchObject(
                members.map(({ deviceId }) => ({
                    deviceId,
                    lastAppliedGC: 10,
                    historyCoverage: "complete",
                }))
            );
            expect(review(complete).kind).toBe("ready");
        });
    });

    it("serialises an applied acknowledgement behind a pending ordinary Head update", async () => {
        const { feature, services } = await setup();
        const { remote, resource, write, dispose } = setupSummaryRemote();
        const readAppliedGC = vi.fn(async (): Promise<number | null> => null);
        remote.readAppliedGC = readAppliedGC;
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await services.databaseEvents.onDatabaseHasReady();
        const { databaseId } = await atPosition(feature, 0);
        const { remoteId, deviceId } = remote;
        remote.readAgreementAuthority = async () => ({
            revision: "1-open",
            deviceIds: [deviceId],
            members: [{ deviceId, databaseId }],
        });

        const entered = promiseWithResolvers<void>();
        const release = promiseWithResolvers<void>();
        const prepare = remote.store.prepare.bind(remote.store);
        vi.spyOn(remote.store, "prepare").mockImplementationOnce(async (...args) => {
            entered.resolve();
            await release.promise;
            return prepare(...args);
        });
        await services.replication.onCheckReplicationReady(false);
        await entered.promise;
        readAppliedGC.mockResolvedValue(10);
        const acknowledgement = services.replication.onCouchDBGcApplied({
            databaseId,
            remoteId,
            deviceId,
            lastAppliedGC: 10,
        });
        try {
            expect(services.replicator.createRemoteResource).toHaveBeenCalledOnce();
            expect(write).not.toHaveBeenCalled();
        } finally {
            release.resolve();
        }
        await acknowledgement;
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(3));
        const heads = write.mock.calls
            .map(([, payload]) => payload)
            .filter((payload) => (payload as { kind?: string }).kind === "head");
        expect(heads).toMatchObject([
            { lastAppliedGC: null, publication: 1 },
            { lastAppliedGC: 10, publication: 2 },
        ]);
        const [report] = await readDeviceAgreementReports(remote);
        expect(report.report?.owner.publication).toBe(2);
    });

    it.each(["unconfirmed Head", "interrupted report"] as const)(
        "repairs an %s at the next ordinary exchange",
        async (failure) => {
            const { feature, services } = await setup();
            const { remote, resource, write, dispose } = setupSummaryRemote();
            const { deviceId, remoteId } = remote;
            let lastAppliedGC = 9;
            remote.readAppliedGC = async () => lastAppliedGC;
            services.replicator.createRemoteResource.mockResolvedValue(resource);
            await services.databaseEvents.onDatabaseHasReady();
            const { databaseId } = await atPosition(feature, 0);
            remote.readAgreementAuthority = async () => ({
                revision: `1-g${lastAppliedGC}`,
                gc: { state: "open", completedGeneration: lastAppliedGC },
                deviceIds: [deviceId],
                members: [{ deviceId, databaseId }],
            });
            await services.replication.onCheckReplicationReady(false);
            await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
            expect((await readDeviceAgreementReports(remote))[0].report?.owner.publication).toBe(1);

            const persist = write.getMockImplementation()!;
            const failAt = failure === "unconfirmed Head" ? "head" : "agreement-report";
            const intercepted = vi.fn();
            write.mockImplementation(async (id, payload) => {
                if ((payload as { kind?: string }).kind === failAt) {
                    intercepted();
                    if (failAt === "agreement-report") {
                        throw new Error("Interrupted report PUT");
                    }
                    return;
                }
                return persist(id, payload);
            });
            lastAppliedGC = 10;
            await services.replication.onCouchDBGcApplied({ databaseId, remoteId, deviceId, lastAppliedGC });
            const connections = failAt === "head" ? 2 : 3;
            await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(connections));
            expect(intercepted).toHaveBeenCalledOnce();
            expect((await readDeviceAgreementReports(remote))[0].report?.owner.publication).toBe(1);
            write.mockImplementation(persist);

            await services.replication.onCheckReplicationReady(false);
            await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(connections + 1));
            const [head] = await readDeviceSyncSummaries(remote);
            expect(head).toMatchObject({ status: "verified", publication: 2, evidence: { lastAppliedGC } });
            const [report] = await readDeviceAgreementReports(remote);
            expect(report.report?.owner).toMatchObject({ databaseId, publication: 2 });
            expect(report.report?.coverage).toBe("complete");
        }
    );

    it("rejects applied notifications for a different, closed, or replaced binding", async () => {
        const host = await setup();
        const { services, feature, settings } = host;
        const { remote, resource, write } = setupSummaryRemote();
        const { deviceId, remoteId } = remote;
        const connect = services.replicator.createRemoteResource.mockResolvedValue(resource);
        const readAppliedGC = vi.fn(async () => 10);
        remote.readAppliedGC = readAppliedGC;
        await services.databaseEvents.onDatabaseHasReady();
        const { databaseId } = await atPosition(feature, 0);
        const scope = { databaseId, deviceId, remoteId, lastAppliedGC: 10 };
        const notify = services.replication.onCouchDBGcApplied;
        await notify({ ...scope, deviceId: "other-device" });
        await notify({ ...scope, remoteId: "other-remote" });
        expect(readAppliedGC).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();

        const entered = promiseWithResolvers<void>();
        const release = promiseWithResolvers<number>();
        readAppliedGC.mockImplementationOnce(() => {
            entered.resolve();
            return release.promise;
        });
        const closed = notify(scope);
        await entered.promise;
        try {
            await services.appLifecycle.onSuspending();
            connect.mockClear();
            await notify(scope);
            expect(connect).not.toHaveBeenCalled();
        } finally {
            release.resolve(10);
        }
        await closed;
        expect(write).not.toHaveBeenCalled();

        await services.appLifecycle.onResumed();
        settings.remoteType = REMOTE_P2P;
        await notify(scope);
        expect(connect).not.toHaveBeenCalled();

        settings.remoteType = REMOTE_COUCHDB;
        await host.replace();
        await services.databaseEvents.onDatabaseHasReady();
        expect((await atPosition(feature, 0)).databaseId).not.toBe(databaseId);
        await notify(scope);
        expect(connect).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
    });

    it("keeps the verified summary available and retries an interrupted agreement write", async () => {
        const { db, feature, services } = await setup();
        const file = await db.put({ _id: "f:note.md", type: "plain", children: [] });
        await createFileReflectionProvenance(services.keyValueDB).set("note.md" as FilePathWithPrefix, {
            revision: file.rev,
        });
        const { resource, dispose, write } = setupSummaryRemote();
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await services.databaseEvents.onDatabaseHasReady();
        await atPosition(feature, 1);
        const kv = services.keyValueDB.kvDB;
        const set = kv.set.bind(kv);
        const fault = vi.spyOn(kv, "set").mockImplementation(async (key, value) => {
            if (String(key).startsWith("gc-observer-agreement-points-")) throw new Error("Interrupted write");
            return set(key, value);
        });

        expect(await services.replication.onCheckReplicationReady(false)).toBe(true);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
        expect(feature.getObservedSummaries()?.participants[0].status).toBe("verified");
        expect(feature.getObservedSummaries()?.readAgreementPoints).toBeUndefined();
        fault.mockRestore();

        expect(await services.replication.onCheckReplicationReady(false)).toBe(true);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2));
        expect(await feature.getObservedSummaries()?.readAgreementPoints?.(file.id)).toEqual({ latest: file.rev });
        expect(write).toHaveBeenCalledOnce();
    });

    it("retains two agreements from four publications across a pause, a dissenting phone, and an unchanged exchange", async () => {
        const { db, feature, services } = await setup();
        const roster = ["laptop", "desktop", "tablet", "phone"];
        const { remote, resource, write, dispose } = setupSummaryRemote("laptop", roster);
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        const path = "note.md" as FilePathWithPrefix;
        const file = { _id: "f:note.md", path, type: "plain" };
        const base = await db.put({ ...file, children: ["h:base"] });
        const shared = await db.put({ ...file, children: ["h:shared"], _rev: base.rev });
        const tip = await db.put({ ...file, children: ["h:tip"], _rev: shared.rev });
        const provenance = createFileReflectionProvenance(services.keyValueDB);
        await services.databaseEvents.onDatabaseHasReady();
        await atPosition(feature, 3);

        async function publish(deviceId: string, rev: string) {
            if (deviceId === remote.deviceId) {
                await provenance.set(path, { revision: rev });
                return;
            }
            const receipt = await publishDeviceSyncSummary(
                { ...remote, deviceId },
                { databaseId: deviceId + "-db", through: 3, lastAppliedGC: null, anchors: [{ id: file._id, rev }] }
            );
            expect(receipt).toBeDefined();
        }
        async function observe() {
            const expected = dispose.mock.calls.length + 1;
            expect(await services.replication.onCheckReplicationReady(false)).toBe(true);
            await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(expected));
            return feature.getObservedSummaries()?.readAgreementPoints;
        }

        for (const id of roster.slice(0, 3)) await publish(id, base.rev);
        expect(await observe()).toBeUndefined();
        await publish("phone", base.rev);
        const first = await observe();
        expect(await first?.(file._id)).toEqual({ latest: base.rev });
        for (const id of roster.slice(0, 3)) await publish(id, shared.rev);
        const dissent = await observe();
        expect(await dissent?.(file._id)).toEqual({ latest: base.rev });
        expect(await first?.(file._id)).toBeUndefined();
        await publish("phone", shared.rev);
        const second = await observe();
        expect(await second?.(file._id)).toEqual({ latest: shared.rev, previous: base.rev });

        await services.appLifecycle.onSuspending();
        expect(feature.getObservedSummaries()).toBeUndefined();
        await services.appLifecycle.onResumed();
        await atPosition(feature, 3);
        for (const id of roster) await publish(id, tip.rev);
        const read = await observe();
        expect(await read?.(file._id)).toEqual({ latest: tip.rev, previous: shared.rev });

        const stored = vi.spyOn(services.keyValueDB.kvDB, "set");
        const lookup = vi.spyOn(services.keyValueDB.kvDB, "get");
        write.mockClear();
        expect(await observe()).toBeDefined();
        expect(lookup.mock.calls.some(([key]) => String(key).startsWith("gc-observer-agreement-points-"))).toBe(false);
        expect(stored).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
    });

    it("combines four observers' asymmetric points and keeps uncertain readmission partial", async () => {
        const {
            roster,
            file,
            chunkIds,
            revisions,
            remote,
            hostA,
            byId,
            snapshots,
            publishHead,
            publishAll,
            observe,
            read,
            write,
            readAgreementAuthority,
        } = await setupFourObserverFixture();
        const source = createLocalDiagnosticSource(hostA.db);
        const sourceBefore = await source.info();
        const documentBefore = await hostA.db.get(file._id);
        const createRemoteSource = vi.mocked(createCouchDBDiagnosticSource);
        onTestFinished(() => createRemoteSource.mockRestore());
        const inspect = (withPending: boolean, get = source.get) => {
            createRemoteSource.mockReturnValueOnce({ ...source, get, close: async () => {} });
            return hostA.feature.inspectRemoteCandidates({
                readPendingReferences: withPending
                    ? async ({ deviceIds }) =>
                          deviceIds.map((deviceId) => ({ deviceId, chunkIds: [], coverage: "complete" }))
                    : undefined,
            });
        };

        await publishAll(revisions.root);
        readAgreementAuthority.mockRejectedValueOnce(new Error("The control document is unavailable"));
        write.mockClear();
        expect((await observe("A")).readAgreementPoints).toBeUndefined();
        expect(write).not.toHaveBeenCalled();
        expect(
            (await readDeviceAgreementReports(remote)).find(({ deviceId }) => deviceId === "A")?.report
        ).toBeUndefined();

        for (const deviceId of roster) {
            const view = await observe(deviceId);
            expect(view.participants.map(({ deviceId: id }) => id)).toEqual(roster);
            const summary = verifiedSummary(view, deviceId);
            const point = await view.readAgreementPoints?.(file._id);
            expect(summary.evidence.anchors).toEqual([{ id: file._id, rev: revisions.root }]);
            expect(point).toEqual({ latest: revisions.root });
        }
        const reportIds = new Map(
            write.mock.calls.flatMap(([id, payload]) => {
                const report = payload as { kind: string; deviceId: string };
                return report.kind === "agreement-report" ? [[report.deviceId, id] as const] : [];
            })
        );
        expect([...reportIds.keys()]).toEqual(roster);
        const reportDocumentIds = new Set(reportIds.values());
        const readReportDocumentIds = () => read.mock.calls.map(([id]) => id).filter((id) => reportDocumentIds.has(id));
        const onePoint = await inspect(true);
        expect(onePoint).toMatchObject({
            status: "complete",
            protected: ["h:discarded", "h:x", "h:y"],
            candidates: ["h:orphan"],
            held: [],
            coverage: { documentsInspected: 1, documentsRetainingAllAvailableHistory: 1 },
        });

        await publishAll(revisions.RA);
        await observe("A");
        await publishAll(revisions.RB);
        await observe("B");
        await publishAll(revisions.RC);
        await observe("C");
        await observe("D");
        await publishHead("A", revisions.latest);
        await publishHead("C", revisions.latest);
        await publishHead("D", revisions.latest);
        const beforeCatchup = await observe("A");
        const aBefore = verifiedSummary(beforeCatchup, "A");
        const bBefore = verifiedSummary(beforeCatchup, "B");
        expect(await beforeCatchup.readAgreementPoints?.(file._id)).toEqual({
            latest: revisions.RA,
            previous: revisions.root,
        });
        expect(aBefore.evidence.anchors).toEqual([{ id: file._id, rev: revisions.latest }]);
        expect(bBefore.evidence.anchors).toEqual([{ id: file._id, rev: revisions.RC }]);

        const bReceipt = await publishHead("B", revisions.latest);
        expect(bReceipt.publication).toBeGreaterThan(bBefore.publication);
        read.mockClear();
        write.mockClear();
        const aAfterView = await observe("A");
        const aAfter = verifiedSummary(aAfterView, "A");
        expect(aAfter).toMatchObject({
            publication: aBefore.publication,
            fingerprint: aBefore.fingerprint,
            evidence: { anchors: [{ id: file._id, rev: revisions.latest }] },
        });
        expect((await aAfterView.readAgreementPoints?.(file._id))?.latest).toBe(aAfter.evidence.anchors[0]?.rev);
        expect(write).toHaveBeenCalledTimes(1);
        expect(write.mock.calls[0]).toEqual([
            reportIds.get("A"),
            expect.objectContaining({ kind: "agreement-report", deviceId: "A" }),
        ]);
        expect(readReportDocumentIds()).toEqual([reportIds.get("A")]);

        read.mockClear();
        write.mockClear();
        await observe("A");
        expect(write).not.toHaveBeenCalled();
        expect(readReportDocumentIds()).toEqual([]);

        await observe("B");
        await observe("C");
        await observe("D");

        const previous: Record<string, string> = { A: revisions.RA, B: revisions.RB, C: revisions.RC, D: revisions.RC };
        const published = await readDeviceAgreementReports(remote);
        expect(published.map(({ deviceId }) => deviceId)).toEqual(roster);
        for (const { deviceId, report } of published) {
            const summary = verifiedSummary(snapshots.get(deviceId)!, deviceId);
            const points = await snapshots.get(deviceId)!.readAgreementPoints?.(file._id);
            expect(summary.evidence.anchors).toEqual([{ id: file._id, rev: revisions.latest }]);
            expect(points).toEqual({ latest: revisions.latest, previous: previous[deviceId] });
            expect(report?.owner).toEqual({
                databaseId: summary.databaseId,
                fingerprint: summary.fingerprint,
                publication: summary.publication,
            });
            expect(report?.files).toEqual([{ id: file._id, agreements: points }]);
            expect(report?.coverage).toBe("complete");
        }
        const union = await inspect(true);
        expect(union).toMatchObject({
            status: "complete",
            protected: ["h:x", "h:y"],
            candidates: ["h:discarded", "h:orphan"],
            held: [],
            coverage: { documentsInspected: 1, documentsRetainingAllAvailableHistory: 0 },
        });
        const getCompactedRemote = vi.fn<typeof source.get>(async (id, options) => {
            if (id === file._id && options?.rev === revisions.RA) {
                throw new DiagnosticReadError("revision-unavailable", true);
            }
            return await source.get(id, options);
        });
        expect(await inspect(true, getCompactedRemote)).toMatchObject({
            status: "complete",
            protected: ["h:x", "h:y"],
            candidates: ["h:discarded", "h:orphan"],
            held: [],
        });
        expect(getCompactedRemote).toHaveBeenCalledWith(file._id, expect.objectContaining({ rev: revisions.RA }));
        expect(await inspect(false)).toMatchObject({
            status: "partial",
            protected: ["h:x", "h:y"],
            candidates: [],
            held: ["h:discarded", "h:orphan"],
        });

        const returning = byId.get("B")!;
        const admitted = await returning.host.feature.publishForReadmission({
            databaseId: returning.prepared.databaseId,
            remoteId: remote.remoteId,
            deviceId: "B",
            lastAppliedGC: 9,
        });
        if (!admitted) {
            throw new Error("B's readmission Head was not verified");
        }
        expect(await inspect(true)).toMatchObject({
            status: "partial",
            protected: ["h:discarded", "h:x", "h:y"],
            candidates: [],
            held: ["h:orphan"],
        });
        // The remaining assertions exercise the legacy readmission view without an authoritative control fixture.
        remote.readAgreementAuthority = undefined;
        const floorViews = new Map<string, SummaryObservation>();
        for (const deviceId of roster) {
            await observe(deviceId);
            const floorView = byId.get(deviceId)!.host.feature.getObservedSummaries(admitted);
            expect(floorView).toBeDefined();
            floorViews.set(deviceId, floorView!);
        }
        const floorA = floorViews.get("A")!;
        expect(verifiedSummary(floorA, "B").evidence).toMatchObject({
            lastAppliedGC: 9,
            anchors: [{ id: file._id, rev: revisions.latest, chunkIds: [] }],
        });
        expect(floorViews.get("B")?.readAgreementPoints).toBeUndefined();
        expect(floorViews.get("B")?.participants.find(({ deviceId }) => deviceId === "B")).toMatchObject({
            status: "unknown",
        });

        const floorParticipants: ChunkCandidateParticipant[] = [];
        for (const deviceId of roster) {
            const points = await floorViews.get(deviceId)?.readAgreementPoints?.(file._id);
            expect(points).toEqual(deviceId === "B" ? undefined : { latest: revisions.latest });
            floorParticipants.push(
                inspectorParticipant(file._id, deviceId, verifiedSummary(floorA, deviceId), points, "partial")
            );
        }
        expect(floorParticipants.map(({ id }) => id)).toEqual(roster);
        expect(floorParticipants.every(({ evidence }) => evidence?.coverage.status === "partial")).toBe(true);
        expect(floorParticipants.find(({ id }) => id === "B")?.evidence?.files[0]?.revisions).toEqual([
            { revision: revisions.latest, chunkIds: [] },
        ]);
        const floor = await inspectChunkCandidates({ source, participants: floorParticipants });
        expect(floor).toMatchObject({
            status: "partial",
            protected: ["h:discarded", "h:x", "h:y"],
            candidates: [],
            held: ["h:orphan"],
        });
        for (const result of [onePoint, union, floor]) {
            expect(result.protected.length + result.candidates.length + result.held.length).toBe(chunkIds.length);
        }

        const sourceAfter = await source.info();
        expect(sourceAfter.update_seq).toBe(sourceBefore.update_seq);
        expect(sourceAfter.doc_count).toBe(sourceBefore.doc_count);
        expect(await hostA.db.get(file._id)).toEqual(documentBefore);
    });

    it.each([true, false])(
        "uses only positive observations for a compacted required agreement after reopening (observed=%s)",
        async (observed) => {
            const { db, feature, services, settings } = await setup();
            settings.gcHistoryPinMaxCount = 0;
            const { remote, resource, dispose } = setupSummaryRemote();
            remote.readAgreementAuthority = async () => ({ revision: null, deviceIds: remote.deviceIds });
            services.replicator.createRemoteResource.mockResolvedValue(resource);

            const file = { _id: "f:retained.md", type: "plain" };
            const first = await db.put({ ...file, children: ["h:older"] });
            const latest = await db.put({ ...file, _rev: first.rev, children: ["h:latest"] });
            await db.bulkDocs(["h:older", "h:latest", "h:orphan"].map((_id) => ({ _id, type: "leaf", data: _id })));
            if (!observed) {
                await db.compact();
            }
            const provenance = createFileReflectionProvenance(services.keyValueDB);
            const path = "retained.md" as FilePathWithPrefix;
            await provenance.set(path, { revision: first.rev });
            await services.databaseEvents.onDatabaseHasReady();
            await atPosition(feature, 5);
            await services.replication.onCheckReplicationReady(false);
            await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));

            // Provenance can reach an existing revision without changing the local PouchDB sequence.
            await provenance.set(path, { revision: latest.rev });
            await services.replication.onCheckReplicationReady(false);
            await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2));
            const [head] = await readDeviceSyncSummaries(remote);
            expect(head).toMatchObject({
                status: "verified",
                evidence: { through: 5, anchors: [{ id: file._id, rev: latest.rev }] },
            });
            const [agreement] = await readDeviceAgreementReports(remote);
            expect(agreement.report?.files).toEqual([
                { id: file._id, agreements: { latest: latest.rev, previous: first.rev } },
            ]);
            await db.compact();
            await expect(db.get(file._id, { rev: first.rev })).rejects.toMatchObject({ status: 404 });
            await services.appLifecycle.onSuspending();
            await services.appLifecycle.onResumed();
            await atPosition(feature, 5);

            const createRemoteSource = vi.mocked(createCouchDBDiagnosticSource);
            createRemoteSource.mockReturnValueOnce({ ...createLocalDiagnosticSource(db), close: async () => {} });
            const inspection = await feature.inspectRemoteCandidates({
                readPendingReferences: async () => [{ deviceId: remote.deviceId, chunkIds: [], coverage: "complete" }],
            });
            if (observed) {
                expect(inspection).toMatchObject({
                    status: "complete",
                    protected: ["h:latest", "h:older"],
                    candidates: ["h:orphan"],
                    held: [],
                });
            } else {
                expect(inspection).toMatchObject({
                    status: "partial",
                    protected: ["h:latest"],
                    candidates: [],
                    held: ["h:older", "h:orphan"],
                });
            }
        }
    );

    it("publishes current summaries and holds candidates after protected revisions are compacted", async () => {
        const { db, feature, services } = await setup();
        const file = { _id: "f:note.md", path: "note.md", type: "plain" };
        const base = await db.put({ ...file, children: ["h:base"] });
        const shared = await db.put({ ...file, _rev: base.rev, children: ["h:shared"] });
        const tip = await db.put({ ...file, _rev: shared.rev, children: ["h:tip"] });
        await db.bulkDocs(["h:base", "h:shared", "h:tip", "h:orphan"].map((_id) => ({ _id, type: "leaf", data: _id })));
        await createFileReflectionProvenance(services.keyValueDB).set("note.md" as FilePathWithPrefix, {
            revision: shared.rev,
        });

        const { remote, resource, write, dispose } = setupSummaryRemote("laptop", ["laptop"]);
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await services.databaseEvents.onDatabaseHasReady();
        const prepared = await atPosition(feature, Number((await db.info()).update_seq));
        const phoneEvidence: DeviceSyncSummaryReadmissionEvidence = {
            databaseId: crypto.randomUUID(),
            through: prepared.through,
            lastAppliedGC: 9,
            anchors: [{ id: file._id, rev: tip.rev, chunkIds: ["h:tip"] }],
        };

        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
        expect(write).toHaveBeenCalledOnce();
        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2));
        expect(write).toHaveBeenCalledOnce();

        // The phone is absent from the active roster until its explicit readmission is published.
        const readmittingPhone = { ...remote, deviceId: "phone" };
        const phonePublication = await publishDeviceSyncSummaryForReadmission(readmittingPhone, phoneEvidence);
        expect(phonePublication).toMatchObject({ databaseId: phoneEvidence.databaseId, publication: 1 });
        expect(write).toHaveBeenCalledTimes(2);

        const reports = await readDeviceSyncSummaries({ ...readmittingPhone, deviceIds: ["laptop", "phone"] });
        const [laptop, phone] = reports;
        if (laptop?.status !== "verified" || phone?.status !== "verified") {
            throw new Error("Expected verified summaries from both devices");
        }
        expect(laptop).toMatchObject({ deviceId: "laptop", publication: 1 });
        expect(laptop.evidence).toEqual({
            databaseId: prepared.databaseId,
            through: prepared.through,
            lastAppliedGC: null,
            anchors: [{ id: file._id, rev: shared.rev }],
        });
        expect(phone).toMatchObject({ deviceId: "phone", publication: 1 });
        expect(phone.evidence).toEqual(phoneEvidence);

        // Both devices previously witnessed these agreements. The laptop still works from the shared revision.
        const agreements = { latest: shared.rev, previous: base.rev };
        const participants: ChunkCandidateParticipant[] = [laptop, phone].map(({ deviceId, evidence }) => ({
            id: deviceId,
            evidence: {
                coverage: { status: "complete" },
                files: evidence.anchors.map(({ id, rev, chunkIds }) => ({
                    id,
                    anchor: rev,
                    agreements,
                    ...(chunkIds === undefined ? {} : { revisions: [{ revision: rev, chunkIds }] }),
                })),
            },
        }));
        const source = createLocalDiagnosticSource(db);
        expect(await inspectChunkCandidates({ source, participants })).toMatchObject({
            status: "complete",
            protected: ["h:base", "h:shared", "h:tip"],
            candidates: ["h:orphan"],
            held: [],
        });

        await db.compact();
        await expect(db.get(file._id, { rev: shared.rev })).rejects.toMatchObject({ status: 404 });
        const result = await inspectChunkCandidates({ source, participants });
        expect(result).toMatchObject({
            status: "partial",
            protected: ["h:tip"],
            candidates: [],
            held: ["h:base", "h:orphan", "h:shared"],
        });
        expect(result.issues).toEqual(
            expect.arrayContaining([
                { reason: "revision-unavailable", id: file._id, revision: base.rev },
                { reason: "revision-unavailable", id: file._id, revision: shared.rev },
            ])
        );
    });
});

describe("Coordinated GC readmission publication", () => {
    it("acknowledges a durable generation with Pins off using the owner's existing evidence", async () => {
        const { db, services, settings } = await setup();
        settings.gcHistoryPinMaxCount = 0;
        const { remote, resource, write, dispose } = setupSummaryRemote("laptop", ["laptop", "phone"]);
        const databaseId = await (db as PouchDB.Database & { id(): Promise<string> }).id();
        const scope = { databaseId, remoteId: remote.remoteId, deviceId: remote.deviceId, lastAppliedGC: 1 };
        const evidence = {
            databaseId,
            through: 42,
            lastAppliedGC: 0,
            anchors: [{ id: "existing.md", rev: "2-abc", chunkIds: ["h:retained"] }],
        };
        expect(await publishDeviceSyncSummary(remote, evidence)).toBeDefined();
        write.mockClear();
        remote.readAppliedGC = vi.fn().mockResolvedValueOnce(0).mockResolvedValue(1);
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await services.databaseEvents.onDatabaseHasReady();
        await services.replication.onCouchDBGcApplied(scope);
        expect(write).not.toHaveBeenCalled();
        await services.replication.onCouchDBGcApplied(scope);
        expect(write.mock.calls[0]?.[1]).toMatchObject({ ...evidence, lastAppliedGC: 1 });
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(3));
        const connections = services.replicator.createRemoteResource.mock.calls.length;
        await services.replication.onCouchDBGcApplied(scope);
        expect(services.replicator.createRemoteResource).toHaveBeenCalledTimes(connections);
        expect(write).toHaveBeenCalledTimes(2);
    });

    it("publishes exact selected references for explicit readmission with the old opt-out", async () => {
        const config = new MemoryValueStore();
        await config.setValue("prepare-garbage-collection-in-background", "false");
        const { db, feature, services } = await setup("idb", config);
        const { remote, resource, write } = setupSummaryRemote();
        const { deviceId, remoteId } = remote;
        const databaseId = await (db as PouchDB.Database & { id(): Promise<string> }).id();
        const { id, rev } = await db.put({ _id: "f:note.md", type: "plain", children: ["h:needed"] });
        await createFileReflectionProvenance(services.keyValueDB).set("note.md" as FilePathWithPrefix, {
            revision: rev,
        });
        const changes = vi.spyOn(db, "changes");
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await services.databaseEvents.onDatabaseHasReady();

        const scope = { databaseId, remoteId, deviceId, lastAppliedGC: 9 };
        expect(await feature.publishForReadmission({ ...scope, databaseId: "another-database" })).toBeUndefined();
        await atPosition(feature, 1);
        expect(await feature.publishForReadmission(scope)).toMatchObject({ ...scope, publication: 1 });
        expect(write).toHaveBeenCalledOnce();
        expect(write.mock.lastCall?.[1]).toMatchObject({
            ...scope,
            through: 1,
            anchors: [{ id, rev, chunkIds: ["h:needed"] }],
        });
        expect(changes.mock.calls.filter(([options]) => options?.style === "all_docs")).toHaveLength(1);
        expect(services.replicator.createRemoteResource).toHaveBeenCalledOnce();
    });

    it("advances identical readmission evidence while ordinary exchange avoids redundant or unverified writes", async () => {
        const { db, feature, services } = await setup();
        const file = await db.put({ _id: "f:readmission.md", type: "plain", children: ["h:prepared"] });
        await createFileReflectionProvenance(services.keyValueDB).set("readmission.md" as FilePathWithPrefix, {
            revision: file.rev,
        });
        const deviceIds = ["laptop", "phone"];
        const { remote, resource, write, dispose } = setupSummaryRemote("laptop", deviceIds);
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await services.databaseEvents.onDatabaseHasReady();
        const { databaseId } = await atPosition(feature, 1);
        const { remoteId, deviceId } = remote;
        const scope = { databaseId, remoteId, deviceId, lastAppliedGC: 9 };

        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2));
        expect(write).toHaveBeenCalledOnce();
        expect((write.mock.calls[0][1] as DeviceSyncSummaryEvidence).anchors).toEqual([{ id: file.id, rev: file.rev }]);

        deviceIds.shift();
        const first = await feature.publishForReadmission(scope);
        const second = await feature.publishForReadmission(scope);
        expect(first).toMatchObject({ ...scope, publication: 2, fingerprint: expect.any(String) });
        expect(second).toEqual({ ...first, publication: 3 });
        expect(write).toHaveBeenCalledTimes(3);
        expect(deviceIds).toEqual(["phone"]);
        expect((write.mock.lastCall?.[1] as DeviceSyncSummaryEvidence).anchors).toEqual([
            { id: file.id, rev: file.rev, chunkIds: ["h:prepared"] },
        ]);

        deviceIds.unshift(deviceId);
        await services.replication.onCheckReplicationReady(false);
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(5));
        expect(write).toHaveBeenCalledTimes(3);
        expect(write.mock.lastCall?.[1]).toMatchObject({ lastAppliedGC: 9, publication: 3 });
    });

    it("requires prepared observations and the requested database, remote, device, and applied generation", async () => {
        const { db, feature, services } = await setup();
        const { remote, resource, write } = setupSummaryRemote();
        const { remoteId, deviceId } = remote;
        const scope = { databaseId: "another-database", remoteId, deviceId, lastAppliedGC: 9 };
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        expect(await feature.publishForReadmission(scope)).toBeUndefined();
        const currentId = await (db as PouchDB.Database & { id(): Promise<string> }).id();
        await services.databaseEvents.onDatabaseHasReady();
        expect(await feature.publishForReadmission({ ...scope, databaseId: currentId })).toBeUndefined();
        const { databaseId } = await atPosition(feature, 0);
        expect(await feature.publishForReadmission(scope)).toBeUndefined();
        expect(await feature.publishForReadmission({ ...scope, databaseId, lastAppliedGC: NaN })).toBeUndefined();
        expect(services.replicator.createRemoteResource).not.toHaveBeenCalled();

        expect(await feature.publishForReadmission({ ...scope, databaseId, remoteId: "other-remote" })).toBeUndefined();
        expect(await feature.publishForReadmission({ ...scope, databaseId, deviceId: "phone" })).toBeUndefined();
        expect(write).not.toHaveBeenCalled();
    });

    it("returns no receipt when the acknowledged PUT reads back the old Head", async () => {
        const { feature, services } = await setup();
        const { remote, resource, write } = setupSummaryRemote();
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await services.databaseEvents.onDatabaseHasReady();
        const { databaseId } = await atPosition(feature, 0);
        const { remoteId, deviceId } = remote;
        const scope = { databaseId, remoteId, deviceId, lastAppliedGC: 9 };
        expect(await feature.publishForReadmission(scope)).toMatchObject({ publication: 1 });
        write.mockImplementationOnce(async () => {});
        expect(await feature.publishForReadmission(scope)).toBeUndefined();
        expect(write).toHaveBeenCalledTimes(2);
        expect(await feature.publishForReadmission(scope)).toMatchObject({ publication: 2 });
    });

    it("serialises a requested publication behind a pending ordinary PUT", async () => {
        const { feature, services } = await setup();
        const { remote, resource, write, dispose } = setupSummaryRemote();
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await services.databaseEvents.onDatabaseHasReady();
        const { databaseId } = await atPosition(feature, 0);
        const { deviceId, remoteId } = remote;
        const entered = promiseWithResolvers<void>();
        const release = promiseWithResolvers<void>();
        const prepare = remote.store.prepare.bind(remote.store);
        vi.spyOn(remote.store, "prepare").mockImplementationOnce(async (...args) => {
            entered.resolve();
            await release.promise;
            return await prepare(...args);
        });
        await services.replication.onCheckReplicationReady(false);
        await entered.promise;
        const publishing = feature.publishForReadmission({ databaseId, remoteId, deviceId, lastAppliedGC: 9 });
        try {
            await Promise.resolve();
            expect(services.replicator.createRemoteResource).toHaveBeenCalledOnce();
            expect(write).not.toHaveBeenCalled();
        } finally {
            release.resolve();
        }
        expect(await publishing).toMatchObject({ publication: 2 });
        expect(dispose).toHaveBeenCalledTimes(2);
        expect(write.mock.calls.map(([, payload]) => payload)).toMatchObject([
            { lastAppliedGC: null, publication: 1 },
            { lastAppliedGC: 9, publication: 2 },
        ]);
    });

    it("drops a prepared management PUT when its observation session is suspended", async () => {
        const { feature, services } = await setup();
        const { remote, resource, write, dispose } = setupSummaryRemote();
        services.replicator.createRemoteResource.mockResolvedValue(resource);
        await services.databaseEvents.onDatabaseHasReady();
        const { databaseId } = await atPosition(feature, 0);
        const { deviceId, remoteId } = remote;
        const entered = promiseWithResolvers<void>();
        const release = promiseWithResolvers<void>();
        const prepare = remote.store.prepare.bind(remote.store);
        vi.spyOn(remote.store, "prepare").mockImplementationOnce(async (...args) => {
            entered.resolve();
            await release.promise;
            return await prepare(...args);
        });

        const publishing = feature.publishForReadmission({ databaseId, remoteId, deviceId, lastAppliedGC: 9 });
        try {
            await entered.promise;
            await services.appLifecycle.onSuspending();
        } finally {
            release.resolve();
        }
        expect(await publishing).toBeUndefined();
        expect(dispose).toHaveBeenCalledOnce();
        expect(write).not.toHaveBeenCalled();
    });

    it("excludes a peer's old Head when a verified admission floor is supplied", async () => {
        const returning = await setup();
        const observer = await setup();
        const { remote, resource } = setupSummaryRemote("laptop", ["laptop", "phone"]);
        const { deviceId, remoteId } = remote;
        const peerDispose = vi.fn(async () => {});
        returning.services.replicator.createRemoteResource.mockResolvedValue(resource);
        observer.services.replicator.createRemoteResource.mockResolvedValue({
            withSession: (use) => use({ ...remote, deviceId: "phone" }),
            dispose: peerDispose,
        });
        const path = "note.md" as FilePathWithPrefix;
        const file = { _id: "f:note.md", type: "plain", path };
        const old = await observer.db.put({ ...file, children: ["h:old"] });
        const fresh = await observer.db.put({ ...file, _rev: old.rev, children: ["h:fresh"] });
        await observer.db.replicate.to(returning.db);
        const returningProvenance = createFileReflectionProvenance(returning.services.keyValueDB);
        const observerProvenance = createFileReflectionProvenance(observer.services.keyValueDB);
        await returningProvenance.set(path, { revision: old.rev });
        await observerProvenance.set(path, { revision: old.rev });
        await returning.services.databaseEvents.onDatabaseHasReady();
        await observer.services.databaseEvents.onDatabaseHasReady();
        const { databaseId } = await atPosition(returning.feature, Number((await returning.db.info()).update_seq));
        await atPosition(observer.feature, Number((await observer.db.info()).update_seq));
        const scope = { databaseId, remoteId, deviceId, lastAppliedGC: 9 };
        async function observe(count: number) {
            await observer.services.replication.onCheckReplicationReady(false);
            await vi.waitFor(() => expect(peerDispose).toHaveBeenCalledTimes(count));
        }

        expect(await returning.feature.publishForReadmission(scope)).toMatchObject({ publication: 1 });
        await observe(1);
        expect(await observer.feature.getObservedSummaries()?.readAgreementPoints?.(file._id)).toEqual({
            latest: old.rev,
        });
        await returningProvenance.set(path, { revision: fresh.rev });
        const admitted = await returning.feature.publishForReadmission(scope);
        expect(admitted).toMatchObject({ publication: 2 });
        const findReturning = (floor?: typeof admitted) =>
            observer.feature.getObservedSummaries(floor)?.participants.find((report) => report.deviceId === deviceId);
        expect(findReturning()).toMatchObject({ status: "verified", publication: 1 });
        expect(findReturning(admitted)).toEqual({ deviceId, status: "unknown" });
        expect(observer.feature.getObservedSummaries(admitted)?.readAgreementPoints).toBeUndefined();

        await observe(2);
        expect(findReturning(admitted)).toMatchObject({ status: "verified", publication: 2 });
        expect(await observer.feature.getObservedSummaries(admitted)?.readAgreementPoints?.(file._id)).toBeUndefined();
        expect(await returning.feature.publishForReadmission(scope)).toMatchObject({ publication: 3 });
        await observerProvenance.set(path, { revision: fresh.rev });
        await observe(3);
        expect(findReturning(admitted)).toMatchObject({ status: "verified", publication: 3 });
        expect(await observer.feature.getObservedSummaries(admitted)?.readAgreementPoints?.(file._id)).toEqual({
            latest: fresh.rev,
        });
        expect(await observer.feature.getObservedSummaries()?.readAgreementPoints?.(file._id)).toEqual({
            latest: fresh.rev,
            previous: old.rev,
        });
    });
});
