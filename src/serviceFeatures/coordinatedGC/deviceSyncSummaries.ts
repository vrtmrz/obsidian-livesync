import { deviceScopeKey } from "./deviceScope";
import {
    publishAppliedDeviceSyncSummary,
    readDeviceSyncSummaries,
    REMOTE_RESOURCE_KINDS,
    type DeviceSyncSummarySession,
    type GcGenerationControl,
} from "@vrtmrz/livesync-commonlib/replication";
import type { RemoteDBSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { IReplicatorService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { Semaphore, withSemaphore } from "octagonal-wheels/concurrency/semaphore";
import { getCouchDBReplicatorConfigurationIdentity } from "@/common/core/replication/configurationIdentity";
import { withOwnedRemoteResource } from "@/common/core/replication/ownedRemoteResource";
import type { FileReflectionProvenanceStoreFactory } from "@/serviceModules/FileReflectionProvenance";
import { openAgreementPointHistory, type AgreementComparison, type AgreementPointReader } from "./agreementPoints";
import { membersForAuthority } from "./agreementMembership";
import type { PreparedDeviceObservations } from "./localDeviceRecording";
import type { AgreementReportInspectionOptions, AgreementReportInspectionScope } from "./inspectAgreementReports";
import type { HistoryPinService } from "./historyPinService";
import { pruneExpiredHistoryPins } from "./historyPinTransport";

import {
    observedForReadmission,
    type DeviceSyncReadmissionScope,
    type ObservedDeviceSummaries,
    type VerifiedReadmissionPublication,
} from "./deviceSyncSummaries.observed";
import {
    bindStore,
    exchangeDeviceSyncSummaries,
    openSummaryIndex,
    prepareSummary,
    publishObservedHistory,
    publishReadmissionSummary,
} from "./deviceSyncSummaries.publication";

export type {
    DeviceSyncReadmissionScope,
    ObservedDeviceSummaries,
    VerifiedReadmissionPublication,
} from "./deviceSyncSummaries.observed";
export { exchangeDeviceSyncSummaries } from "./deviceSyncSummaries.publication";

type ObservedAgreementStatus = {
    readonly observerDeviceId: string;
    readonly control: GcGenerationControl | undefined;
};

export function createDeviceSummaryExchange(
    settings: () => RemoteDBSettings,
    replicator: Pick<IReplicatorService, "createRemoteResource">,
    storage: FileReflectionProvenanceStoreFactory,
    reportFailure: (message: string) => void,
    historyPins: HistoryPinService
) {
    const publishing = Semaphore(1);
    let retired = 0;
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

    async function exchange(
        checkCurrent: () => void,
        openVerifiedPrefix: () => Promise<PreparedDeviceObservations | undefined>
    ) {
        const connection = captureConnection(checkCurrent);
        await withSemaphore(publishing, async () => {
            connection.check();
            const view = await openVerifiedPrefix();
            connection.check();
            if (!view) {
                return;
            }
            observed = undefined;
            const result = await withSummarySession(connection, (remote) => refresh(remote, view, connection.check));
            connection.check();
            observed = result;
        });
    }

    async function publishForReadmission(
        request: DeviceSyncReadmissionScope,
        checkCurrent: () => void,
        getReadmissionView: () => PreparedDeviceObservations | undefined
    ): Promise<VerifiedReadmissionPublication | undefined> {
        const scope = { ...request };
        if (!Number.isSafeInteger(scope.lastAppliedGC) || scope.lastAppliedGC < 0) {
            return;
        }
        try {
            const connection = captureConnection(checkCurrent);
            const receipt = await withSemaphore(publishing, async () => {
                connection.check();
                const view = getReadmissionView();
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
        const key = deviceScopeKey(scope.databaseId, scope);
        return await withSemaphore(publishing, async () => {
            connection.check();
            if (acknowledged?.key === key && acknowledged.generation === scope.lastAppliedGC) return;
            return await withSummarySession(connection, async (remote) => {
                if (
                    remote.remoteId !== scope.remoteId ||
                    remote.deviceId !== scope.deviceId ||
                    !remote.deviceIds.includes(scope.deviceId) ||
                    (await remote.readAppliedGC?.()) !== scope.lastAppliedGC
                )
                    return;
                connection.check();
                const indexes = openSummaryIndex(storage);
                const previous = (await indexes.get(key)) ?? {};
                const store = bindStore(remote.store, connection.check);
                const own = await publishAppliedDeviceSyncSummary(
                    { ...remote, store },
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
                const [verified] = await readDeviceSyncSummaries(
                    { ...remote, store, deviceIds: [scope.deviceId] },
                    { [scope.deviceId]: own }
                );
                connection.check();
                if (verified?.status !== "verified" || verified.evidence.lastAppliedGC !== scope.lastAppliedGC) {
                    return;
                }
                try {
                    await indexes.set(key, { ...previous, [scope.deviceId]: own });
                } catch {
                    connection.check();
                    reportFailure("The verified GC acknowledgement could not be recorded locally.");
                }
                connection.check();
                acknowledged = { key, generation: scope.lastAppliedGC };
                return true;
            });
        });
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
        exchange,
        retire() {
            retired++;
            acknowledged = undefined;
            observed = undefined;
            recorded = undefined;
            publishedReport = undefined;
        },
        getObserved: (admitted?: VerifiedReadmissionPublication) =>
            observedForReadmission(observed, recorded?.settled, admitted),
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
                readPreviousSummaries: (remote) => fingerprints.get(deviceScopeKey(databaseId, remote)),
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

export type DeviceSummaryExchange = ReturnType<typeof createDeviceSummaryExchange>;
