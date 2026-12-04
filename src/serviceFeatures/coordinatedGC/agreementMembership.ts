import type {
    DeviceAgreementAuthority,
    DeviceAgreementMember,
    DeviceSyncSummaryParticipant,
    DeviceSyncSummarySession,
} from "@vrtmrz/livesync-commonlib/replication";
import { isNonEmptyString, isNonNegativeSafeInteger, isPositiveSafeInteger } from "./validation";

export function sameOrderedIds(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length && left.every((id, index) => id === right[index]);
}

/** Compare the database binding and admission floor of two records for the same device. */
export function hasSameAgreementMemberBinding(member: DeviceAgreementMember, observed?: DeviceAgreementMember): boolean {
    return (
        observed !== undefined &&
        member.databaseId === observed.databaseId &&
        member.floor?.publication === observed.floor?.publication &&
        member.floor?.fingerprint === observed.floor?.fingerprint &&
        member.floor?.lastAppliedGC === observed.floor?.lastAppliedGC
    );
}

export function matchesAgreementMember(report: DeviceSyncSummaryParticipant, member: DeviceAgreementMember): boolean {
    if (report.status !== "verified" || report.deviceId !== member.deviceId || report.databaseId !== member.databaseId)
        return false;
    const { floor } = member;
    if (!floor) return true;
    return (
        isPositiveSafeInteger(floor.publication) &&
        isNonEmptyString(floor.fingerprint) &&
        isNonNegativeSafeInteger(floor.lastAppliedGC) &&
        report.evidence.lastAppliedGC !== null &&
        report.evidence.lastAppliedGC >= floor.lastAppliedGC &&
        (report.publication > floor.publication ||
            (report.publication === floor.publication && report.fingerprint === floor.fingerprint))
    );
}

export function membersForAuthority(
    authority: DeviceAgreementAuthority,
    remote: DeviceSyncSummarySession,
    participants: readonly DeviceSyncSummaryParticipant[]
): readonly DeviceAgreementMember[] | undefined {
    const ids = new Set(authority.deviceIds);
    if (ids.size !== remote.deviceIds.length || !remote.deviceIds.every((id) => ids.has(id))) return;
    if (authority.revision !== null) return authority.members;
    const initial: DeviceAgreementMember[] = [];
    for (const peer of participants) {
        if (peer.status !== "verified" || peer.evidence.lastAppliedGC !== null) return;
        initial.push({ deviceId: peer.deviceId, databaseId: peer.databaseId });
    }
    return initial;
}
