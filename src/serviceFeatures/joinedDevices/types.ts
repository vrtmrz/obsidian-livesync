import type { ForgetJoinedDeviceResult, JoinedDevice } from "@vrtmrz/livesync-commonlib/replication";

export interface JoinedDeviceRow extends JoinedDevice {
    readonly self: boolean;
    readonly lockedOut: boolean;
    readonly versionNoticesHidden: boolean;
    /** Whether this device's current name differs from the name recorded on the remote. */
    readonly namePending: boolean;
}

export interface JoinedDevicesView {
    readonly milestonePresent: boolean;
    readonly locked: boolean;
    readonly cleaned: boolean;
    readonly devices: readonly JoinedDeviceRow[];
}

export interface JoinedDevicesDialogOptions {
    /** Save the name of this device locally. An empty name removes it. */
    setOwnName(name: string): Promise<void>;
    setVersionNoticesHidden(id: string, hidden: boolean): Promise<void>;
    refresh(): Promise<JoinedDevicesView>;
    forget(id: string): Promise<ForgetJoinedDeviceResult>;
    cancel(): void;
}
