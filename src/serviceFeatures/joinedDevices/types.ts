import type {
    CouchDBGCControl,
    ForgetJoinedDeviceResult,
    GCDeviceIdentity,
    JoinedDevice,
} from "@vrtmrz/livesync-commonlib/replication";
import type { ObservedGCTarget } from "@/serviceFeatures/coordinatedGCMaintenance";

export interface JoinedDeviceGCRemoval {
    readonly target: ObservedGCTarget;
    readonly member: GCDeviceIdentity;
}

export interface JoinedDevicesGCState {
    readonly target: ObservedGCTarget;
    readonly control: CouchDBGCControl;
    readonly settingsAllowChanges: boolean;
}

export interface JoinedDeviceRow extends JoinedDevice {
    readonly self: boolean;
    readonly lockedOut: boolean;
    readonly versionNoticesHidden: boolean;
    readonly recordPresent: boolean;
    readonly gcEnrolled: boolean;
    readonly gcRemoval?: JoinedDeviceGCRemoval;
}

export interface JoinedDevicesView {
    readonly milestonePresent: boolean;
    readonly locked: boolean;
    readonly cleaned: boolean;
    readonly devices: readonly JoinedDeviceRow[];
    readonly gcMembershipWarning?: string;
}

export interface JoinedDevicesDialogOptions {
    setVersionNoticesHidden(id: string, hidden: boolean): Promise<void>;
    refresh(): Promise<JoinedDevicesView>;
    forget(id: string): Promise<ForgetJoinedDeviceResult>;
    removeFromGC(target: JoinedDeviceGCRemoval): Promise<void>;
    cancel(): void;
}
