import PouchDB from "pouchdb-core";
import MemoryAdapter from "pouchdb-adapter-memory";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EntryTypes } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import type { ChunkCandidateResult } from "@vrtmrz/livesync-commonlib/diagnostics";
import type { DeviceAgreementMember, GcCollectionPlan, GcGenerationControl } from "@vrtmrz/livesync-commonlib/replication";
import type { AgreementReportInspectionResult, AgreementReportInspectionScope } from "./inspectAgreementReports";
import { sameOrderedIds } from "./agreementMembership";
import { reviewBlockers } from "./managementReview.blockers";
import {
    createManagementReview,
    hasTrustedCollectionProjection,
    readLocalLiveLeafReferences,
} from "./managementReview";
import {
    confirmedCandidateIntersection,
    hasAcceptableCollectionCoverage,
    matchesConfirmedGcSelection,
    matchesLockedCollectionPlan,
} from "./collectionRecheck";

PouchDB.plugin(MemoryAdapter);

const databases: PouchDB.Database[] = [];

function createDatabase() {
    const db = new PouchDB(`gc-management-review-${crypto.randomUUID()}`, { adapter: "memory" });
    databases.push(db);
    return db;
}

async function putRevision(db: PouchDB.Database, id: string, history: string[], body: Record<string, unknown>) {
    await db.bulkDocs(
        [
            {
                ...body,
                _id: id,
                _rev: `${history.length}-${history[0]}`,
                _revisions: { start: history.length, ids: history },
            },
        ],
        { new_edits: false }
    );
}

afterEach(async () => {
    for (const db of databases.splice(0)) {
        await db.destroy();
    }
});
const members: DeviceAgreementMember[] = [
    { deviceId: "A", databaseId: "db-A" },
    { deviceId: "B", databaseId: "db-B" },
];
const scope: AgreementReportInspectionScope = {
    remoteId: "remote-one",
    observerDeviceId: "A",
    controlRevision: "4-authority",
    control: { state: "open", completedGeneration: 1 } satisfies GcGenerationControl,
    membershipVerified: true,
    deviceIds: ["A", "B"],
    members,
    owners: [
        { deviceId: "A", databaseId: "db-A", publication: 1, fingerprint: "A-head" },
        { deviceId: "B", databaseId: "db-B", publication: 1, fingerprint: "B-head" },
    ],
};

function result(pendingComplete: boolean): AgreementReportInspectionResult {
    const diagnostics: ChunkCandidateResult = {
        status: pendingComplete ? "complete" : "partial",
        protected: ["keep"],
        candidates: pendingComplete ? ["potential"] : [],
        held: pendingComplete ? [] : ["potential", "unknown"],
        coverage: {
            enumerationComplete: true,
            documentsInspected: 3,
            documentsRetainingAllAvailableHistory: 1,
            changedDuringRun: false,
        },
        issues: pendingComplete ? [] : [{ reason: "participant-coverage", scope: "all" }],
    };
    return {
        ...diagnostics,
        planned: {
            scope,
            participants: ["A", "B"].map((deviceId) => ({
                deviceId,
                historyCoverage: "complete",
                pendingCoverage: pendingComplete ? "complete" : "partial",
                pendingChunkIds: [],
                localObservation: deviceId === "A" ? "complete" : undefined,
                lastAppliedGC: 1,
            })),
            historyComplete: true,
            pendingComplete,
            localObservationComplete: true,
            stable: true,
            projectableCandidateIds: ["potential"],
            changedParticipants: [],
        },
    };
}

describe("coordinated GC management preview", () => {
    it("combines retention concerns while preserving the full count and the bounded Chunk sample", () => {
        const inspection = result(false);
        const planned = inspection.planned!;
        const participants = new Map(planned.participants.map((peer) => [peer.deviceId, peer]));
        const held = Array.from({ length: 103 }, (_, index) => `h:${102 - index}`);
        const diagnostics = { ...inspection, held };
        const single = reviewBlockers(planned, diagnostics, participants, []);
        expect(single).toEqual([
            {
                code: "retention-unknown",
                participantIds: ["A", "B"],
                chunkIds: held.slice(0, 100).sort(),
                count: 103,
                scope: "all",
            },
        ]);
        const merged = reviewBlockers(
            { ...planned, changedParticipants: [undefined, "C"] },
            diagnostics,
            participants,
            []
        );
        expect(merged).toEqual([
            {
                code: "retention-unknown",
                participantIds: ["A", "B", "C"],
                chunkIds: [...held].sort().slice(0, 100),
                count: 103,
                scope: "all",
            },
        ]);
    });

    it("observes supported internal Metadata namespaces and every live conflict leaf without reading Chunk bodies", async () => {
        const db = createDatabase();
        await putRevision(db, "i:f:internal.md", ["root"], {
            type: EntryTypes.INTERNAL_FILE,
            children: ["h:root"],
        });
        await putRevision(db, "i:f:internal.md", ["losing", "root"], {
            type: EntryTypes.INTERNAL_FILE,
            children: ["h:losing"],
        });
        await putRevision(db, "i:f:internal.md", ["winning", "root"], {
            type: EntryTypes.INTERNAL_FILE,
            children: ["h:winning"],
        });
        await putRevision(db, "i:f:internal.md", ["removed", "root"], {
            type: EntryTypes.INTERNAL_FILE,
            children: ["h:removed"],
            _deleted: true,
        });
        await putRevision(db, "ix:customisation.json", ["custom"], {
            type: EntryTypes.INTERNAL_FILE,
            children: ["h:customisation"],
        });
        await putRevision(db, "h:body", ["chunk"], { type: EntryTypes.CHUNK, data: "body" });
        const get = vi.spyOn(db, "get");
        const owner = {
            readFromDatabase: <T>(read: (database: PouchDB.Database) => T | PromiseLike<T>) => read(db),
        } as unknown as LiveSyncLocalDB;

        const observed = await readLocalLiveLeafReferences(owner, scope, () => {});

        expect(observed).toMatchObject({
            deviceId: "A",
            chunkIds: ["h:customisation", "h:losing", "h:removed", "h:winning"],
            coverage: "partial",
            localObservation: "complete",
        });
        expect(get.mock.calls.map(([id]) => id)).not.toContain("h:body");
    });

    it("preserves known local positives but marks an unsupported Metadata leaf incomplete", async () => {
        const db = createDatabase();
        await putRevision(db, "f:known.md", ["known"], {
            type: EntryTypes.NOTE_PLAIN,
            children: ["h:known"],
        });
        await putRevision(db, "f:unknown.md", ["unknown"], { type: "unsupported-metadata" });
        const owner = {
            readFromDatabase: <T>(read: (database: PouchDB.Database) => T | PromiseLike<T>) => read(db),
        } as unknown as LiveSyncLocalDB;

        const observed = await readLocalLiveLeafReferences(owner, scope, () => {});

        expect(observed).toMatchObject({
            chunkIds: ["h:known"],
            coverage: "partial",
            localObservation: "partial",
        });
    });

    it("shows the bounded provisional projection while keeping remote pending coverage visible", () => {
        const review = createManagementReview(result(false), "db-A", [{ id: "potential", rev: "2-source" }], []);

        expect(review).toMatchObject({
            kind: "provisional",
            candidates: [{ id: "potential", rev: "2-source" }],
            candidateCount: 1,
            counts: { live: 3, protected: 1, candidate: 1, held: 1 },
            blockers: [{ code: "retention-unknown", participantIds: ["A", "B"], count: 2 }],
        });
    });

    it("marks only fully covered, stable candidates ready for confirmation", () => {
        const review = createManagementReview(result(true), "db-A", [{ id: "potential", rev: "2-source" }], []);

        expect(review).toMatchObject({
            kind: "ready",
            candidates: [{ id: "potential", rev: "2-source" }],
            candidateCount: 1,
            counts: { live: 2, protected: 1, candidate: 1, held: 0 },
            blockers: [],
        });
    });

    it.each([
        ["first-time remote", null],
        ["existing roster without GC control", "5-authority"],
    ] as const)("does not project candidates for a %s with verified membership", (_name, controlRevision) => {
        const base = result(true);
        const preGcScope: AgreementReportInspectionScope = {
            ...scope,
            controlRevision,
            control: undefined,
            membershipVerified: true,
        };
        const inspection: AgreementReportInspectionResult = {
            ...base,
            planned: { ...base.planned!, scope: preGcScope },
        };

        expect(hasTrustedCollectionProjection(inspection.planned)).toBe(false);
        const review = createManagementReview(inspection, "db-A", [{ id: "potential", rev: "2-source" }], []);
        expect(review.kind).toBe("blocked");
        expect(review.candidates).toEqual([]);
        expect(review.candidateCount).toBe(0);
        expect(review.blockers).toContainEqual(expect.objectContaining({ code: "gc-not-enabled" }));
    });

    it("does not offer an enablement-shaped projection when authority was unavailable", () => {
        const base = result(true);
        const unavailableAuthorityScope: AgreementReportInspectionScope = {
            ...scope,
            controlRevision: undefined,
            control: undefined,
            membershipVerified: true,
        };
        const inspection: AgreementReportInspectionResult = {
            ...base,
            planned: { ...base.planned!, scope: unavailableAuthorityScope },
        };

        expect(hasTrustedCollectionProjection(inspection.planned)).toBe(false);
        const review = createManagementReview(inspection, "db-A", [{ id: "potential", rev: "2-source" }], []);
        expect(review.kind).toBe("blocked");
        expect(review.candidates).toEqual([]);
        expect(review.blockers).toContainEqual(expect.objectContaining({ code: "source-unavailable" }));
        expect(review.blockers).not.toContainEqual(expect.objectContaining({ code: "gc-not-enabled" }));
    });

    it("names participants who have not acknowledged the last completed generation", () => {
        const base = result(true);
        const inspection: AgreementReportInspectionResult = {
            ...base,
            planned: {
                ...base.planned!,
                participants: base.planned!.participants.map((participant) => ({
                    ...participant,
                    ...(participant.deviceId === "B" && { lastAppliedGC: 0 }),
                })),
            },
        };
        const review = createManagementReview(inspection, "db-A", [{ id: "potential", rev: "2-source" }], []);

        expect(review.kind).toBe("blocked");
        expect(review.blockers).toContainEqual(
            expect.objectContaining({ code: "pending-generation", participantIds: ["B"], count: 1 })
        );
    });

    it("blocks G0 until each participant has published lastAppliedGC zero", () => {
        const base = result(true);
        const generationZero: GcGenerationControl = { state: "open", completedGeneration: 0 };
        const inspection: AgreementReportInspectionResult = {
            ...base,
            planned: {
                ...base.planned!,
                scope: { ...scope, control: generationZero },
                participants: base.planned!.participants.map((participant) => ({
                    ...participant,
                    lastAppliedGC: participant.deviceId === "A" ? 0 : undefined,
                })),
            },
        };

        const review = createManagementReview(inspection, "db-A", [{ id: "potential", rev: "2-source" }], []);
        expect(review.kind).toBe("blocked");
        expect(review.blockers).toContainEqual(
            expect.objectContaining({ code: "pending-generation", participantIds: ["B"], count: 1 })
        );
    });

    it("allows G0 when all participants have acknowledged zero", () => {
        const base = result(true);
        const generationZero: GcGenerationControl = { state: "open", completedGeneration: 0 };
        const inspection: AgreementReportInspectionResult = {
            ...base,
            planned: {
                ...base.planned!,
                scope: { ...scope, control: generationZero },
                participants: base.planned!.participants.map((participant) => ({ ...participant, lastAppliedGC: 0 })),
            },
        };

        const review = createManagementReview(inspection, "db-A", [{ id: "potential", rev: "2-source" }], []);
        expect(review.kind).toBe("ready");
        expect(review.blockers).not.toContainEqual(expect.objectContaining({ code: "pending-generation" }));
    });

    it("holds a candidate projection when participant history is incomplete", () => {
        const base = result(false);
        const inspection: AgreementReportInspectionResult = {
            ...base,
            planned: {
                ...base.planned!,
                participants: base.planned!.participants.map((participant) => ({
                    ...participant,
                    ...(participant.deviceId === "B" && { historyCoverage: "partial" as const }),
                })),
                historyComplete: false,
                stable: false,
                projectableCandidateIds: [],
            },
        };
        const review = createManagementReview(inspection, "db-A", [], []);

        expect(review.kind).toBe("blocked");
        expect(review.candidates).toEqual([]);
        expect(review.blockers).toContainEqual(
            expect.objectContaining({ code: "participants-unverified", participantIds: ["B"] })
        );
    });

});

describe("coordinated GC collection recheck", () => {
    const candidate = { id: "potential", rev: "2-potential" };

    function createLockedReview(pendingComplete: boolean) {
        const lockedScope: AgreementReportInspectionScope = {
            ...scope,
            controlRevision: "5-locked",
            control: {
                state: "preparing",
                completedGeneration: 1,
                runId: "run-A",
                owner: "A",
                started: 1000,
            },
        };
        const base = result(pendingComplete);
        const inspection: AgreementReportInspectionResult = {
            ...base,
            planned: { ...base.planned!, scope: lockedScope },
        };
        const review = createManagementReview(inspection, "db-A", [candidate], [], "run-A");
        const plan: GcCollectionPlan = {
            remoteId: lockedScope.remoteId,
            owner: { deviceId: "A", databaseId: "db-A" },
            runId: "run-A",
            started: 1000,
            candidates: [candidate],
            precedingGeneration: 1,
            controlRevision: "5-locked",
            members,
        };
        if (!matchesLockedCollectionPlan(plan, review)) {
            throw new Error("Expected the test review to match the locked collection plan.");
        }
        return { lockedScope, review, plan };
    }

    it("matches the active lock and the plan remote, owner, generation, and members", () => {
        const { review, plan } = createLockedReview(true);
        expect(matchesLockedCollectionPlan(plan, review)).toBe(true);
        expect(matchesLockedCollectionPlan({ ...plan, runId: "other-run" }, review)).toBe(false);
        expect(matchesLockedCollectionPlan({ ...plan, precedingGeneration: 0 }, review)).toBe(false);
        expect(
            matchesLockedCollectionPlan({ ...plan, members: [{ ...members[0], databaseId: "other-db" }] }, review)
        ).toBe(false);
        expect(
            matchesLockedCollectionPlan({ ...plan, owner: { ...plan.owner, deviceId: "B" } }, review)
        ).toBe(false);
    });

    it("requires the reviewed control revision and exact candidates", () => {
        const { lockedScope, plan } = createLockedReview(true);
        const confirmed = { scope: lockedScope, localDatabaseId: "db-A", candidates: [candidate] };
        expect(matchesConfirmedGcSelection(plan, confirmed, lockedScope)).toBe(true);
        expect(
            matchesConfirmedGcSelection(
                plan,
                { ...confirmed, candidates: [{ id: candidate.id, rev: "3-new" }] },
                lockedScope
            )
        ).toBe(false);
        expect(
            matchesConfirmedGcSelection(
                plan,
                { ...confirmed, scope: { ...lockedScope, controlRevision: "6-new" } },
                lockedScope
            )
        ).toBe(false);
    });

    it("preserves the ready and provisional coverage rules", () => {
        const ready = createLockedReview(true).review;
        const provisional = createLockedReview(false).review;
        expect(ready.kind).toBe("ready");
        expect(hasAcceptableCollectionCoverage(ready)).toBe(true);
        expect(provisional.kind).toBe("provisional");
        expect(hasAcceptableCollectionCoverage(provisional)).toBe(true);
        expect(
            hasAcceptableCollectionCoverage({
                ...ready,
                diagnostics: { ...ready.diagnostics, coverage: { ...ready.diagnostics.coverage, changedDuringRun: true } },
            })
        ).toBe(false);
        expect(
            hasAcceptableCollectionCoverage({
                ...provisional,
                blockers: [...provisional.blockers, { ...provisional.blockers[0], code: "source-unavailable" }],
            })
        ).toBe(false);
    });

    it("keeps only unchanged candidate IDs and revisions", () => {
        expect(
            confirmedCandidateIntersection(
                [
                    { id: "chunk-A", rev: "2-A" },
                    { id: "chunk-B", rev: "4-B" },
                    { id: "chunk-C", rev: "1-C" },
                ],
                [
                    { id: "chunk-A", rev: "3-new" },
                    { id: "chunk-C", rev: "1-C" },
                    { id: "new-candidate", rev: "1-added" },
                ]
            )
        ).toEqual([{ id: "chunk-C", rev: "1-C" }]);
    });

    it("compares ordered ID lists by both contents and position", () => {
        expect(sameOrderedIds(["A", "B"], ["A", "B"])).toBe(true);
        expect(sameOrderedIds(["A", "B"], ["B", "A"])).toBe(false);
        expect(sameOrderedIds(["A"], ["A", "B"])).toBe(false);
    });
});
