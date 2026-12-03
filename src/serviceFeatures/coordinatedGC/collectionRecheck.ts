import type { GcCollectionPlan, GcGenerationControl } from "@vrtmrz/livesync-commonlib/replication";
import { sameOrderedIds } from "./agreementMembership";
import type { AgreementReportInspectionScope } from "./inspectAgreementReports";
import type { ConfirmedGcSelection, CoordinatedGcReview, GcDeletion } from "./managementView";

type LockedCollectionReview = CoordinatedGcReview & {
    readonly scope: AgreementReportInspectionScope & { readonly control: GcGenerationControl };
};

export function matchesLockedCollectionPlan(
    plan: GcCollectionPlan,
    review: CoordinatedGcReview
): review is LockedCollectionReview {
    const scope = review.scope;
    const control = scope?.control;
    return (
        scope !== undefined &&
        control !== undefined &&
        (control.state === "preparing" || control.state === "reconciling") &&
        control.runId === plan.runId &&
        control.owner === plan.owner.deviceId &&
        plan.remoteId === scope.remoteId &&
        plan.owner.deviceId === scope.observerDeviceId &&
        plan.owner.databaseId === review.localDatabaseId &&
        control.completedGeneration === plan.precedingGeneration &&
        sameMemberBindings(plan.members, scope.members) &&
        scope.membershipVerified &&
        sameMemberBindings(review.members, plan.members)
    );
}

export function matchesConfirmedGcSelection(
    plan: GcCollectionPlan,
    confirmed: ConfirmedGcSelection,
    currentScope: AgreementReportInspectionScope
): boolean {
    const confirmedScope = confirmed.scope;
    return (
        confirmedScope !== undefined &&
        confirmedScope.remoteId === plan.remoteId &&
        confirmedScope.controlRevision === plan.controlRevision &&
        confirmed.localDatabaseId === plan.owner.databaseId &&
        (confirmedScope.control?.completedGeneration ?? 0) === plan.precedingGeneration &&
        sameMemberBindings(confirmedScope.members, plan.members) &&
        sameOrderedIds(confirmedScope.deviceIds, currentScope.deviceIds) &&
        sameSummaryOwners(confirmedScope.owners, currentScope.owners) &&
        sameGcDeletions(confirmed.candidates, plan.candidates)
    );
}

export function hasAcceptableCollectionCoverage(review: LockedCollectionReview): boolean {
    if (review.kind !== "ready" && review.kind !== "provisional") {
        return false;
    }
    if (review.blockers.some(({ code }) => code !== "retention-unknown" || review.kind !== "provisional")) {
        return false;
    }
    const observer = review.pendingCoverage.find(({ deviceId }) => deviceId === review.scope.observerDeviceId);
    return (
        (review.kind !== "ready" || review.pendingCoverage.every(({ coverage }) => coverage === "complete")) &&
        observer?.localObservation === "complete" &&
        (review.kind !== "ready" || review.diagnostics.status === "complete") &&
        (review.kind !== "provisional" ||
            (review.diagnostics.status === "partial" &&
                review.diagnostics.issues.length > 0 &&
                review.diagnostics.issues.every(({ reason }) => reason === "participant-coverage"))) &&
        review.diagnostics.coverage.enumerationComplete &&
        !review.diagnostics.coverage.changedDuringRun
    );
}

export function confirmedCandidateIntersection(
    confirmed: readonly GcDeletion[],
    rechecked: readonly GcDeletion[]
): GcDeletion[] {
    const current = new Map(rechecked.map(({ id, rev }) => [id, rev]));
    return confirmed.filter(({ id, rev }) => current.get(id) === rev).map(({ id, rev }) => ({ id, rev }));
}

function sameMemberBindings(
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

function sameSummaryOwners(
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

function sameGcDeletions(left: readonly GcDeletion[], right: readonly GcDeletion[]): boolean {
    return left.length === right.length && left.every(({ id, rev }, index) => id === right[index]?.id && rev === right[index]?.rev);
}
