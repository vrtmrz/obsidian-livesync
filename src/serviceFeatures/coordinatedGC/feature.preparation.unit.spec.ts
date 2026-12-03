import { setup, atPosition, blockNextWrite, setupSummaryRemote, collect } from "./test/feature.fixture";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { delay, promiseWithResolvers } from "octagonal-wheels/promises";
import { MemoryValueStore } from "@vrtmrz/value-store";
import type { DeviceSyncSummarySession } from "@vrtmrz/livesync-commonlib/replication";
import { readDeviceSyncSummaries } from "@vrtmrz/livesync-commonlib/replication";
import { REMOTE_COUCHDB, REMOTE_P2P, type FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { createFileReflectionProvenance } from "@/serviceModules/FileReflectionProvenance";
import { exchangeDeviceSyncSummaries } from "./deviceSyncSummaries";
import { openHistoryPins } from "./historyPins";
import { readHistoryPins } from "./historyPinTransport";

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