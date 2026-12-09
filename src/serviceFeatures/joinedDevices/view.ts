import { GCSettingsIncompatibleError, type GCDeviceIdentity, type JoinedDevice, type JoinedDevicesSnapshot } from "@vrtmrz/livesync-commonlib/replication";
import type { JoinedDeviceGCRemoval, JoinedDeviceRow, JoinedDevicesGCState, JoinedDevicesView } from "./types";

/** Use the opt-in guidance for a Coordinated GC settings failure. */
export function joinedDevicesLoadError(error: unknown, fallback: () => string): string {
    return error instanceof GCSettingsIncompatibleError ? error.message : fallback();
}

/** Compare recognised SemVer values; unknown development labels have no ordering. */
export function comparePluginVersions(left: string, right: string): number | undefined {
    const parse = (value: string) => {
        const match =
            /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
                value
            );
        if (!match) return undefined;
        const prerelease = match[4]?.split(".");
        if (prerelease?.some((part) => /^0\d+$/.test(part))) return undefined;
        return { core: match.slice(1, 4).map(BigInt), prerelease };
    };
    const a = parse(left);
    const b = parse(right);
    if (!a || !b) return undefined;
    for (let i = 0; i < 3; i++) {
        if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i] ? 1 : -1;
    }
    if (!a.prerelease || !b.prerelease) return a.prerelease ? -1 : b.prerelease ? 1 : 0;
    for (let i = 0; i < Math.max(a.prerelease.length, b.prerelease.length); i++) {
        const x = a.prerelease[i];
        const y = b.prerelease[i];
        if (x === undefined) return -1;
        if (y === undefined) return 1;
        if (x === y) continue;
        const xn = /^\d+$/.test(x);
        const yn = /^\d+$/.test(y);
        if (xn && yn) return BigInt(x) > BigInt(y) ? 1 : -1;
        if (xn !== yn) return xn ? -1 : 1;
        return x > y ? 1 : -1;
    }
    return 0;
}

/** Permit removing another member only while the observed remote is open for writes. */
function removalFor(
    gc: JoinedDevicesGCState | undefined,
    member: GCDeviceIdentity | undefined,
    isSelf: boolean
): JoinedDeviceGCRemoval | undefined {
    if (isSelf || !member || !gc?.settingsAllowChanges || gc.control.state !== "open") {
        return undefined;
    }
    return { target: gc.target, member };
}

export function joinedDevicesView(
    snapshot: JoinedDevicesSnapshot,
    self: Omit<JoinedDevice, "accepted">,
    hiddenVersionNoticeDeviceIds: readonly string[] = [],
    gc?: JoinedDevicesGCState
): JoinedDevicesView {
    const records = new Map(snapshot.devices.map((device) => [device.id, device]));
    const members = new Map(gc?.control.members.map((member) => [member.deviceId, member]));
    const ids = new Set([self.id, ...records.keys(), ...members.keys()]);
    return {
        ...snapshot,
        devices: Array.from(ids, (id): JoinedDeviceRow => {
            const record = records.get(id);
            const member = members.get(id);
            const isSelf = id === self.id;
            const accepted = record?.accepted ?? false;
            const device = isSelf ? { ...record, ...self } : record ?? { id };
            return {
                ...device,
                accepted,
                self: isSelf,
                versionNoticesHidden: hiddenVersionNoticeDeviceIds.includes(id),
                lockedOut: snapshot.locked && !accepted,
                recordPresent: record !== undefined,
                gcEnrolled: member !== undefined,
                gcRemoval: removalFor(gc, member, isSelf),
            };
        }),
    };
}

export function differentDeviceVersions(
    snapshot: JoinedDevicesSnapshot,
    ownId: string,
    ownVersion: string,
    hiddenDeviceIds: readonly string[] = []
) {
    const newer = new Set<string>();
    const older = new Set<string>();
    for (const device of snapshot.devices) {
        if (device.id === ownId || !device.pluginVersion || hiddenDeviceIds.includes(device.id)) {
            continue;
        }
        const comparison = comparePluginVersions(device.pluginVersion, ownVersion);
        if (comparison !== undefined && comparison > 0) newer.add(device.pluginVersion);
        if (comparison !== undefined && comparison < 0) older.add(device.pluginVersion);
    }
    return { newer: [...newer].sort(), older: [...older].sort() };
}

export type JoinedDeviceAction = "forget" | "removeFromGC";

export function joinedDeviceActions(device: JoinedDeviceRow): JoinedDeviceAction[] {
    if (device.self) return [];
    const actions: JoinedDeviceAction[] = [];
    if (device.recordPresent) actions.push("forget");
    if (device.gcRemoval) actions.push("removeFromGC");
    return actions;
}
