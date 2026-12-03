import {
    publishAppliedDeviceSyncSummary,
    publishDeviceAgreementReport,
    publishDeviceSyncSummary,
    publishDeviceSyncSummaryForReadmission,
    readDeviceSyncSummaries,
    REMOTE_RESOURCE_KINDS,
    type DeviceSyncSummaryEvidence,
    type DeviceSyncSummaryFingerprint,
    type DeviceSyncSummaryParticipant,
    type DeviceSyncSummarySession,
    type DeviceSyncSummaryStore,
    type GcGenerationControl,
} from "@vrtmrz/livesync-commonlib/replication";
import type { RemoteDBSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { IReplicatorService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { Semaphore, withSemaphore } from "octagonal-wheels/concurrency/semaphore";
import { cancelableDelay } from "octagonal-wheels/promises";
import { getCouchDBReplicatorConfigurationIdentity } from "@/common/core/replication/configurationIdentity";
import { withOwnedRemoteResource } from "@/common/core/replication/ownedRemoteResource";
import type { FileReflectionProvenanceStoreFactory } from "@/serviceModules/FileReflectionProvenance";
import {
    openAgreementPointHistory,
    type AgreementComparison,
    type AgreementPointHistory,
    type AgreementPointReader,
} from "./agreementPoints";
import { matchesAgreementMember, membersForAuthority } from "./agreementMembership";
import type { PreparedDeviceObservations } from "./localDeviceRecording";
import type { AgreementReportInspectionOptions, AgreementReportInspectionScope } from "./inspectAgreementReports";
import type { HistoryPinService } from "./historyPinService";
import { pruneExpiredHistoryPins } from "./historyPinTransport";

export type ObservedDeviceSummaries = {
    readonly remoteId: string;
    readonly participants: readonly DeviceSyncSummaryParticipant[];
    /** Historical points witnessed by this observer for the complete enrolment shown in this exchange. */
    readonly readAgreementPoints?: AgreementPointReader;
};

type ObservedAgreementStatus = {
    readonly observerDeviceId: string;
    readonly control: GcGenerationControl | undefined;
};

export type DeviceSyncReadmissionScope = {
    readonly databaseId: string;
    readonly remoteId: string;
    readonly deviceId: string;
    readonly lastAppliedGC: number;
};

export type VerifiedReadmissionPublication = DeviceSyncReadmissionScope & Readonly<DeviceSyncSummaryFingerprint>;

async function prepareSummary(
    view: PreparedDeviceObservations,
    { includeExactReferences }: { includeExactReferences: boolean }
): Promise<Omit<DeviceSyncSummaryEvidence, "lastAppliedGC">> {
    const anchors: DeviceSyncSummaryEvidence["anchors"][number][] = [];
    for await (const anchor of view.branchAnchors()) {
        if (!includeExactReferences) {
            anchors.push({ id: anchor.id, rev: anchor.rev });
            continue;
        }
        const chunkIds = await view.readRevisionReferences(anchor.id, anchor.rev);
        anchors.push(chunkIds !== undefined ? { ...anchor, chunkIds } : anchor);
    }
    return { databaseId: view.databaseId, through: view.through, anchors };
}

// Reuse the owner's verified reads during this exchange. A page PUT must be verified against the remote.
function bindStore(store: DeviceSyncSummaryStore, check: () => void): DeviceSyncSummaryStore {
    const reads = new Map<string, ReturnType<DeviceSyncSummaryStore["read"]>>();
    return {
        read(id) {
            check();
            const previous = reads.get(id);
            if (previous) return previous;
            const read = store.read(id);
            reads.set(id, read);
            return read;
        },
        async prepare(id, payload, rev) {
            check();
            const document = await store.prepare(id, payload, rev);
            return {
                bytes: document.bytes,
                write() {
                    check();
                    reads.delete(id);
                    return document.write();
                },
            };
        },
        remove(id, rev) {
            check();
            reads.delete(id);
            return store.remove(id, rev);
        },
    };
}

function openSummaryIndex(storage: FileReflectionProvenanceStoreFactory) {
    return storage.openSimpleStore<Record<string, DeviceSyncSummaryFingerprint>>("gc-summary-observers-v1");
}

function summaryIndexKey(
    databaseId: string,
    { remoteId, deviceId }: Pick<DeviceSyncSummarySession, "remoteId" | "deviceId">
) {
    return JSON.stringify([databaseId, remoteId, deviceId]);
}

export async function exchangeDeviceSyncSummaries(
    remote: DeviceSyncSummarySession,
    view: PreparedDeviceObservations,
    storage: FileReflectionProvenanceStoreFactory,
    check: () => void
): Promise<ObservedDeviceSummaries> {
    check();
    const session = { ...remote, store: bindStore(remote.store, check) };
    const indexes = openSummaryIndex(storage);
    const key = summaryIndexKey(view.databaseId, remote);
    const previous = (await indexes.get(key)) ?? {};
    const [evidence, lastAppliedGC] = await Promise.all([
        prepareSummary(view, { includeExactReferences: false }),
        remote.readAppliedGC?.(),
    ]);
    check();
    const next = new Map(Object.entries(previous));
    const own = await publishDeviceSyncSummary(
        session,
        { ...evidence, lastAppliedGC: lastAppliedGC ?? null },
        next.get(session.deviceId)
    );
    if (own) next.set(session.deviceId, own);
    const reports = await readDeviceSyncSummaries(session, Object.fromEntries(next));
    check();
    const participants = reports.map(
        (report): DeviceSyncSummaryParticipant =>
            report.status === "verified" &&
            report.deviceId === session.deviceId &&
            (!own || report.evidence.databaseId !== view.databaseId)
                ? { status: "unknown", deviceId: report.deviceId }
                : report
    );
    for (const report of participants) {
        if (report.status === "verified") {
            next.set(report.deviceId, {
                databaseId: report.evidence.databaseId,
                publication: report.publication,
                fingerprint: report.fingerprint,
            });
        }
    }
    const changed = [...next].some(([id, seen]) => {
        const old = previous[id];
        return (
            old?.publication !== seen.publication ||
            old.fingerprint !== seen.fingerprint ||
            old.databaseId !== seen.databaseId
        );
    });
    if (changed) await indexes.set(key, Object.fromEntries(next));
    check();
    return { remoteId: remote.remoteId, participants };
}

async function publishReadmissionSummary(
    remote: DeviceSyncSummarySession,
    view: PreparedDeviceObservations,
    scope: DeviceSyncReadmissionScope,
    storage: FileReflectionProvenanceStoreFactory,
    check: () => void
): Promise<VerifiedReadmissionPublication | undefined> {
    if (remote.remoteId !== scope.remoteId || remote.deviceId !== scope.deviceId) {
        return;
    }
    const indexes = openSummaryIndex(storage);
    const key = summaryIndexKey(view.databaseId, remote);
    const previous = (await indexes.get(key)) ?? {};
    const evidence = await prepareSummary(view, { includeExactReferences: true });
    check();
    const own = await publishDeviceSyncSummaryForReadmission(
        remote,
        { ...evidence, lastAppliedGC: scope.lastAppliedGC },
        Object.prototype.hasOwnProperty.call(previous, scope.deviceId) ? previous[scope.deviceId] : undefined,
        check
    );
    check();
    if (!own || own.databaseId !== scope.databaseId) {
        return;
    }
    await indexes.set(key, { ...previous, [scope.deviceId]: own });
    check();
    return { ...scope, ...own };
}

async function publishObservedHistory(
    remote: DeviceSyncSummarySession,
    view: PreparedDeviceObservations,
    history: AgreementPointHistory,
    checkAuthority: () => Promise<boolean>,
    check: () => void
): Promise<"complete" | "partial" | "stale"> {
    const report = await history.exportReport(check, async (id, revision, qualified) => {
        if (qualified) {
            return;
        }
        return await view.readRevisionReferences(id, revision);
    });
    if (!(await checkAuthority())) return "stale";
    check();
    const stored = await publishDeviceAgreementReport({ ...remote, store: bindStore(remote.store, check) }, report);
    check();
    return stored ? report.coverage : "partial";
}

export function createDeviceSummaryExchange(
    getPrepared: () => PreparedDeviceObservations | undefined,
    settings: () => RemoteDBSettings,
    replicator: Pick<IReplicatorService, "createRemoteResource">,
    storage: FileReflectionProvenanceStoreFactory,
    reportFailure: (message: string) => void,
    historyPins: HistoryPinService
) {
    const publishing = Semaphore(1);
    let retired = 0;
    let backgroundEpoch = 0;
    let running = false;
    let pending = false;
    let timer: ReturnType<typeof cancelableDelay> | undefined;
    let observed: ObservedDeviceSummaries | undefined;
    let recorded: AgreementComparison | undefined;
    let publishedReport: string | undefined;
    let acknowledged: { key: string; generation: number } | undefined;

    function captureConnection(checkCurrent: () => void) {
        const epoch = retired;
        const snapshot = { ...settings() };
        const identity = getCouchDBReplicatorConfigurationIdentity(snapshot);
        return {
            snapshot,
            check: () => {
                checkCurrent();
                if (epoch !== retired || getCouchDBReplicatorConfigurationIdentity(settings()) !== identity) {
                    throw new Error("Device Sync Summary exchange retired");
                }
            },
        };
    }

    async function withSummarySession<T>(
        { snapshot, check }: ReturnType<typeof captureConnection>,
        use: (remote: DeviceSyncSummarySession) => Promise<T>
    ): Promise<T | undefined> {
        check();
        const resource = await replicator.createRemoteResource(REMOTE_RESOURCE_KINDS.DEVICE_SYNC_SUMMARIES, snapshot);
        if (!resource) {
            return;
        }
        return await withOwnedRemoteResource(resource, (owned) => {
            check();
            return owned.withSession((remote) => {
                check();
                return use(remote);
            });
        });
    }

    async function refresh(remote: DeviceSyncSummarySession, view: PreparedDeviceObservations, check: () => void) {
        const [reports, authority] = await Promise.all([
            exchangeDeviceSyncSummaries(remote, view, storage, check),
            remote.readAgreementAuthority?.().catch((): undefined => undefined),
        ]);
        check();
        const members = authority && membersForAuthority(authority, remote, reports.participants);
        if (
            authority &&
            (!authority.gc || authority.gc.state === "open") &&
            remote.deviceIds.includes(remote.deviceId)
        ) {
            try {
                await historyPins.exchange(remote, view, check);
            } catch {
                check();
                reportFailure("History Pins could not be exchanged with this remote.");
            }
        }
        if (remote.readAgreementAuthority && !members) {
            recorded = undefined;
            publishedReport = undefined;
            return reports;
        }
        let read: AgreementPointReader;
        try {
            const history = await openAgreementPointHistory(
                storage,
                remote,
                view.databaseId,
                reports.participants,
                members
            );
            check();
            if (!history) return reports;
            const comparison = await history.record(check, view.isDescendant, recorded, view.readRevisionReferences);
            check();
            recorded = comparison;
            read = history.read;
            const owner = reports.participants.find((participant) => participant.deviceId === remote.deviceId);
            if (authority && owner?.status === "verified") {
                const binding = JSON.stringify([comparison.scopeDigest, owner.publication, owner.fingerprint]);
                if (comparison.changed || publishedReport !== binding) {
                    publishedReport = undefined;
                    const result = await publishObservedHistory(
                        remote,
                        view,
                        history,
                        async () => {
                            const current = await remote.readAgreementAuthority?.();
                            return (
                                current?.revision === authority.revision &&
                                !!membersForAuthority(current, remote, reports.participants)
                            );
                        },
                        check
                    );
                    if (result === "stale") {
                        recorded = undefined;
                        return reports;
                    }
                    if (result === "complete") publishedReport = binding;
                }
            }
        } catch {
            check();
            recorded = undefined;
            publishedReport = undefined;
            reportFailure("The local agreement points could not be updated.");
            return reports;
        }

        const snapshot: ObservedDeviceSummaries = {
            ...reports,
            async readAgreementPoints(id) {
                if (observed !== snapshot) return;
                const points = await read(id);
                if (observed === snapshot) return points;
            },
        };
        return snapshot;
    }

    async function run() {
        if (running || !pending || timer !== undefined) {
            return;
        }
        pending = false;
        const epoch = backgroundEpoch;
        const connection = captureConnection(() => {
            if (epoch !== backgroundEpoch) {
                throw new Error("Background Device Sync Summary exchange retired");
            }
        });
        running = true;
        try {
            await withSemaphore(publishing, async () => {
                connection.check();
                const view = getPrepared();
                if (!view) {
                    return;
                }
                observed = undefined;
                const result = await withSummarySession(connection, (remote) =>
                    refresh(remote, view, connection.check)
                );
                connection.check();
                observed = result;
            });
        } catch {
            if (backgroundEpoch === epoch) {
                reportFailure("Device Sync Summaries could not be refreshed.");
            }
        } finally {
            running = false;
            void run();
        }
    }

    async function publishForReadmission(
        request: DeviceSyncReadmissionScope,
        checkCurrent: () => void,
        getReadmissionView: () => Promise<PreparedDeviceObservations | undefined>
    ): Promise<VerifiedReadmissionPublication | undefined> {
        const scope = { ...request };
        if (!Number.isSafeInteger(scope.lastAppliedGC) || scope.lastAppliedGC < 0) {
            return;
        }
        try {
            const connection = captureConnection(checkCurrent);
            const receipt = await withSemaphore(publishing, async () => {
                connection.check();
                const view = await getReadmissionView();
                connection.check();
                if (!view || view.databaseId !== scope.databaseId) {
                    return;
                }
                return await withSummarySession(connection, (remote) =>
                    publishReadmissionSummary(remote, view, scope, storage, connection.check)
                );
            });
            connection.check();
            return receipt;
        } catch {
            return;
        }
    }

    async function acknowledgeAppliedGeneration(
        scope: DeviceSyncReadmissionScope,
        checkCurrent: () => void,
        getView: () => Promise<PreparedDeviceObservations | undefined>
    ) {
        const connection = captureConnection(checkCurrent);
        const key = summaryIndexKey(scope.databaseId, scope);
        await withSemaphore(publishing, async () => {
            connection.check();
            if (acknowledged?.key === key && acknowledged.generation === scope.lastAppliedGC) return;
            await withSummarySession(connection, async (remote) => {
                if (
                    remote.remoteId !== scope.remoteId ||
                    remote.deviceId !== scope.deviceId ||
                    (await remote.readAppliedGC?.()) !== scope.lastAppliedGC
                )
                    return;
                connection.check();
                const indexes = openSummaryIndex(storage);
                const previous = (await indexes.get(key)) ?? {};
                const own = await publishAppliedDeviceSyncSummary(
                    { ...remote, store: bindStore(remote.store, connection.check) },
                    scope,
                    async () => {
                        const view = await getView();
                        if (!view || view.databaseId !== scope.databaseId) {
                            throw new Error("The local database changed during GC acknowledgement.");
                        }
                        return prepareSummary(view, { includeExactReferences: false });
                    },
                    Object.prototype.hasOwnProperty.call(previous, scope.deviceId)
                        ? previous[scope.deviceId]
                        : undefined
                );
                connection.check();
                if (!own) return;
                await indexes.set(key, { ...previous, [scope.deviceId]: own });
                connection.check();
                acknowledged = { key, generation: scope.lastAppliedGC };
            });
        });
    }

    function retireBackground() {
        backgroundEpoch++;
        timer?.cancel();
        timer = undefined;
        pending = false;
        observed = undefined;
        recorded = undefined;
        publishedReport = undefined;
    }

    function getObserved(admitted?: VerifiedReadmissionPublication): ObservedDeviceSummaries | undefined {
        if (!admitted || !observed) {
            return observed;
        }
        if (observed.remoteId !== admitted.remoteId) {
            return;
        }
        const returning = observed.participants.find((peer) => peer.deviceId === admitted.deviceId);
        if (returning && matchesAgreementMember(returning, { ...admitted, floor: admitted })) {
            const read = observed.readAgreementPoints;
            const agreements = recorded?.settled;
            if (!read || !agreements) return observed;
            // Stored points predate this floor or have unknown witness publications. Count a fresh agreement here.
            return {
                ...observed,
                async readAgreementPoints(id) {
                    const revision = agreements.get(id);
                    if (revision && (await read(id))?.latest === revision) return { latest: revision };
                },
            };
        }
        return {
            remoteId: observed.remoteId,
            participants: observed.participants.map((peer) =>
                peer === returning ? { status: "unknown", deviceId: peer.deviceId } : peer
            ),
        };
    }

    return {
        async readAgreementStatus(checkCurrent: () => void): Promise<ObservedAgreementStatus | undefined> {
            const connection = captureConnection(checkCurrent);
            const status = await withSummarySession(connection, async (remote) => {
                if (typeof remote.deviceId !== "string" || remote.deviceId.length === 0) {
                    return;
                }
                if (!remote.readAgreementAuthority) {
                    return;
                }
                const authority = await remote.readAgreementAuthority();
                connection.check();
                return { observerDeviceId: remote.deviceId, control: authority.gc };
            });
            connection.check();
            return status;
        },
        request(delay = 0) {
            pending = true;
            if (delay) {
                if (timer) return;
                const scheduled = cancelableDelay(delay);
                timer = scheduled;
                void scheduled.promise.then(() => {
                    if (timer !== scheduled) return;
                    timer = undefined;
                    void run();
                });
                return;
            }
            timer?.cancel();
            timer = undefined;
            void run();
        },
        retire() {
            retired++;
            acknowledged = undefined;
            retireBackground();
        },
        retireBackground,
        getObserved,
        publishForReadmission,
        acknowledgeAppliedGeneration,
        async pruneExpiredPins(scope: AgreementReportInspectionScope, runId: string, checkCurrent: () => void) {
            const connection = captureConnection(checkCurrent);
            await withSummarySession(connection, async (remote) => {
                if (remote.remoteId !== scope.remoteId || remote.deviceId !== scope.observerDeviceId) return;
                const authority = await remote.readAgreementAuthority?.();
                const lock = authority?.gc;
                if (
                    !lock ||
                    (lock.state !== "preparing" && lock.state !== "reconciling") ||
                    lock.owner !== remote.deviceId ||
                    lock.runId !== runId ||
                    authority.revision !== scope.controlRevision
                )
                    return;
                const now = Date.now();
                for (const member of scope.members) {
                    connection.check();
                    await pruneExpiredHistoryPins(remote, member, now, connection.check);
                }
            });
        },
        async inspectRemote(
            options: Omit<AgreementReportInspectionOptions, "readPreviousSummaries" | "withSession">,
            databaseId: string,
            checkCurrent: () => void
        ) {
            const connection = captureConnection(checkCurrent);
            const fingerprints = openSummaryIndex(storage);
            const { inspectAgreementReports } = await import("./inspectAgreementReports");
            return await inspectAgreementReports({
                ...options,
                readPreviousSummaries: (remote) => fingerprints.get(summaryIndexKey(databaseId, remote)),
                readHistoryPins: (remote, members) => historyPins.forInspection(remote, members, connection.check),
                async readLocalAgreementHistory(remote, participants, members) {
                    const history = await openAgreementPointHistory(storage, remote, databaseId, participants, members);
                    connection.check();
                    if (history) {
                        return async (id, revision) => {
                            connection.check();
                            const references = await history.readRevisionReferences(id, revision);
                            connection.check();
                            return references;
                        };
                    }
                },
                withSession: async (use) => {
                    const value = await withSummarySession(connection, async (remote) => {
                        const result = await use(remote);
                        connection.check();
                        return { result };
                    });
                    if (!value) throw new Error("The remote is unavailable for Garbage Collection inspection.");
                    return value.result;
                },
            });
        },
    };
}
