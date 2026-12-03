import { setup, atPosition, setupSummaryRemote } from "./test/feature.fixture";
import { PouchDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/pouchdb-browser";
import { describe, expect, it, vi } from "vitest";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import { MemoryValueStore } from "@vrtmrz/value-store";
import type { DeviceSyncSummaryEvidence } from "@vrtmrz/livesync-commonlib/replication";
import { publishDeviceSyncSummary } from "@vrtmrz/livesync-commonlib/replication";
import { type FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { createFileReflectionProvenance } from "@/serviceModules/FileReflectionProvenance";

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