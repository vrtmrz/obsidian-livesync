import type { AgreementRevisionReferenceReader } from "./agreementPoints";
import { matchesAgreementMember } from "./agreementMembership";
import type { HistoryPin } from "./historyPins";
import { protectHistoryPinChunks } from "./historyPinProtection";
import {
    inspectChunkCandidates,
    type ChunkCandidateFileEvidence,
    type ChunkCandidateOptions,
    type ChunkCandidateParticipant,
    type ChunkCandidateResult,
} from "@vrtmrz/livesync-commonlib/diagnostics";
import {
    readDeviceAgreementReports,
    readDeviceSyncSummaries,
    type DeviceAgreementMember,
    type DeviceAgreementReport,
    type DeviceSyncSummaryFingerprint,
    type DeviceSyncSummaryParticipant,
    type DeviceSyncSummaryResource,
    type DeviceSyncSummarySession,
    type GcGenerationControl,
} from "@vrtmrz/livesync-commonlib/replication";

type VerifiedSummary = Extract<DeviceSyncSummaryParticipant, { status: "verified" }>;
type OwnerEdition = DeviceSyncSummaryFingerprint & { deviceId: string };

export interface AgreementReportInspectionScope {
    readonly remoteId: string;
    readonly observerDeviceId: string;
    /** A null revision confirms pre-GC absence. An undefined revision indicates unavailable authority. */
    readonly controlRevision: string | null | undefined;
    readonly control: GcGenerationControl | undefined;
    readonly membershipVerified: boolean;
    readonly deviceIds: readonly string[];
    readonly members: readonly DeviceAgreementMember[];
    readonly owners: readonly OwnerEdition[];
}

export interface DevicePendingReferences {
    readonly deviceId: string;
    readonly chunkIds: readonly string[];
    readonly coverage: "complete" | "partial";
    /** A complete local leaf scan is positive evidence, not proof that no work is pending. */
    readonly localObservation?: "complete" | "partial";
}

export interface PlannedCollectionParticipant {
    readonly deviceId: string;
    readonly historyCoverage: "complete" | "partial";
    readonly pendingCoverage: "complete" | "partial";
    readonly pendingChunkIds: readonly string[];
    readonly localObservation?: "complete" | "partial";
    readonly lastAppliedGC: number | null | undefined;
}

/** Evidence for the explicit 'if recoverable under lock' projection. */
export interface PlannedCollectionEvidence {
    readonly scope?: AgreementReportInspectionScope;
    readonly participants: readonly PlannedCollectionParticipant[];
    readonly historyComplete: boolean;
    readonly pendingComplete: boolean;
    readonly localObservationComplete: boolean;
    readonly stable: boolean;
    readonly projectableCandidateIds: readonly string[];
    readonly changedParticipants: readonly (string | undefined)[];
}

export interface AgreementReportInspectionResult extends ChunkCandidateResult {
    /** Present only when the caller explicitly asks for a collection-plan projection. */
    readonly planned?: PlannedCollectionEvidence;
}

export interface AgreementReportInspectionOptions extends Pick<
    ChunkCandidateOptions,
    "source" | "range" | "signal" | "readMissingRevisionReferences"
> {
    /** Open a fresh session on the same remote as the diagnostic source for each read. */
    withSession: DeviceSyncSummaryResource["withSession"];
    /** Read previously verified Head editions for this session's local database and remote. */
    readPreviousSummaries?: (
        session: DeviceSyncSummarySession
    ) => Promise<Readonly<Record<string, DeviceSyncSummaryFingerprint>> | undefined>;
    readLocalAgreementHistory?: (
        session: DeviceSyncSummarySession,
        participants: readonly DeviceSyncSummaryParticipant[],
        members: readonly DeviceAgreementMember[]
    ) => Promise<AgreementRevisionReferenceReader | undefined>;
    readHistoryPins?: (
        session: DeviceSyncSummarySession,
        members: readonly DeviceAgreementMember[]
    ) => Promise<readonly HistoryPin[]>;
    /** Independently verify unsent and in-flight references for the supplied scope. */
    readPendingReferences?: (
        scope: AgreementReportInspectionScope
    ) => Promise<readonly DevicePendingReferences[] | undefined>;
    /** Preserve the conservative diagnostic and attach a separate plan projection. */
    plannedCollection?: boolean;
}

function sameEdition(left?: DeviceSyncSummaryFingerprint, right?: DeviceSyncSummaryFingerprint): boolean {
    return (
        left?.databaseId === right?.databaseId &&
        left?.publication === right?.publication &&
        left?.fingerprint === right?.fingerprint
    );
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length && left.every((id, index) => id === right[index]);
}

function sameMembers(
    left: readonly DeviceAgreementMember[],
    right: ReadonlyMap<string, DeviceAgreementMember>
): boolean {
    const ids = new Set(left.map(({ deviceId }) => deviceId));
    return (
        ids.size === left.length &&
        left.length === right.size &&
        left.every(({ deviceId, databaseId, floor }) => {
            const other = right.get(deviceId);
            return (
                other !== undefined &&
                other.databaseId === databaseId &&
                floor?.publication === other.floor?.publication &&
                floor?.fingerprint === other.floor?.fingerprint &&
                floor?.lastAppliedGC === other.floor?.lastAppliedGC
            );
        })
    );
}

function readIfAvailable<T>(read: () => Promise<T>): Promise<T | undefined> {
    return Promise.resolve()
        .then(read)
        .catch((): undefined => undefined);
}

async function readObserverEvidence(options: AgreementReportInspectionOptions, includeLocalEvidence = false) {
    return await readIfAvailable(() =>
        options.withSession(async (session) => {
            const [authority, prior] = await Promise.all([
                readIfAvailable(async () => await session.readAgreementAuthority?.()),
                readIfAvailable(async () => ({ summaries: await options.readPreviousSummaries?.(session) })),
            ]);
            const expected = authority?.members;
            const previous = prior?.summaries;
            const minimums = previous && new Map(Object.entries(previous));
            for (const { deviceId, databaseId } of expected ?? []) {
                if (minimums && minimums.get(deviceId)?.databaseId !== databaseId) {
                    // The control record identifies a replacement physical database with a separate Head sequence.
                    minimums.delete(deviceId);
                }
            }

            const [participants, reportRows] = await Promise.all([
                readIfAvailable(() => readDeviceSyncSummaries(session, minimums && Object.fromEntries(minimums))),
                readIfAvailable(() => readDeviceAgreementReports(session)),
            ]);
            const summaries = new Map<string, VerifiedSummary>();
            for (const summary of participants ?? []) {
                if (summary.status === "verified") {
                    summaries.set(summary.deviceId, summary);
                }
            }
            const owners = [...summaries.values()].map(({ deviceId, databaseId, publication, fingerprint }) => ({
                deviceId,
                databaseId,
                publication,
                fingerprint,
            }));
            const members = new Map<string, DeviceAgreementMember>();
            const observedMembers: readonly DeviceAgreementMember[] = expected ?? owners;
            for (const { deviceId, databaseId, floor } of observedMembers) {
                members.set(deviceId, { deviceId, databaseId, ...(floor && { floor: { ...floor } }) });
            }
            const milestoneIds = new Set(session.deviceIds);
            const authorityIds = new Set(authority?.deviceIds);
            const deviceIds = [...new Set([...milestoneIds, ...authorityIds, ...members.keys()])].sort();
            const beforeAnyGC = authority?.revision === null;
            const membershipVerified =
                !!session.remoteId &&
                milestoneIds.has(session.deviceId) &&
                milestoneIds.size === session.deviceIds.length &&
                authority !== undefined &&
                prior !== undefined &&
                authorityIds.size === authority.deviceIds.length &&
                authorityIds.size === deviceIds.length &&
                milestoneIds.size === deviceIds.length &&
                (beforeAnyGC ? expected === undefined : expected?.length === members.size) &&
                members.size === deviceIds.length &&
                deviceIds.every((deviceId) => {
                    const summary = summaries.get(deviceId);
                    const member = members.get(deviceId);
                    return (
                        !!summary &&
                        !!member &&
                        (!beforeAnyGC || summary.evidence.lastAppliedGC === null) &&
                        matchesAgreementMember(summary, member)
                    );
                });
            const reports = new Map(reportRows?.map((row) => [row.deviceId, row]));
            const scope: AgreementReportInspectionScope = {
                remoteId: session.remoteId,
                observerDeviceId: session.deviceId,
                controlRevision: authority?.revision,
                control: authority?.gc,
                membershipVerified,
                deviceIds,
                members: [...members.values()],
                owners,
            };
            const pins =
                includeLocalEvidence && options.readHistoryPins
                    ? await readIfAvailable(() => options.readHistoryPins!(session, scope.members))
                    : undefined;
            const localHistory =
                includeLocalEvidence && participants && membershipVerified
                    ? await readIfAvailable(async () =>
                          options.readLocalAgreementHistory?.(session, participants, scope.members)
                      )
                    : undefined;
            return {
                scope,
                members,
                membershipVerified,
                summaries,
                reports,
                deviceId: session.deviceId,
                pins,
                localHistory,
            };
        })
    );
}

type ObserverEvidence = NonNullable<Awaited<ReturnType<typeof readObserverEvidence>>>;

async function readPending(
    read: AgreementReportInspectionOptions["readPendingReferences"],
    scope: AgreementReportInspectionScope
) {
    const known = new Set(scope.deviceIds);
    const devices = new Map<string, DevicePendingReferences>();
    let onlyExpectedDevices = true;
    for (const { deviceId, chunkIds, coverage, localObservation } of (await readIfAvailable(
        async () => await read?.(scope)
    )) ?? []) {
        if (!known.has(deviceId)) {
            onlyExpectedDevices = false;
            continue;
        }
        const previous = devices.get(deviceId);
        devices.set(deviceId, {
            deviceId,
            coverage: previous ? "partial" : coverage,
            chunkIds: [...new Set([...(previous?.chunkIds ?? []), ...chunkIds])].sort(),
            ...(previous?.localObservation !== undefined || localObservation !== undefined
                ? {
                      localObservation:
                          previous === undefined
                              ? localObservation
                              : previous.localObservation === "complete" && localObservation === "complete"
                                ? "complete"
                                : "partial",
                  }
                : {}),
        });
    }
    return { devices, onlyExpectedDevices };
}

type PendingEvidence = Awaited<ReturnType<typeof readPending>>;

function joinFiles(
    summary: VerifiedSummary | undefined,
    report: DeviceAgreementReport | undefined,
    qualifies: boolean
): ChunkCandidateFileEvidence[] {
    const files = new Map<string, ChunkCandidateFileEvidence>();
    for (const { id, rev, chunkIds } of summary?.evidence.anchors ?? []) {
        files.set(id, { id, anchor: rev, ...(chunkIds !== undefined && { revisions: [{ revision: rev, chunkIds }] }) });
    }
    for (const { id, agreements, revisions } of report?.files ?? []) {
        const file = files.get(id) ?? { id };
        const protection = [...(file.revisions ?? []), ...(revisions ?? [])];
        if (qualifies) {
            file.agreements = agreements;
        } else if (agreements) {
            protection.push({ revision: agreements.latest });
            if (agreements.previous !== undefined) {
                protection.push({ revision: agreements.previous });
            }
        }
        if (protection.length > 0) {
            file.revisions = protection;
        }
        files.set(id, file);
    }
    return [...files.values()];
}

function participantEvidence(evidence: ObserverEvidence, pending: PendingEvidence): ChunkCandidateParticipant[] {
    return evidence.scope.deviceIds.map((id) => {
        const { matchingSummary, matchingReport, qualifies } = observerHistory(evidence, id);
        const references = pending.devices.get(id);
        const complete = qualifies && pending.onlyExpectedDevices && references?.coverage === "complete";
        return {
            id,
            evidence: {
                coverage: { status: complete ? "complete" : "partial" },
                files: joinFiles(matchingSummary, matchingReport, qualifies),
                pendingChunkIds: references?.chunkIds,
            },
        };
    });
}

function observerHistory(evidence: ObserverEvidence, id: string) {
    const member = evidence.members.get(id);
    const summary = evidence.summaries.get(id);
    const report = evidence.reports.get(id)?.report;
    const databaseId = member?.databaseId ?? summary?.databaseId;
    const matchingSummary = summary?.databaseId === databaseId ? summary : undefined;
    const matchingReport = databaseId === undefined || report?.owner.databaseId === databaseId ? report : undefined;
    const qualifies =
        evidence.membershipVerified &&
        matchingReport?.coverage === "complete" &&
        matchingSummary !== undefined &&
        sameEdition(matchingReport.owner, matchingSummary) &&
        sameMembers(matchingReport.members, evidence.members);
    return { matchingSummary, matchingReport, qualifies };
}

function changedObservers(
    before: ObserverEvidence,
    after: ObserverEvidence | undefined,
    priorPending: PendingEvidence,
    currentPending: PendingEvidence
): (string | undefined)[] {
    if (
        !after ||
        after.scope.remoteId !== before.scope.remoteId ||
        after.scope.controlRevision !== before.scope.controlRevision ||
        after.deviceId !== before.deviceId ||
        after.membershipVerified !== before.membershipVerified ||
        !sameMembers(after.scope.members, before.members) ||
        !sameIds(after.scope.deviceIds, before.scope.deviceIds) ||
        currentPending.onlyExpectedDevices !== priorPending.onlyExpectedDevices
    ) {
        return [undefined];
    }
    return before.scope.deviceIds.filter((id) => {
        const beforePending = priorPending.devices.get(id);
        const afterPending = currentPending.devices.get(id);
        return (
            !sameEdition(before.summaries.get(id), after.summaries.get(id)) ||
            before.reports.get(id)?.edition !== after.reports.get(id)?.edition ||
            beforePending?.coverage !== afterPending?.coverage ||
            beforePending?.localObservation !== afterPending?.localObservation ||
            !sameIds(beforePending?.chunkIds ?? [], afterPending?.chunkIds ?? [])
        );
    });
}

function plannedCollectionEvidence(
    result: ChunkCandidateResult,
    before: ObserverEvidence | undefined,
    pending: PendingEvidence | undefined,
    after: ObserverEvidence | undefined,
    currentPending: PendingEvidence | undefined,
    changedParticipants: readonly (string | undefined)[]
): PlannedCollectionEvidence {
    const current = currentPending ?? pending;
    const participants = before
        ? before.scope.deviceIds.map((deviceId): PlannedCollectionParticipant => {
              const { qualifies, matchingSummary } = observerHistory(before, deviceId);
              const references = current?.devices.get(deviceId);
              return {
                  deviceId,
                  historyCoverage: qualifies ? "complete" : "partial",
                  pendingCoverage: references?.coverage ?? "partial",
                  pendingChunkIds: references?.chunkIds ?? [],
                  ...(references?.localObservation !== undefined && {
                      localObservation: references.localObservation,
                  }),
                  lastAppliedGC: matchingSummary?.evidence.lastAppliedGC,
              };
          })
        : [];
    const historyComplete =
        before !== undefined &&
        after !== undefined &&
        before.membershipVerified &&
        after.membershipVerified &&
        participants.every(({ historyCoverage }) => historyCoverage === "complete") &&
        sameMembers(before.scope.members, new Map(after.scope.members.map((member) => [member.deviceId, member]))) &&
        sameIds(before.scope.deviceIds, after.scope.deviceIds);
    const pendingComplete =
        current !== undefined &&
        current.onlyExpectedDevices &&
        participants.every(({ pendingCoverage }) => pendingCoverage === "complete");
    const localObserver = participants.find(({ deviceId }) => deviceId === before?.scope.observerDeviceId);
    const localObservationComplete = localObserver?.localObservation === "complete";
    const onlyPendingCoverageIssues =
        result.issues.length > 0 && result.issues.every(({ reason }) => reason === "participant-coverage");
    const stable =
        changedParticipants.length === 0 &&
        (result.status === "complete" || (result.status === "partial" && onlyPendingCoverageIssues)) &&
        result.coverage.enumerationComplete &&
        !result.coverage.changedDuringRun &&
        result.issues.every(({ reason }) => reason === "participant-coverage");
    const projectable = historyComplete && localObservationComplete && stable && current?.onlyExpectedDevices === true;
    const projectableCandidateIds = !projectable
        ? []
        : [...new Set(pendingComplete ? result.candidates : [...result.candidates, ...result.held])].sort();
    return {
        ...(before && { scope: before.scope }),
        participants,
        historyComplete,
        pendingComplete,
        localObservationComplete,
        stable,
        projectableCandidateIds,
        changedParticipants,
    };
}

/** Inspect the remote using one independently verified history slot per enrolled observer. */
export async function inspectAgreementReports(
    options: AgreementReportInspectionOptions
): Promise<AgreementReportInspectionResult> {
    const { source, range, signal, readPendingReferences } = options;
    const before = signal?.aborted ? undefined : await readObserverEvidence(options, true);
    const localHistory = before?.localHistory;
    const readMissingRevisionReferences = localHistory
        ? async (id: string, revision: string) =>
              (await readIfAvailable(() => localHistory(id, revision))) ??
              (await options.readMissingRevisionReferences?.(id, revision))
        : options.readMissingRevisionReferences;
    const pending = before && (await readPending(readPendingReferences, before.scope));
    const participants = before && pending ? participantEvidence(before, pending) : undefined;
    let result = await inspectChunkCandidates({
        source,
        range,
        signal,
        readMissingRevisionReferences,
        participants: participants?.length ? participants : undefined,
    });
    if (before?.pins?.length && !signal?.aborted) {
        try {
            result = await protectHistoryPinChunks(
                result,
                before.pins,
                source,
                readMissingRevisionReferences,
                signal,
                participants
            );
        } catch (error) {
            if (!signal?.aborted) throw error;
        }
    }
    if (!before || !pending) {
        if (!options.plannedCollection) return result;
        return {
            ...result,
            planned: plannedCollectionEvidence(result, before, pending, undefined, undefined, [undefined]),
        };
    }

    // Reopen the session to check current Milestone membership and owner editions without an exchange cache.
    const currentPending = signal?.aborted ? pending : await readPending(readPendingReferences, before.scope);
    const after = signal?.aborted ? undefined : await readObserverEvidence(options);
    const changes = signal?.aborted ? [] : changedObservers(before, after, pending, currentPending);
    if (changes.length === 0 && !signal?.aborted) {
        if (!options.plannedCollection) return result;
        return {
            ...result,
            planned: plannedCollectionEvidence(result, before, pending, after, currentPending, changes),
        };
    }
    const extraProtection = new Set([...currentPending.devices.values()].flatMap(({ chunkIds }) => chunkIds));
    const protectedIds = [...result.protected];
    const held: string[] = [];
    for (const id of [...result.held, ...result.candidates]) {
        (extraProtection.has(id) ? protectedIds : held).push(id);
    }
    const partial: ChunkCandidateResult = {
        ...result,
        status: signal?.aborted ? "cancelled" : result.status === "failed" ? "failed" : "partial",
        protected: protectedIds.sort(),
        candidates: [],
        held: held.sort(),
        issues: [
            ...result.issues,
            ...changes.map((participant) => ({ reason: "participant-coverage", participant, scope: "all" }) as const),
        ],
    };
    if (!options.plannedCollection) return partial;
    return {
        ...partial,
        planned: plannedCollectionEvidence(partial, before, pending, after, currentPending, changes),
    };
}
