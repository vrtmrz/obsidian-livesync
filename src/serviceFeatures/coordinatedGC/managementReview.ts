import type { ChunkCandidateResult } from "@vrtmrz/livesync-commonlib/diagnostics";
import { GC_MAX_COLLECTION_CANDIDATES } from "@vrtmrz/livesync-commonlib/replication";
import type {
    AgreementReportInspectionResult,
    DevicePendingReferences,
    PlannedCollectionEvidence,
    PlannedCollectionParticipant,
} from "./inspectAgreementReports";
import type { CoordinatedGcBlocker, CoordinatedGcReview, GcDeletion } from "./managementView";
import { createGcBlocker, reviewBlockers } from "./managementReview.blockers";

export { createGcBlocker } from "./managementReview.blockers";
export {
    readCandidateRevisions,
    readLocalLiveLeafReferences,
    sameDiagnosticSourcePosition,
} from "./managementReview.sources";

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

export function markManagementSourceChanged(
    inspection: AgreementReportInspectionResult
): AgreementReportInspectionResult {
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

export function hasTrustedCollectionProjection(
    planned: PlannedCollectionEvidence | undefined
): planned is PlannedCollectionEvidence {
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

function hasOnlyPendingCoverageGap(diagnostics: ChunkCandidateResult): boolean {
    return (
        diagnostics.status === "partial" &&
        diagnostics.issues.length > 0 &&
        diagnostics.issues.every(({ reason }) => reason === "participant-coverage") &&
        diagnostics.coverage.enumerationComplete &&
        !diagnostics.coverage.changedDuringRun
    );
}

function countReviewedChunks(
    diagnostics: ChunkCandidateResult,
    candidates: readonly GcDeletion[]
): CoordinatedGcReview["counts"] {
    const live = new Set([...diagnostics.protected, ...diagnostics.candidates, ...diagnostics.held]).size;
    const protectedCount = new Set(diagnostics.protected).size;
    const candidate = new Set(candidates.map(({ id }) => id)).size;
    return { live, protected: protectedCount, candidate, held: Math.max(0, live - protectedCount - candidate) };
}

function pendingReferences(deviceId: string, participant?: PlannedCollectionParticipant): DevicePendingReferences {
    return {
        deviceId,
        chunkIds: participant?.pendingChunkIds ?? [],
        coverage: participant?.pendingCoverage ?? "partial",
        ...(participant?.localObservation !== undefined && { localObservation: participant.localObservation }),
    };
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
    const blockers = reviewBlockers(
        planned,
        diagnostics,
        participantById,
        allowUnavailableCandidateShrink ? [] : failedCandidateIds,
        expectedLockedRunId
    );
    const projectionVerified = hasTrustedCollectionProjection(planned);
    const projectionIds = projectionVerified ? planned.projectableCandidateIds : [];
    const pendingUnknownOnly = projectionVerified && !planned.pendingComplete && hasOnlyPendingCoverageGap(diagnostics);
    const candidateLimit = GC_MAX_COLLECTION_CANDIDATES;
    const candidates = Object.freeze(projectionVerified ? exactCandidates.map(({ id, rev }) => ({ id, rev })) : []);
    const pendingCoverage = scope?.deviceIds.map((id) => pendingReferences(id, participantById.get(id))) ?? [];
    const ready = blockers.length === 0 && planned?.pendingComplete === true && diagnostics.status === "complete";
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
        counts: countReviewedChunks(diagnostics, candidates),
        deferredCandidateCount: Math.max(0, projectionIds.length - candidateLimit),
        blockers,
    };
}
