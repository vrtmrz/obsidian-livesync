import type { ChunkCandidateResult } from "@vrtmrz/livesync-commonlib/diagnostics";
import type {
    CouchDBGcCancelRequest,
    CouchDBGcCollectionRequest,
    CouchDBGcEnrolmentResult,
    CouchDBGcResumeRequest,
    DeviceAgreementMember,
    GcCancellationOutcome,
    GcCollectionOutcome,
    GcCollectionPlan,
    GcGenerationControl,
} from "@vrtmrz/livesync-commonlib/replication";
import type { AgreementReportInspectionScope, DevicePendingReferences } from "./inspectAgreementReports";

export type GcDeletion = CouchDBGcCollectionRequest["candidates"][number];

export type CoordinatedGcBlockerCode =
    | "unconfigured"
    | "gc-not-enabled"
    | "participants-unverified"
    | "retention-unknown"
    | "pending-generation"
    | "remote-locked"
    | "remote-scope-changed"
    | "source-unavailable"
    | "candidate-unavailable";

export interface CoordinatedGcBlocker {
    readonly code: CoordinatedGcBlockerCode;
    readonly participantIds: readonly string[];
    readonly chunkIds: readonly string[];
    readonly count: number;
    readonly scope: "all" | "bounded" | "remote";
}

export interface CoordinatedGcReview {
    readonly kind: "ready" | "provisional" | "blocked";
    readonly remoteId?: string;
    readonly localDatabaseId?: string;
    readonly scope?: AgreementReportInspectionScope;
    readonly members: readonly DeviceAgreementMember[];
    readonly control: GcGenerationControl | undefined;
    readonly diagnostics: ChunkCandidateResult;
    readonly pendingCoverage: readonly DevicePendingReferences[];
    readonly candidates: readonly GcDeletion[];
    /** The confirmed collection batch size; always equal to candidates.length. */
    readonly candidateCount: number;
    readonly candidateLimit: number;
    readonly counts: {
        /** Distinct live Chunk IDs enumerated by this diagnostic. */
        readonly live: number;
        readonly protected: number;
        readonly candidate: number;
        readonly held: number;
    };
    readonly deferredCandidateCount: number;
    readonly blockers: readonly CoordinatedGcBlocker[];
}

export type CoordinatedGcStatus =
    | { readonly kind: "unavailable" }
    | {
          readonly kind: "available";
          readonly observerDeviceId: string;
          readonly control: GcGenerationControl | undefined;
      };

export interface CoordinatedGcManagementContext {
    readonly localDatabaseId: string;
    /** Private connection-generation identity; never exposed in the review. */
    readonly session: object;
    /** A private fingerprint of the exact configured remote settings. */
    readonly settingsFingerprint: string;
}

export interface ConfirmedGcSelection {
    readonly localDatabaseId?: string;
    readonly scope?: AgreementReportInspectionScope;
    readonly candidates: readonly GcDeletion[];
}

export interface CoordinatedGcManagementDependencies {
    readStatus(): Promise<CoordinatedGcStatus>;
    inspect(): Promise<{ review: CoordinatedGcReview; context: CoordinatedGcManagementContext }>;
    currentContext(expected: CoordinatedGcManagementContext): Promise<CoordinatedGcManagementContext | undefined>;
    enrol(): Promise<CouchDBGcEnrolmentResult>;
    collect(
        request: CouchDBGcCollectionRequest,
        context: CoordinatedGcManagementContext,
        selection: ConfirmedGcSelection
    ): Promise<GcCollectionOutcome>;
    resume(request: CouchDBGcResumeRequest): Promise<GcCollectionOutcome>;
    cancel(request: CouchDBGcCancelRequest): Promise<GcCancellationOutcome>;
    release(): Promise<boolean>;
    recheckCandidates(plan: GcCollectionPlan, confirmed?: ConfirmedGcSelection): Promise<ReadonlySet<string>>;
    createRunId?(): string;
    now?(): number;
}

export interface CoordinatedGcManagementView {
    readStatus(): Promise<CoordinatedGcStatus>;
    review(): Promise<CoordinatedGcReview>;
    enrol(): Promise<CouchDBGcEnrolmentResult>;
    run(preview: CoordinatedGcReview): Promise<GcCollectionOutcome>;
    resume(runId: string): Promise<GcCollectionOutcome>;
    cancel(runId: string): Promise<GcCancellationOutcome>;
    release(): Promise<boolean>;
}

type ActiveReview = {
    readonly preview: CoordinatedGcReview;
    readonly kind: CoordinatedGcReview["kind"];
    readonly candidateCount: number;
    readonly context: CoordinatedGcManagementContext;
    readonly selection: ConfirmedGcSelection;
};

function sameContext(
    left: CoordinatedGcManagementContext,
    right: CoordinatedGcManagementContext | undefined
): right is CoordinatedGcManagementContext {
    return (
        right !== undefined &&
        left.localDatabaseId === right.localDatabaseId &&
        left.session === right.session &&
        left.settingsFingerprint === right.settingsFingerprint
    );
}

function copyScope(scope: AgreementReportInspectionScope | undefined): AgreementReportInspectionScope | undefined {
    return scope
        ? {
              ...scope,
              control: scope.control && { ...scope.control },
              deviceIds: [...scope.deviceIds],
              members: scope.members.map((member) => ({
                  ...member,
                  ...(member.floor && { floor: { ...member.floor } }),
              })),
              owners: scope.owners.map((owner) => ({ ...owner })),
          }
        : undefined;
}

/** Own the reviewed selection and bind every management action to the captured remote session. */
export function createCoordinatedGcManagementView(
    dependencies: CoordinatedGcManagementDependencies
): CoordinatedGcManagementView {
    let latestReview: ActiveReview | undefined;
    const invalidateReview = () => {
        latestReview = undefined;
    };
    const runId = () => dependencies.createRunId?.() ?? crypto.randomUUID();
    const now = () => dependencies.now?.() ?? Date.now();

    return {
        async readStatus() {
            try {
                return await dependencies.readStatus();
            } catch {
                return { kind: "unavailable" };
            }
        },
        async review() {
            invalidateReview();
            const { review, context } = await dependencies.inspect();
            latestReview = {
                preview: review,
                kind: review.kind,
                candidateCount: review.candidateCount,
                context,
                selection: {
                    localDatabaseId: review.localDatabaseId,
                    scope: copyScope(review.scope),
                    candidates: review.candidates.map(({ id, rev }) => ({ id, rev })),
                },
            };
            return review;
        },
        async enrol() {
            invalidateReview();
            return await dependencies.enrol();
        },
        async run(preview) {
            const confirmed = latestReview;
            if (
                !confirmed ||
                confirmed.preview !== preview ||
                (confirmed.kind !== "ready" && confirmed.kind !== "provisional") ||
                confirmed.candidateCount === 0 ||
                confirmed.candidateCount !== confirmed.selection.candidates.length
            ) {
                throw new Error("The Garbage Collection review is unavailable or has no runnable candidates.");
            }
            if (!sameContext(confirmed.context, await dependencies.currentContext(confirmed.context))) {
                invalidateReview();
                throw new Error("The remote or local database changed after the Garbage Collection review.");
            }
            invalidateReview();
            const request: CouchDBGcCollectionRequest = {
                runId: runId(),
                started: now(),
                candidates: confirmed.selection.candidates,
                recheckCandidates: (plan) => dependencies.recheckCandidates(plan, confirmed.selection),
            };
            return await dependencies.collect(request, confirmed.context, confirmed.selection);
        },
        async resume(runId) {
            invalidateReview();
            return await dependencies.resume({
                runId,
                recheckCandidates: (plan) => dependencies.recheckCandidates(plan),
            });
        },
        async cancel(runId) {
            invalidateReview();
            return await dependencies.cancel({ runId });
        },
        async release() {
            invalidateReview();
            return await dependencies.release();
        },
    };
}
