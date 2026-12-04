import "fake-indexeddb/auto";
import { PouchDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/pouchdb-browser";
import type { DocumentID, EntryDoc, FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
    createLocalDiagnosticSource,
    DiagnosticReadError,
    type DiagnosticDatabaseSource,
} from "@vrtmrz/livesync-commonlib/diagnostics";
import {
    publishDeviceAgreementReport,
    publishDeviceSyncSummary,
    type DeviceAgreementAuthority,
    type DeviceAgreementFile,
    type DeviceAgreementMember,
    type DeviceSyncSummaryFingerprint,
    type DeviceSyncSummarySession,
    type DeviceSyncSummaryStore,
} from "@vrtmrz/livesync-commonlib/replication";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    inspectAgreementReports,
    type AgreementReportInspectionOptions,
    type AgreementReportInspectionScope,
} from "./inspectAgreementReports";

const roster = ["A", "B", "C", "D"];
const current = "6-tip";
const fileId = "f:asymmetric.md";
const branch = ["root", "A", "discarded", "B", "shared", "tip"];
const previous = ["2-A", "4-B", "5-shared", "5-shared"];
const childIds = [[], ["h:x"], ["h:discarded"], ["h:y"], [], []];
const liveChunks = ["h:discarded", "h:orphan", "h:peer-only", "h:x", "h:y"];
const anotherFile = { id: "f:peer-only.md", revisions: [{ revision: "1-peer", chunkIds: ["h:peer-only"] }] };

function metadataRevision(id: string, path: string, hashes: string[], children: string[]) {
    return {
        _id: id as DocumentID,
        _rev: `${hashes.length}-${hashes[hashes.length - 1]}`,
        _revisions: { start: hashes.length, ids: [...hashes].reverse() },
        path: path as FilePathWithPrefix,
        type: "plain" as const,
        ctime: 0,
        mtime: 0,
        size: 0,
        eden: {},
        children,
    };
}

function prepareTransport() {
    type Stored = Awaited<ReturnType<DeviceSyncSummaryStore["read"]>>;
    const documents = new Map<string, NonNullable<Stored>>();
    const write = vi.fn();
    let sequence = 0;
    const store: DeviceSyncSummaryStore = {
        async read(id) {
            return structuredClone(documents.get(id));
        },
        async prepare(id, payload, rev) {
            return {
                bytes: new TextEncoder().encode(JSON.stringify(payload)).byteLength,
                async write() {
                    if (documents.get(id)?.rev !== rev) {
                        throw new Error("Revision conflict");
                    }
                    documents.set(id, { payload: structuredClone(payload), rev: `0-${++sequence}` });
                    write();
                },
            };
        },
        async remove(id, rev) {
            if (documents.get(id)?.rev !== rev) {
                throw new Error("Revision conflict");
            }
            documents.delete(id);
            write();
        },
    };
    return { documents, store, write };
}

describe("read-only agreement report inspection", () => {
    let db: PouchDB.Database<EntryDoc>;
    let source: DiagnosticDatabaseSource;

    beforeEach(async () => {
        db = new PouchDB<EntryDoc>(crypto.randomUUID(), { adapter: "idb" });
        await db.bulkDocs(
            branch.map((_, index) =>
                metadataRevision(fileId, "asymmetric.md", branch.slice(0, index + 1), childIds[index])
            ),
            { new_edits: false }
        );
        await db.bulkDocs(liveChunks.map((id) => ({ _id: id as DocumentID, type: "leaf" as const, data: id })));
        source = createLocalDiagnosticSource(db);
    });

    afterEach(async () => {
        await db.destroy();
    });

    async function fixture() {
        const { documents, store, write } = prepareTransport();
        let deviceIds: readonly string[] = roster;
        let controlRevision: string | null = null;
        let members: readonly DeviceAgreementMember[] = roster.map((deviceId) => ({
            deviceId,
            databaseId: `${deviceId}-db`,
        }));
        const authority = vi.fn(
            async (): Promise<DeviceAgreementAuthority> =>
                controlRevision === null
                    ? { revision: controlRevision, deviceIds }
                    : { revision: controlRevision, deviceIds, members }
        );
        const receipts = new Map<string, DeviceSyncSummaryFingerprint>();
        const session = (deviceId: string): DeviceSyncSummarySession => ({
            remoteId: "remote",
            deviceId,
            deviceIds,
            store,
            readAgreementAuthority: authority,
        });
        const pending = vi.fn<NonNullable<AgreementReportInspectionOptions["readPendingReferences"]>>(
            async (scope: AgreementReportInspectionScope) =>
                scope.deviceIds.map((deviceId) => ({ deviceId, chunkIds: [], coverage: "complete" as const }))
        );
        const membership = vi.fn(async () => members);
        const sessions = vi.fn();
        const withSession: AgreementReportInspectionOptions["withSession"] = async (use) => {
            sessions();
            return await use(session("A"));
        };
        async function publishHead(deviceId: string, through = 10, lastAppliedGC: number | null = null) {
            const receipt = await publishDeviceSyncSummary(
                session(deviceId),
                { databaseId: `${deviceId}-db`, anchors: [{ id: fileId, rev: current }], through, lastAppliedGC },
                receipts.get(deviceId)
            );
            if (!receipt) {
                throw new Error(`Missing Head for ${deviceId}`);
            }
            receipts.set(deviceId, receipt);
            return receipt;
        }
        async function publishReport(deviceId: string, files?: readonly DeviceAgreementFile[]) {
            const index = roster.indexOf(deviceId);
            expect(
                await publishDeviceAgreementReport(session(deviceId), {
                    owner: receipts.get(deviceId)!,
                    members,
                    coverage: "complete",
                    files: files ?? [
                        { id: fileId, agreements: { latest: current, previous: previous[index] } },
                        ...(deviceId === "A" ? [anotherFile] : []),
                    ],
                })
            ).toBe(true);
        }
        for (const deviceId of roster) {
            await publishHead(deviceId);
            await publishReport(deviceId);
        }
        write.mockClear();
        const inspect = (overrides?: Partial<AgreementReportInspectionOptions>) =>
            inspectAgreementReports({ source, withSession, readPendingReferences: pending, ...overrides });
        return {
            authority,
            documents,
            inspect,
            membership,
            pending,
            publishHead,
            publishReport,
            receipts,
            sessions,
            write,
            setRoster(next: readonly string[]) {
                deviceIds = next;
            },
            setMembers(next: readonly DeviceAgreementMember[]) {
                members = next;
            },
            setControlRevision(next: string) {
                controlRevision = next;
            },
        };
    }

    it("joins four actual owner editions and preserves reported files absent from every Head", async () => {
        const remote = await fixture();
        const start = await source.info();
        const readPreviousSummaries = vi.fn(async (_session: DeviceSyncSummarySession) => undefined);
        const result = await remote.inspect({ readPreviousSummaries });
        expect(result).toMatchObject({
            status: "complete",
            protected: ["h:peer-only", "h:x", "h:y"],
            candidates: ["h:discarded", "h:orphan"],
            held: [],
        });
        expect(result).not.toHaveProperty("planned");
        expect(remote.sessions).toHaveBeenCalledTimes(2);
        expect(readPreviousSummaries).toHaveBeenCalledTimes(2);
        expect(readPreviousSummaries).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                deviceId: "A",
                remoteId: "remote",
            })
        );
        expect(remote.pending.mock.calls[0][0]).toEqual(remote.pending.mock.calls[1][0]);
        expect(remote.pending.mock.calls[0][0].controlRevision).toBeNull();
        expect(remote.pending.mock.calls[0][0].owners.map(({ deviceId }) => deviceId)).toEqual(roster);
        expect(remote.write).not.toHaveBeenCalled();
        expect(await source.info()).toEqual(start);
    });

    it("keeps both merge bases of three live leaves after an overlapping History Pin is cleared", async () => {
        const remote = await fixture();
        const id = "conflicted.md";
        const paths = [
            ["base"],
            ["base", "left"],
            ["base", "near"],
            ["base", "near", "right"],
            ["base", "near", "third"],
        ];
        const revisions = paths.map((hashes) => metadataRevision(id, id, hashes, [`h:${hashes[hashes.length - 1]}`]));
        await db.bulkDocs(revisions, { new_edits: false });
        const branchChunks = revisions.map(({ children }) => children[0]);
        await db.bulkDocs(
            branchChunks.map((chunk) => ({ _id: chunk as DocumentID, type: "leaf" as const, data: chunk }))
        );

        const pin = {
            sequence: 1,
            capturedAt: 1,
            anchors: [{ id: "old.md", rev: "1-snapshot", chunkIds: ["h:near", "h:discarded"] }],
        };
        const withPin = await remote.inspect({ readHistoryPins: async () => [pin] });
        expect(withPin.protected).toEqual(expect.arrayContaining([...branchChunks, "h:discarded"]));
        expect(withPin.candidates).toEqual(["h:orphan"]);

        const cleared = await remote.inspect({ readHistoryPins: async () => [] });
        expect(cleared.protected).toEqual(expect.arrayContaining(branchChunks));
        expect(cleared.candidates).toEqual(["h:discarded", "h:orphan"]);
        expect(remote.write).not.toHaveBeenCalled();
    });

    it("keeps recoverable candidate projections separate from incomplete pending diagnostics", async () => {
        const remote = await fixture();
        remote.pending.mockImplementation(async (scope) =>
            scope.deviceIds.map((deviceId) => ({
                deviceId,
                chunkIds: [],
                coverage: deviceId === "A" ? ("partial" as const) : ("complete" as const),
                ...(deviceId === "A" && { localObservation: "complete" as const }),
            }))
        );

        const result = await remote.inspect({ plannedCollection: true });
        expect(result).toMatchObject({
            status: "partial",
            protected: ["h:peer-only", "h:x", "h:y"],
            candidates: [],
            held: ["h:discarded", "h:orphan"],
            planned: {
                historyComplete: true,
                pendingComplete: false,
                localObservationComplete: true,
                stable: true,
                projectableCandidateIds: ["h:discarded", "h:orphan"],
            },
        });
        const readHistoryPins = vi.fn(async () => [
            { sequence: 1, capturedAt: 1, anchors: [{ id: fileId, rev: "2-draft", chunkIds: ["h:discarded"] }] },
        ]);
        const withPin = await remote.inspect({ plannedCollection: true, readHistoryPins });
        expect(withPin).toMatchObject({
            status: "partial",
            protected: ["h:discarded", "h:peer-only", "h:x", "h:y"],
            held: ["h:orphan"],
            planned: { pendingComplete: false, projectableCandidateIds: ["h:orphan"] },
        });
        expect(readHistoryPins).toHaveBeenCalledOnce();
        expect(remote.write).not.toHaveBeenCalled();
        expect(
            await remote.inspect({
                plannedCollection: true,
                readHistoryPins: async () => {
                    throw new Error("Pin unavailable");
                },
            })
        ).toEqual(result);
    });

    it("keeps earlier verified receipts as the lower bound for current Heads", async () => {
        const remote = await fixture();
        const prior = remote.receipts.get("A")!;
        const readPreviousSummaries = vi.fn(async () => ({ A: { ...prior, publication: prior.publication + 1 } }));
        expect(await remote.inspect({ readPreviousSummaries })).toMatchObject({
            status: "partial",
            protected: ["h:discarded", "h:peer-only", "h:x", "h:y"],
            candidates: [],
            held: ["h:orphan"],
        });
    });

    it("holds candidates when the prior receipt lookup fails on recheck", async () => {
        const remote = await fixture();
        const readPreviousSummaries = vi
            .fn(async () => undefined)
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(new Error("Prior receipt lookup failed"));
        expect(await remote.inspect({ readPreviousSummaries })).toMatchObject({
            status: "partial",
            protected: ["h:peer-only", "h:x", "h:y"],
            candidates: [],
            held: ["h:discarded", "h:orphan"],
        });
    });

    it("keeps missing reports and stale owner bindings partial while preserving verified positives", async () => {
        const remote = await fixture();
        for (const [id, { payload }] of remote.documents) {
            const { kind, deviceId } = payload as { kind: string; deviceId: string };
            if ((kind === "agreement-report" && deviceId === "C") || (kind === "head" && deviceId === "D")) {
                remote.documents.delete(id);
            }
        }
        await remote.publishHead("A", 11);
        const result = await remote.inspect();
        expect(result).toMatchObject({
            status: "partial",
            protected: ["h:discarded", "h:peer-only", "h:x", "h:y"],
            candidates: [],
            held: ["h:orphan"],
        });
        expect(result.issues).toEqual(
            expect.arrayContaining([
                { reason: "participant-coverage", participant: "A", scope: "all" },
                { reason: "participant-coverage", participant: "C", scope: "all" },
                { reason: "participant-coverage", participant: "D", scope: "all" },
            ])
        );
    });

    it("checks all physical database identities in each report against the verified Heads", async () => {
        const remote = await fixture();
        const members = await remote.membership();
        remote.setMembers(
            members.map((member) => (member.deviceId === "B" ? { ...member, databaseId: "old-B-db" } : member))
        );
        await remote.publishReport("A");
        remote.setMembers(members);
        expect(await remote.inspect()).toMatchObject({
            status: "partial",
            protected: ["h:discarded", "h:peer-only", "h:x", "h:y"],
            candidates: [],
            held: ["h:orphan"],
            issues: [{ reason: "participant-coverage", participant: "A", scope: "all" }],
        });
    });

    it("holds remaining candidates when the remote agreement authority cannot be read", async () => {
        const remote = await fixture();
        remote.authority.mockRejectedValue(new Error("Control read failed"));
        expect(await remote.inspect()).toMatchObject({
            status: "partial",
            protected: ["h:discarded", "h:peer-only", "h:x", "h:y"],
            candidates: [],
            held: ["h:orphan"],
        });
        expect(remote.authority).toHaveBeenCalledTimes(2);
    });

    it("rejects a Head's GC acknowledgement without a control document", async () => {
        const remote = await fixture();
        await remote.publishHead("B", 11, 9);
        await remote.publishReport("B");
        expect(await remote.inspect()).toMatchObject({
            status: "partial",
            protected: ["h:discarded", "h:peer-only", "h:x", "h:y"],
            candidates: [],
            held: ["h:orphan"],
        });
    });

    it("holds candidates when the control revision advances with the same membership", async () => {
        const remote = await fixture();
        remote.setControlRevision("1-first");
        const changingSource: DiagnosticDatabaseSource = {
            ...source,
            async *enumerateLeaves() {
                yield* source.enumerateLeaves!();
                remote.setControlRevision("2-next");
            },
        };
        expect(await remote.inspect({ source: changingSource })).toMatchObject({
            status: "partial",
            protected: ["h:peer-only", "h:x", "h:y"],
            candidates: [],
            held: ["h:discarded", "h:orphan"],
        });
        expect(remote.authority).toHaveBeenCalledTimes(2);
    });

    it.each(["owner Head", "owner report", "Milestone", "control floor", "pending references"] as const)(
        "holds apparent candidates when %s changes during inspection",
        async (change) => {
            const remote = await fixture();
            remote.setControlRevision("1-initial");
            const changingSource: DiagnosticDatabaseSource = {
                ...source,
                async *enumerateLeaves() {
                    yield* source.enumerateLeaves!();
                    if (change === "owner Head") {
                        await remote.publishHead("A", 11);
                    } else if (change === "owner report") {
                        await remote.publishReport("B", [{ id: fileId, agreements: { latest: current } }]);
                    } else if (change === "Milestone") {
                        remote.setRoster([...roster, "E"]);
                    } else if (change === "control floor") {
                        const members = await remote.membership();
                        const head = remote.receipts.get("B")!;
                        remote.setMembers(
                            members.map((member) =>
                                member.deviceId === "B"
                                    ? {
                                          ...member,
                                          floor: {
                                              publication: head.publication,
                                              fingerprint: head.fingerprint,
                                              lastAppliedGC: 0,
                                          },
                                      }
                                    : member
                            )
                        );
                    } else {
                        remote.pending.mockResolvedValueOnce(
                            roster.map((deviceId) => ({
                                deviceId,
                                chunkIds: deviceId === "C" ? ["h:orphan"] : [],
                                coverage: "complete" as const,
                            }))
                        );
                    }
                },
            };
            const result = await remote.inspect({ source: changingSource });
            expect(result).toMatchObject({
                status: "partial",
                protected:
                    change === "pending references"
                        ? ["h:orphan", "h:peer-only", "h:x", "h:y"]
                        : ["h:peer-only", "h:x", "h:y"],
                candidates: [],
                held: change === "pending references" ? ["h:discarded"] : ["h:discarded", "h:orphan"],
            });
            expect(remote.sessions).toHaveBeenCalledTimes(2);
        }
    );

    it("requires independent evidence of pending references from every enrolled device", async () => {
        const remote = await fixture();
        const result = await remote.inspect({
            readPendingReferences: async () => [{ deviceId: "A", coverage: "partial", chunkIds: ["h:orphan"] }],
        });
        expect(result).toMatchObject({
            status: "partial",
            protected: ["h:orphan", "h:peer-only", "h:x", "h:y"],
            candidates: [],
            held: ["h:discarded"],
        });
        expect(await remote.inspect({ readPendingReferences: undefined })).toMatchObject({
            status: "partial",
            protected: ["h:peer-only", "h:x", "h:y"],
            candidates: [],
            held: ["h:discarded", "h:orphan"],
        });
    });

    it("resolves earlier protection after a floor change without reusing it as an agreement", async () => {
        const remote = await fixture();
        const readmission = await remote.publishHead("B", 11, 9);
        remote.setControlRevision("1-readmission");
        const members = await remote.membership();
        remote.setMembers(
            members.map((member) =>
                member.deviceId === "B"
                    ? {
                          ...member,
                          floor: {
                              publication: readmission.publication,
                              fingerprint: readmission.fingerprint,
                              lastAppliedGC: 9,
                          },
                      }
                    : member
            )
        );
        const fresh = { latest: current, previous: "5-shared" };
        for (const deviceId of roster.slice(1)) {
            await remote.publishReport(deviceId, [{ id: fileId, agreements: fresh }]);
        }
        expect(await remote.inspect()).toMatchObject({
            status: "partial",
            protected: ["h:discarded", "h:peer-only", "h:x", "h:y"],
            candidates: [],
            held: ["h:orphan"],
        });

        async function publishA(chunkIds?: readonly string[]) {
            await remote.publishReport("A", [
                { id: fileId, agreements: fresh, revisions: [{ revision: "2-A", ...(chunkIds && { chunkIds }) }] },
                anotherFile,
            ]);
        }
        await publishA();
        expect(await remote.inspect()).toMatchObject({
            status: "complete",
            protected: ["h:peer-only", "h:x"],
            candidates: ["h:discarded", "h:orphan", "h:y"],
            held: [],
        });
        const withoutOldBody: DiagnosticDatabaseSource = {
            ...source,
            get(id, options) {
                if (id === fileId && options?.rev === "2-A") {
                    return Promise.reject(new DiagnosticReadError("revision-unavailable", true));
                }
                return source.get(id, options);
            },
        };
        expect(await remote.inspect({ source: withoutOldBody })).toMatchObject({
            status: "partial",
            protected: ["h:peer-only"],
            candidates: [],
            held: ["h:discarded", "h:orphan", "h:x", "h:y"],
            issues: [{ reason: "revision-unavailable", id: fileId, revision: "2-A" }],
        });
        const readMissingRevisionReferences = vi.fn(async () => ["h:x"]);
        expect(await remote.inspect({ source: withoutOldBody, readMissingRevisionReferences })).toMatchObject({
            status: "complete",
            protected: ["h:peer-only", "h:x"],
            candidates: ["h:discarded", "h:orphan", "h:y"],
            held: [],
        });
        expect(readMissingRevisionReferences).toHaveBeenCalledExactlyOnceWith(fileId, "2-A");
        await publishA(["h:x"]);
        expect(await remote.inspect({ source: withoutOldBody })).toMatchObject({
            status: "complete",
            protected: ["h:peer-only", "h:x"],
            candidates: ["h:discarded", "h:orphan", "h:y"],
            held: [],
        });
    });
});
