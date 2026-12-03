import {
    setup,
    atPosition,
    setupSummaryRemote,
    type SummaryObservation,
    setupFourObserverFixture,
    verifiedSummary,
    inspectorParticipant,
} from "./test/feature.fixture";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import {
    createCouchDBDiagnosticSource,
    createLocalDiagnosticSource,
    DiagnosticReadError,
    inspectChunkCandidates,
    type ChunkCandidateParticipant,
} from "@vrtmrz/livesync-commonlib/diagnostics";
import type { DeviceSyncSummaryReadmissionEvidence } from "@vrtmrz/livesync-commonlib/replication";
import {
    publishDeviceSyncSummary,
    publishDeviceSyncSummaryForReadmission,
    readDeviceAgreementReports,
    readDeviceSyncSummaries,
} from "@vrtmrz/livesync-commonlib/replication";
import { REMOTE_COUCHDB, REMOTE_P2P, type FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { createFileReflectionProvenance } from "@/serviceModules/FileReflectionProvenance";
import { inspectAgreementReports } from "./inspectAgreementReports";
import { createManagementReview } from "./managementReview";

vi.mock("@vrtmrz/livesync-commonlib/diagnostics", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@vrtmrz/livesync-commonlib/diagnostics")>();
    return { ...actual, createCouchDBDiagnosticSource: vi.fn(actual.createCouchDBDiagnosticSource) };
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