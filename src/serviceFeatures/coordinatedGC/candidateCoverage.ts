import type { ChunkCandidateResult } from "@vrtmrz/livesync-commonlib/diagnostics";

/** Check whether all reported issues concern participant coverage. An empty list also passes. */
export function hasOnlyParticipantCoverageIssues(issues: ChunkCandidateResult["issues"]): boolean {
    return issues.every(({ reason }) => reason === "participant-coverage");
}

/** Check whether the candidate enumeration finished without observing a change. */
export function hasStableCandidateEnumeration({ coverage }: ChunkCandidateResult): boolean {
    return coverage.enumerationComplete && !coverage.changedDuringRun;
}

/** Identify a partial result whose only gap is participant coverage during a stable enumeration. */
export function hasOnlyPendingCoverageGap(result: ChunkCandidateResult): boolean {
    return (
        result.status === "partial" &&
        result.issues.length > 0 &&
        hasOnlyParticipantCoverageIssues(result.issues) &&
        hasStableCandidateEnumeration(result)
    );
}
