import type {
    DeviceSyncSummaryFingerprint,
    DeviceSyncSummaryParticipant,
} from "@vrtmrz/livesync-commonlib/replication";
import { matchesAgreementMember } from "./agreementMembership";
import type { AgreementPointReader } from "./agreementPoints";

export type DeviceSummaryEditions = {
    readonly remoteId: string;
    readonly participants: readonly DeviceSyncSummaryParticipant[];
};

export type ObservedDeviceSummaries = DeviceSummaryEditions & {
    /** Historical points witnessed by this observer for the complete enrolment shown in this exchange. */
    readonly readAgreementPoints?: AgreementPointReader;
};

export type DeviceSyncReadmissionScope = {
    readonly databaseId: string;
    readonly remoteId: string;
    readonly deviceId: string;
    readonly lastAppliedGC: number;
};

export type VerifiedReadmissionPublication = DeviceSyncReadmissionScope & Readonly<DeviceSyncSummaryFingerprint>;

export function observedForReadmission(
    observed: ObservedDeviceSummaries | undefined,
    agreements: ReadonlyMap<string, string> | undefined,
    admitted?: VerifiedReadmissionPublication
): ObservedDeviceSummaries | undefined {
    if (!admitted || !observed) {
        return observed;
    }
    if (observed.remoteId !== admitted.remoteId) {
        return;
    }
    const returning = observed.participants.find((peer) => peer.deviceId === admitted.deviceId);
    if (returning && matchesAgreementMember(returning, { ...admitted, floor: admitted })) {
        const read = observed.readAgreementPoints;
        if (!read || !agreements) {
            return observed;
        }
        // Stored points predate this floor or have unknown witness publications. Count a fresh agreement here.
        return {
            ...observed,
            async readAgreementPoints(id) {
                const revision = agreements.get(id);
                if (revision && (await read(id))?.latest === revision) {
                    return { latest: revision };
                }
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
