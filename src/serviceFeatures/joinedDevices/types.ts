import type { ForgetJoinedDeviceResult, JoinedDevice } from "@vrtmrz/livesync-commonlib/replication";

export interface JoinedDeviceRow extends JoinedDevice {
    readonly self: boolean;
    readonly hasDeviceRecord: boolean;
    readonly lockedOut: boolean;
    readonly versionNoticesHidden: boolean;
}

export interface JoinedDevicesView {
    readonly milestonePresent: boolean;
    readonly locked: boolean;
    readonly cleaned: boolean;
    readonly devices: readonly JoinedDeviceRow[];
    readonly coordinatedGc: JoinedDevicesCoordinatedGcProjection;
}

export type JoinedDevicesGcMembership = "active" | "excluded" | "unknown";

export type JoinedDevicesSelfGcMembership =
    | { readonly membership: "active" }
    | { readonly membership: "unknown" }
    | { readonly membership: "excluded"; readonly rejoin: "eligible" | "fresh-fetch-required" };

export type JoinedDevicesCoordinatedGcProjection =
    | { readonly kind: "unavailable" }
    | {
          readonly kind: "available";
          readonly locked: boolean;
          /** Membership for other devices only. Missing entries are not verified. */
          readonly participants: Readonly<Record<string, JoinedDevicesGcMembership>>;
          readonly self: JoinedDevicesSelfGcMembership;
      };

export interface JoinedDevicesDialogOptions {
    setVersionNoticesHidden(id: string, hidden: boolean): Promise<void>;
    refresh(): Promise<JoinedDevicesView>;
    forget(id: string): Promise<ForgetJoinedDeviceResult>;
    removeFromRemote(id: string): Promise<void>;
    rejoinRemote(): Promise<void>;
    cancel(): void;
}
