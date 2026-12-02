import { EntryTypes } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { isChunk } from "@vrtmrz/livesync-commonlib/compat/common/typeUtils";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import type { ChunkCandidateResult, DiagnosticDatabaseSource } from "@vrtmrz/livesync-commonlib/diagnostics";
import { GC_MAX_COLLECTION_CANDIDATES } from "@vrtmrz/livesync-commonlib/replication";
import type { AgreementReportInspectionResult, AgreementReportInspectionScope, DevicePendingReferences, PlannedCollectionEvidence } from "./inspectAgreementReports";
import { readLocalRevisionReferenceObservation } from "./localObservations";
import type { CoordinatedGcBlocker, CoordinatedGcReview } from "./managementView";

export type GcDeletion = import("@vrtmrz/livesync-commonlib/replication").CouchDBGcCollectionRequest["candidates"][number];

export function emptyCandidateResult(): ChunkCandidateResult {
    return {
        status: "failed",
        protected: [],
        candidates: [],
        held: [],
        coverage: {
            enumerationComplete: false,
            documentsInspected: 0,
            documentsRetainingAllAvailableHistory: 0,
            changedDuringRun: false,
        },
        issues: [{ reason: "source-unavailable" }],
    };
}

export function sameDiagnosticSourcePosition(
    left: Awaited<ReturnType<DiagnosticDatabaseSource["info"]>>,
    right: Awaited<ReturnType<DiagnosticDatabaseSource["info"]>>
): boolean {
    return (
        JSON.stringify(left.update_seq) === JSON.stringify(right.update_seq) &&
        JSON.stringify(left.purge_seq) === JSON.stringify(right.purge_seq) &&
        left.doc_count === right.doc_count
    );
}

export function markManagementSourceChanged(inspection: AgreementReportInspectionResult): AgreementReportInspectionResult {
    const { planned, ...diagnostics } = inspection;
    return {
        ...diagnostics,
        status: "partial",
        candidates: [],
        held: [...new Set([...diagnostics.held, ...diagnostics.candidates])].sort(),
        coverage: { ...diagnostics.coverage, changedDuringRun: true },
        issues: [...diagnostics.issues, { reason: "source-changed" }],
        ...(planned && {
            planned: {
                ...planned,
                stable: false,
                projectableCandidateIds: [],
                changedParticipants: [undefined],
            },
        }),
    };
}

export async function readLocalLiveLeafReferences(
    owner: LiveSyncLocalDB,
    scope: AgreementReportInspectionScope,
    checkActive: () => void
): Promise<DevicePendingReferences> {
    const chunkIds = new Set<string>();
    let complete = true;
    const { createLocalDiagnosticSource } = await import("@vrtmrz/livesync-commonlib/diagnostics");
    const source = createLocalDiagnosticSource({
        info: () => owner.readFromDatabase((db) => db.info()),
        get: (id, options) => owner.readFromDatabase((db) => db.get(id, options)),
        allDocs: (options) => owner.readFromDatabase((db) => Promise.resolve(db.allDocs(options))),
        changes: (options) => owner.readFromDatabase((db) => Promise.resolve(db.changes(options))),
    });
    try {
        const sourcePosition = await source.info();
        const hasSequence =
            (typeof sourcePosition.update_seq === "string" && sourcePosition.update_seq.length > 0) ||
            (typeof sourcePosition.update_seq === "number" && Number.isFinite(sourcePosition.update_seq));
        if (!source.enumerateLeaves || !hasSequence) {
            complete = false;
        } else {
            for await (const leaves of source.enumerateLeaves()) {
                checkActive();
                const { id, revisions } = leaves;
                // Chunks and PouchDB design/local documents are not file Metadata.
                if (isChunk(id) || id.startsWith("_local/") || id.startsWith("_design/")) {
                    continue;
                }
                if (typeof id !== "string" || id.length === 0 || !Array.isArray(revisions) || revisions.length === 0) {
                    complete = false;
                    continue;
                }
                for (const revision of new Set(revisions)) {
                    if (typeof revision !== "string" || revision.length === 0) {
                        complete = false;
                        continue;
                    }
                    try {
                        const observation = await readLocalRevisionReferenceObservation(source, id, revision);
                        checkActive();
                        if (observation.kind === "metadata") {
                            for (const chunkId of observation.chunkIds) {
                                chunkIds.add(chunkId);
                            }
                        }
                    } catch (error) {
                        if (error instanceof Error && error.name === "AbortError") {
                            throw error;
                        }
                        checkActive();
                        complete = false;
                    }
                }
            }
        }
        const finalPosition = await source.info();
        const finalHasSequence =
            (typeof finalPosition.update_seq === "string" && finalPosition.update_seq.length > 0) ||
            (typeof finalPosition.update_seq === "number" && Number.isFinite(finalPosition.update_seq));
        if (!finalHasSequence || !sameDiagnosticSourcePosition(sourcePosition, finalPosition)) {
            complete = false;
        }
    } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
            throw error;
        }
        checkActive();
        complete = false;
    }
    return {
        deviceId: scope.observerDeviceId,
        chunkIds: [...chunkIds].sort(),
        // A complete scan preserves positives only; it does not establish no pending work.
        coverage: "partial",
        localObservation: complete ? "complete" : "partial",
    };
}

export async function readCandidateRevisions(
    source: DiagnosticDatabaseSource,
    ids: readonly string[]
): Promise<{ candidates: GcDeletion[]; failedIds: string[] }> {
    const rows = new Map<string, { document?: unknown; error?: unknown }>();
    const duplicateIds = new Set<string>();
    try {
        if (source.getMany) {
            for (const row of await source.getMany([...ids])) {
                if (rows.has(row.id)) duplicateIds.add(row.id);
                rows.set(row.id, "error" in row ? { error: row.error } : { document: row.document });
            }
        } else {
            for (const id of ids) {
                try {
                    rows.set(id, { document: await source.get(id) });
                } catch (error) {
                    rows.set(id, { error });
                }
            }
        }
    } catch {
        return { candidates: [], failedIds: [...ids] };
    }

    const candidates: GcDeletion[] = [];
    const failedIds: string[] = [];
    for (const id of ids) {
        const row = rows.get(id);
        const document = row?.document;
        if (
            duplicateIds.has(id) ||
            !document ||
            row?.error !== undefined ||
            typeof document !== "object" ||
            document === null ||
            !("_id" in document) ||
            document._id !== id ||
            !("_rev" in document) ||
            typeof document._rev !== "string" ||
            document._rev.length === 0 ||
            !("type" in document) ||
            document.type !== EntryTypes.CHUNK ||
            !("data" in document) ||
            typeof document.data !== "string" ||
            ("_deleted" in document && document._deleted === true) ||
            ("_conflicts" in document && (!Array.isArray(document._conflicts) || document._conflicts.length > 0)) ||
            ("isCorrupted" in document && document.isCorrupted === true)
        ) {
            failedIds.push(id);
            continue;
        }
        candidates.push({ id, rev: document._rev });
    }
    return { candidates, failedIds };
}

export function createGcBlocker(
    code: CoordinatedGcBlocker["code"],
    options: {
        participantIds?: readonly string[];
        chunkIds?: readonly string[];
        count?: number;
        scope?: CoordinatedGcBlocker["scope"];
    } = {}
): CoordinatedGcBlocker {
    const participantIds = [...new Set(options.participantIds ?? [])].sort();
    const chunkIds = [...new Set(options.chunkIds ?? [])].sort();
    return {
        code,
        participantIds,
        chunkIds,
        count: options.count ?? Math.max(participantIds.length, chunkIds.length),
        scope: options.scope ?? "remote",
    };
}

export function blockedGcReview(
    code: CoordinatedGcBlocker["code"],
    localDatabaseId?: string,
    participantIds: readonly string[] = []
): CoordinatedGcReview {
    return {
        kind: "blocked",
        ...(localDatabaseId !== undefined && { localDatabaseId }),
        members: [],
        control: undefined,
        diagnostics: emptyCandidateResult(),
        pendingCoverage: [],
        candidates: [],
        candidateCount: 0,
        candidateLimit: GC_MAX_COLLECTION_CANDIDATES,
        counts: { live: 0, protected: 0, candidate: 0, held: 0 },
        deferredCandidateCount: 0,
        blockers: [createGcBlocker(code, { participantIds })],
    };
}

export function sameMemberBindings(
    left: readonly AgreementReportInspectionScope["members"][number][],
    right: readonly AgreementReportInspectionScope["members"][number][]
): boolean {
    if (left.length !== right.length) {
        return false;
    }
    const members = new Map(right.map((member) => [member.deviceId, member]));
    return left.every((member) => {
        const other = members.get(member.deviceId);
        return (
            other !== undefined &&
            other.databaseId === member.databaseId &&
            other.floor?.publication === member.floor?.publication &&
            other.floor?.fingerprint === member.floor?.fingerprint &&
            other.floor?.lastAppliedGC === member.floor?.lastAppliedGC
        );
    });
}

export function sameSummaryOwners(
    left: AgreementReportInspectionScope["owners"],
    right: AgreementReportInspectionScope["owners"]
): boolean {
    if (left.length !== right.length) return false;
    const owners = new Map(right.map((owner) => [owner.deviceId, owner]));
    return left.every((owner) => {
        const other = owners.get(owner.deviceId);
        return (
            other !== undefined &&
            other.databaseId === owner.databaseId &&
            other.publication === owner.publication &&
            other.fingerprint === owner.fingerprint
        );
    });
}

export function sameIds(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length && left.every((id, index) => id === right[index]);
}

export function sameGcDeletions(left: readonly GcDeletion[], right: readonly GcDeletion[]): boolean {
    return left.length === right.length && left.every(({ id, rev }, index) => id === right[index]?.id && rev === right[index]?.rev);
}

/** Keep only confirmed exact source pairs which still classify as candidates. */
export function confirmedCandidateIntersection(
    confirmed: readonly GcDeletion[],
    rechecked: readonly GcDeletion[]
): GcDeletion[] {
    const current = new Map(rechecked.map(({ id, rev }) => [id, rev]));
    return confirmed.filter(({ id, rev }) => current.get(id) === rev).map(({ id, rev }) => ({ id, rev }));
}

export function hasTrustedCollectionProjection(planned: PlannedCollectionEvidence | undefined): planned is PlannedCollectionEvidence {
    const scope = planned?.scope;
    return (
        planned !== undefined &&
        scope !== undefined &&
        typeof scope.controlRevision === "string" &&
        scope.controlRevision.length > 0 &&
        scope.control !== undefined &&
        scope.membershipVerified === true &&
        planned.historyComplete &&
        planned.localObservationComplete &&
        planned.stable &&
        planned.changedParticipants.length === 0
    );
}

export function createManagementReview(
    inspection: AgreementReportInspectionResult,
    localDatabaseId: string,
    exactCandidates: readonly GcDeletion[],
    failedCandidateIds: readonly string[],
    expectedLockedRunId?: string,
    allowUnavailableCandidateShrink = false
): CoordinatedGcReview {
    const { planned, ...diagnostics } = inspection;
    const scope = planned?.scope;
    const participantById = new Map(planned?.participants.map((participant) => [participant.deviceId, participant]));
    const participants = planned?.participants ?? [];
    const blockers: CoordinatedGcBlocker[] = [];
    const pushBlocker = (
        code: CoordinatedGcBlocker["code"],
        participantIds: readonly string[] = [],
        chunkIds: readonly string[] = [],
        count = Math.max(participantIds.length, chunkIds.length),
        blockerScope: CoordinatedGcBlocker["scope"] = "remote"
    ) => {
        const previous = blockers.find((blocker) => blocker.code === code);
        if (!previous) {
            blockers.push(
                createGcBlocker(code, { participantIds, chunkIds: chunkIds.slice(0, 100), count, scope: blockerScope })
            );
            return;
        }
        const mergedParticipants = [...new Set([...previous.participantIds, ...participantIds])].sort();
        const mergedChunks = [...new Set([...previous.chunkIds, ...chunkIds])].sort();
        blockers[blockers.indexOf(previous)] = createGcBlocker(code, {
            participantIds: mergedParticipants,
            chunkIds: mergedChunks.slice(0, 100),
            count: Math.max(previous.count, count, mergedParticipants.length, mergedChunks.length),
            scope: previous.scope === "all" || blockerScope === "all" ? "all" : previous.scope,
        });
    };

    if (!scope) {
        pushBlocker("source-unavailable", [], [], 1);
    } else {
        const knownControlAbsence =
            scope.control === undefined &&
            (scope.controlRevision === null ||
                (typeof scope.controlRevision === "string" && scope.controlRevision.length > 0));
        if (knownControlAbsence) {
            pushBlocker("gc-not-enabled", [], [], 1);
        } else if (
            scope.control === undefined ||
            typeof scope.controlRevision !== "string" ||
            scope.controlRevision.length === 0
        ) {
            pushBlocker("source-unavailable", [], [], 1);
        }

        const unverifiedParticipants = participants
            .filter(({ historyCoverage }) => historyCoverage !== "complete")
            .map(({ deviceId }) => deviceId);
        if (!scope.membershipVerified || !planned?.historyComplete) {
            pushBlocker(
                "participants-unverified",
                unverifiedParticipants.length > 0 ? unverifiedParticipants : scope.deviceIds,
                [],
                unverifiedParticipants.length || scope.deviceIds.length,
                "all"
            );
        }
        if (!planned?.pendingComplete) {
            const pendingParticipants = participants
                .filter(({ pendingCoverage }) => pendingCoverage !== "complete")
                .map(({ deviceId }) => deviceId);
            pushBlocker(
                "retention-unknown",
                pendingParticipants,
                diagnostics.held,
                Math.max(pendingParticipants.length, diagnostics.held.length),
                "all"
            );
        }
        if (!planned?.stable || !planned.localObservationComplete || planned.changedParticipants.length > 0) {
            pushBlocker(
                "retention-unknown",
                planned?.changedParticipants.filter((id): id is string => id !== undefined) ?? [],
                diagnostics.held,
                Math.max(planned?.changedParticipants.length ?? 0, diagnostics.held.length),
                "all"
            );
        }
        if (
            diagnostics.issues.some((issue) => issue.reason !== "participant-coverage") ||
            (planned?.pendingComplete && diagnostics.status !== "complete")
        ) {
            pushBlocker("retention-unknown", [], diagnostics.held, diagnostics.held.length, "all");
        }
        const isExpectedLock =
            expectedLockedRunId !== undefined &&
            (scope.control?.state === "preparing" || scope.control?.state === "reconciling") &&
            scope.control.runId === expectedLockedRunId;
        if (scope.control && scope.control.state !== "open" && !isExpectedLock) {
            const owner = "owner" in scope.control ? [scope.control.owner] : [];
            pushBlocker("remote-locked", owner, [], owner.length || 1);
        }
        const control = scope.control;
        if (control?.state === "open" && control.completedGeneration >= 0) {
            const pendingAcknowledgements = scope.deviceIds.filter(
                (deviceId) => participantById.get(deviceId)?.lastAppliedGC !== control.completedGeneration
            );
            if (pendingAcknowledgements.length > 0) {
                pushBlocker(
                    "pending-generation",
                    pendingAcknowledgements,
                    [],
                    pendingAcknowledgements.length
                );
            }
        }
    }

    const projectionVerified = scope !== undefined && hasTrustedCollectionProjection(planned);
    const projectionIds = projectionVerified ? planned.projectableCandidateIds : [];
    const pendingUnknownOnly =
        projectionVerified &&
        !planned.pendingComplete &&
        diagnostics.status === "partial" &&
        diagnostics.issues.length > 0 &&
        diagnostics.issues.every(({ reason }) => reason === "participant-coverage") &&
        diagnostics.coverage.enumerationComplete &&
        !diagnostics.coverage.changedDuringRun;
    const candidateLimit = GC_MAX_COLLECTION_CANDIDATES;
    const selectedIds = projectionIds.slice(0, candidateLimit);
    const candidates = Object.freeze(
        projectionVerified
            ? exactCandidates.map(({ id, rev }) => ({ id, rev }))
            : []
    );
    const liveIds = new Set([...diagnostics.protected, ...diagnostics.candidates, ...diagnostics.held]);
    const protectedCount = [...new Set(diagnostics.protected)].filter((id) => liveIds.has(id)).length;
    const candidateIds = new Set(candidates.map(({ id }) => id));
    const counts = {
        live: liveIds.size,
        protected: protectedCount,
        candidate: candidateIds.size,
        held: Math.max(0, liveIds.size - protectedCount - candidateIds.size),
    };
    if (failedCandidateIds.length > 0 && !allowUnavailableCandidateShrink) {
        pushBlocker("candidate-unavailable", [], failedCandidateIds, failedCandidateIds.length, "bounded");
    }

    const pendingCoverage: DevicePendingReferences[] = scope
        ? scope.deviceIds.map((deviceId) => {
              const participant = participantById.get(deviceId);
              return {
                  deviceId,
                  chunkIds: participant?.pendingChunkIds ?? [],
                  coverage: participant?.pendingCoverage ?? "partial",
                  ...(participant?.localObservation !== undefined && {
                      localObservation: participant.localObservation,
                  }),
              };
          })
        : [];
    const ready =
        blockers.length === 0 && planned?.pendingComplete === true && diagnostics.status === "complete";
    const provisional =
        pendingUnknownOnly &&
        exactCandidates.length > 0 &&
        failedCandidateIds.length === 0 &&
        blockers.every(({ code }) => code === "retention-unknown");
    return {
        kind: ready ? "ready" : provisional ? "provisional" : "blocked",
        ...(scope && { remoteId: scope.remoteId, scope }),
        localDatabaseId,
        members: scope?.members ?? [],
        control: scope?.control,
        diagnostics,
        pendingCoverage,
        candidates,
        candidateCount: candidates.length,
        candidateLimit,
        counts,
        deferredCandidateCount: Math.max(0, projectionIds.length - selectedIds.length),
        blockers,
    };
}
