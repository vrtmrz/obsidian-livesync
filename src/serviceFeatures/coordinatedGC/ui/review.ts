import type { CoordinatedGcReview, CoordinatedGcManagementView } from "@/serviceFeatures/coordinatedGC/managementView";
import type { GcCollectionOutcome, GcGenerationControl } from "@vrtmrz/livesync-commonlib/replication";

export interface CoordinatedGcMaintenanceSummary {
    readonly runnable: boolean;
    readonly canEnableRemoteGc: boolean;
    readonly canResume: boolean;
    readonly canCancel: boolean;
    readonly canRelease: boolean;
    readonly candidateCount: number;
    readonly candidateLimit: number;
    readonly liveChunkCount: number;
    readonly intendedSurvivorCount: number;
}

export function coordinatedGcRecoveryActions(
    control: GcGenerationControl | undefined,
    observerDeviceId: string | undefined
) {
    if (!control || control.state === "open" || control.owner !== observerDeviceId) {
        return { canResume: false, canCancel: false };
    }
    return {
        canResume: control.state === "deleting" || control.state === "reconciling",
        canCancel: control.state === "preparing",
    };
}

export function summariseCoordinatedGcReview(review: CoordinatedGcReview): CoordinatedGcMaintenanceSummary {
    const { candidateCount, candidateLimit, counts, control, scope } = review;
    const runnable =
        (review.kind === "ready" || review.kind === "provisional") &&
        control?.state === "open" &&
        candidateCount > 0 &&
        candidateCount === review.candidates.length &&
        candidateCount <= candidateLimit &&
        candidateCount <= counts.live;
    const knownControlRevision =
        scope?.controlRevision === null ||
        (typeof scope?.controlRevision === "string" && scope.controlRevision.length > 0);
    const canEnableRemoteGc =
        review.kind === "blocked" &&
        scope !== undefined &&
        knownControlRevision &&
        control === undefined &&
        candidateCount === 0 &&
        review.candidates.length === 0 &&
        review.blockers.some(({ code }) => code === "gc-not-enabled");
    const canRelease = control?.state === "open" && control.completedGeneration > 0;

    return {
        runnable,
        canEnableRemoteGc,
        ...coordinatedGcRecoveryActions(control, scope?.observerDeviceId),
        canRelease,
        candidateCount,
        candidateLimit,
        liveChunkCount: counts.live,
        intendedSurvivorCount: counts.live - candidateCount,
    };
}

export type ConfirmedGcCollectionResult =
    | { readonly kind: "not-runnable" }
    | { readonly kind: "cancelled" }
    | { readonly kind: "outcome"; readonly outcome: GcCollectionOutcome };

/** Keep the exact reviewed selection behind the user's explicit confirmation. */
export async function runConfirmedGcCollection(
    management: Pick<CoordinatedGcManagementView, "run">,
    review: CoordinatedGcReview,
    confirm: () => Promise<"yes" | "no">,
    canStart: () => boolean = () => true
): Promise<ConfirmedGcCollectionResult> {
    if (!summariseCoordinatedGcReview(review).runnable) return { kind: "not-runnable" };
    if ((await confirm()) !== "yes" || !canStart()) return { kind: "cancelled" };
    return { kind: "outcome", outcome: await management.run(review) };
}
