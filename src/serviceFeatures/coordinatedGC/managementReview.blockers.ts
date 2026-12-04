import type { ChunkCandidateResult } from "@vrtmrz/livesync-commonlib/diagnostics";
import type {
    AgreementReportInspectionScope,
    PlannedCollectionEvidence,
    PlannedCollectionParticipant,
} from "./inspectAgreementReports";
import type { CoordinatedGcBlocker, CoordinatedGcBlockerCode } from "./managementView";
import { isNonEmptyString } from "./validation";
import { hasOnlyParticipantCoverageIssues } from "./candidateCoverage";

type BlockerDetails = Partial<Omit<CoordinatedGcBlocker, "code">>;
const MAX_DISPLAYED_CHUNKS = 100;

export function createGcBlocker(code: CoordinatedGcBlockerCode, details: BlockerDetails = {}): CoordinatedGcBlocker {
    const participantIds = [...new Set(details.participantIds)].sort();
    const chunkIds = [...new Set(details.chunkIds)].sort();
    return {
        code,
        participantIds,
        chunkIds,
        count: details.count ?? Math.max(participantIds.length, chunkIds.length),
        scope: details.scope ?? "remote",
    };
}

function addRetentionEvidence(
    previous: CoordinatedGcBlocker | undefined,
    held: readonly string[],
    deviceIds: readonly (string | undefined)[] = []
): CoordinatedGcBlocker {
    const participants = new Set(previous?.participantIds);
    for (const id of deviceIds) {
        if (id !== undefined) {
            participants.add(id);
        }
    }
    // The first observation samples in source order. A merged sample orders the union by Chunk ID.
    const chunkIds = previous ? [...new Set(held)].sort() : held;
    return createGcBlocker("retention-unknown", {
        participantIds: [...participants],
        chunkIds: chunkIds.slice(0, MAX_DISPLAYED_CHUNKS),
        count: Math.max(previous?.count ?? 0, held.length, participants.size, deviceIds.length),
        scope: "all",
    });
}

function retentionBlocker(
    planned: PlannedCollectionEvidence,
    diagnostics: ChunkCandidateResult
): CoordinatedGcBlocker | undefined {
    let blocker: CoordinatedGcBlocker | undefined;
    if (!planned.pendingComplete) {
        const pending = planned.participants
            .filter((peer) => peer.pendingCoverage !== "complete")
            .map((peer) => peer.deviceId);
        blocker = addRetentionEvidence(blocker, diagnostics.held, pending);
    }
    if (!planned.stable || !planned.localObservationComplete || planned.changedParticipants.length > 0) {
        blocker = addRetentionEvidence(blocker, diagnostics.held, planned.changedParticipants);
    }
    if (
        !hasOnlyParticipantCoverageIssues(diagnostics.issues) ||
        (planned.pendingComplete && diagnostics.status !== "complete")
    ) {
        blocker = addRetentionEvidence(blocker, diagnostics.held);
    }
    return blocker;
}

function controlBlocker(scope: AgreementReportInspectionScope): CoordinatedGcBlocker | undefined {
    if (scope.control === undefined && (scope.controlRevision === null || isNonEmptyString(scope.controlRevision))) {
        return createGcBlocker("gc-not-enabled", { count: 1 });
    }
    if (scope.control === undefined || !isNonEmptyString(scope.controlRevision)) {
        return createGcBlocker("source-unavailable", { count: 1 });
    }
}

function generationBlocker(
    scope: AgreementReportInspectionScope,
    participants: ReadonlyMap<string, PlannedCollectionParticipant>,
    expectedLockedRunId?: string
): CoordinatedGcBlocker | undefined {
    const { control } = scope;
    if (!control) {
        return;
    }
    if (control.state !== "open") {
        if (
            (control.state === "preparing" || control.state === "reconciling") &&
            expectedLockedRunId !== undefined &&
            control.runId === expectedLockedRunId
        ) {
            return;
        }
        const owner = "owner" in control ? [control.owner] : [];
        return createGcBlocker("remote-locked", { participantIds: owner, count: owner.length || 1 });
    }
    if (control.completedGeneration >= 0) {
        const pending = scope.deviceIds.filter(
            (id) => participants.get(id)?.lastAppliedGC !== control.completedGeneration
        );
        if (pending.length > 0) {
            return createGcBlocker("pending-generation", { participantIds: pending, count: pending.length });
        }
    }
}

export function reviewBlockers(
    planned: PlannedCollectionEvidence | undefined,
    diagnostics: ChunkCandidateResult,
    participants: ReadonlyMap<string, PlannedCollectionParticipant>,
    unavailable: readonly string[],
    expectedLockedRunId?: string
): CoordinatedGcBlocker[] {
    const blockers: CoordinatedGcBlocker[] = [];
    if (planned?.scope) {
        const { scope } = planned;
        const control = controlBlocker(scope);
        if (control) {
            blockers.push(control);
        }
        if (!scope.membershipVerified || !planned.historyComplete) {
            const unverified = planned.participants
                .filter((peer) => peer.historyCoverage !== "complete")
                .map((peer) => peer.deviceId);
            const ids = unverified.length > 0 ? unverified : scope.deviceIds;
            blockers.push(
                createGcBlocker("participants-unverified", { participantIds: ids, count: ids.length, scope: "all" })
            );
        }
        const retention = retentionBlocker(planned, diagnostics);
        if (retention) {
            blockers.push(retention);
        }
        const generation = generationBlocker(scope, participants, expectedLockedRunId);
        if (generation) {
            blockers.push(generation);
        }
    } else {
        blockers.push(createGcBlocker("source-unavailable", { count: 1 }));
    }
    if (unavailable.length > 0) {
        blockers.push(
            createGcBlocker("candidate-unavailable", {
                chunkIds: unavailable.slice(0, MAX_DISPLAYED_CHUNKS),
                count: unavailable.length,
                scope: "bounded",
            })
        );
    }
    return blockers;
}
