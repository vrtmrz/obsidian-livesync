import {
    publishDeviceAgreementReport,
    type DeviceAgreementAuthority,
    type DeviceAgreementMember,
    type DeviceSyncSummaryParticipant,
    type DeviceSyncSummarySession,
} from "@vrtmrz/livesync-commonlib/replication";
import type { FileReflectionProvenanceStoreFactory } from "@/serviceModules/FileReflectionProvenance";
import { membersForAuthority } from "./agreementMembership";
import {
    openAgreementPointHistory,
    type AgreementComparison,
    type AgreementPointHistory,
    type AgreementPointReader,
} from "./agreementPoints";
import type { PreparedDeviceObservations } from "./deviceObservations.types";
import {
    observedForReadmission,
    type DeviceSummaryEditions,
    type ObservedDeviceSummaries,
    type VerifiedReadmissionPublication,
} from "./deviceSyncSummaries.observed";
import { bindStore } from "./deviceSyncSummaries.publication";

async function publishObservedHistory(
    remote: DeviceSyncSummarySession,
    view: Pick<PreparedDeviceObservations, "readRevisionReferences">,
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

/** Read and publish agreement points using the currently verified device summaries. */
export function createAgreementHistory(
    storage: FileReflectionProvenanceStoreFactory,
    reportFailure: (message: string) => void
) {
    let observed: ObservedDeviceSummaries | undefined;
    let recorded: AgreementComparison | undefined;
    let publishedReport: string | undefined;

    function resetReport() {
        recorded = undefined;
        publishedReport = undefined;
    }

    async function record(
        remote: DeviceSyncSummarySession,
        view: Pick<PreparedDeviceObservations, "databaseId" | "isDescendant" | "readRevisionReferences">,
        reports: DeviceSummaryEditions,
        authority: DeviceAgreementAuthority | undefined,
        check: () => void
    ): Promise<ObservedDeviceSummaries> {
        const members = authority && membersForAuthority(authority, remote, reports.participants);
        if (remote.readAgreementAuthority && !members) {
            resetReport();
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
            resetReport();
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

    return {
        record,
        setObserved(value: ObservedDeviceSummaries | undefined) {
            observed = value;
        },
        getObserved: (admitted?: VerifiedReadmissionPublication) =>
            observedForReadmission(observed, recorded?.settled, admitted),
        retire() {
            observed = undefined;
            resetReport();
        },
        async readRevisionReferencesForInspection(
            this: void,
            databaseId: string,
            remote: Pick<DeviceSyncSummarySession, "remoteId" | "deviceId" | "deviceIds">,
            participants: readonly DeviceSyncSummaryParticipant[],
            members: readonly DeviceAgreementMember[],
            check: () => void
        ) {
            const history = await openAgreementPointHistory(storage, remote, databaseId, participants, members);
            check();
            if (history) {
                return async (id: string, revision: string) => {
                    check();
                    const references = await history.readRevisionReferences(id, revision);
                    check();
                    return references;
                };
            }
        },
    };
}
