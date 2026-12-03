import { describe, expect, it } from "vitest";
import {
    canRemoveJoinedDeviceFromCoordinatedGc,
    canRejoinJoinedDeviceToCoordinatedGc,
    comparePluginVersions,
    differentDeviceVersions,
    joinedDevicesGcMembershipFor,
    joinedDevicesView,
} from "./view";
import type { JoinedDevicesSnapshot } from "@vrtmrz/livesync-commonlib/replication";
import type { JoinedDevicesCoordinatedGcProjection } from "./types";

const empty: JoinedDevicesSnapshot = { milestonePresent: false, locked: false, cleaned: false, devices: [] };

describe("joined device presentation", () => {
    it("always shows this device first, including before its remote record exists", () => {
        const view = joinedDevicesView(
            { ...empty, devices: [{ id: "another", accepted: true }] },
            { id: "self", platform: "ios", pluginVersion: "1.0.39" }
        );
        expect(view.devices.map((device) => device.id)).toEqual(["self", "another"]);
        expect(view.devices[0]).toMatchObject({ self: true, accepted: false, lockedOut: false, platform: "ios" });
        expect(view.coordinatedGc).toEqual({ kind: "unavailable" });
    });
    it("keeps the remote last-recorded date and acceptance while showing current local versions", () => {
        const view = joinedDevicesView(
            {
                ...empty,
                milestonePresent: true,
                locked: true,
                devices: [
                    { id: "other", accepted: true },
                    { id: "self", accepted: false, lastConnected: 123, pluginVersion: "1.0.0" },
                ],
            },
            { id: "self", pluginVersion: "1.1.0" }
        );
        expect(view.devices[0]).toMatchObject({
            self: true,
            lockedOut: true,
            lastConnected: 123,
            pluginVersion: "1.1.0",
        });
        expect(view.devices[1].lockedOut).toBe(false);
    });

    it("keeps an enrolled device visible after its record was forgotten", () => {
        const view = joinedDevicesView(empty, { id: "self" }, [], {
            kind: "available", locked: false, self: { membership: "active" },
            participants: { tablet: "active", retired: "excluded" },
        });
        expect(view.devices.map(({ id }) => id)).toEqual(["self", "tablet"]);
        expect(view.devices[1]).toMatchObject({ id: "tablet", hasDeviceRecord: false });
        expect(canRemoveJoinedDeviceFromCoordinatedGc(view.coordinatedGc, "tablet")).toBe(true);
    });

    it("carries verified Coordinated GC membership without inferring it from joined-device records", () => {
        const coordinatedGc: JoinedDevicesCoordinatedGcProjection = {
            kind: "available",
            locked: true,
            participants: {
                active: "active",
                excluded: "excluded",
                unverified: "unknown",
            },
            self: { membership: "unknown" },
        };
        const view = joinedDevicesView(
            {
                ...empty,
                devices: [
                    { id: "active", accepted: true },
                    { id: "excluded", accepted: true },
                    { id: "unverified", accepted: false },
                    { id: "missing", accepted: true },
                ],
            },
            { id: "self", pluginVersion: "1.0.0" },
            [],
            coordinatedGc
        );

        expect(view.coordinatedGc).toBe(coordinatedGc);
        expect(view.devices.map(({ id }) => id)).toEqual(["self", "active", "excluded", "unverified", "missing"]);
        expect(view.coordinatedGc).toMatchObject({
            kind: "available",
            locked: true,
            self: { membership: "unknown" },
            participants: {
                active: "active",
                excluded: "excluded",
                unverified: "unknown",
            },
        });
        expect(view.devices.find(({ id }) => id === "missing")?.accepted).toBe(true);
    });

    it("retains an excluded self's explicit rejoin eligibility or fresh-fetch requirement", () => {
        const baseSnapshot = { ...empty, milestonePresent: true };
        const self = { id: "self", pluginVersion: "1.0.0" };

        const rejoinable = joinedDevicesView(baseSnapshot, self, [], {
            kind: "available",
            locked: false,
            participants: {},
            self: { membership: "excluded", rejoin: "eligible" },
        });
        const freshFetchRequired = joinedDevicesView(baseSnapshot, self, [], {
            kind: "available",
            locked: false,
            participants: {},
            self: { membership: "excluded", rejoin: "fresh-fetch-required" },
        });

        expect(rejoinable.coordinatedGc).toMatchObject({ self: { membership: "excluded", rejoin: "eligible" } });
        expect(freshFetchRequired.coordinatedGc).toMatchObject({
            self: { membership: "excluded", rejoin: "fresh-fetch-required" },
        });
    });
});

describe("version advisories", () => {
    it.each([
        ["1.10.0", "1.9.9", 1],
        ["1.0.0", "1.0.0-rc.1", 1],
        ["1.0.0-beta.2", "1.0.0-beta.10", -1],
        ["1.0.0-1", "1.0.0-alpha", -1],
        ["1.0.0-alpha", "1.0.0-alpha.1", -1],
        ["1.0.0+first", "1.0.0+second", 0],
        ["99999999999999999.0.0", "99999999999999998.0.0", 1],
    ])("compares %s with %s", (a, b, result) => expect(comparePluginVersions(a, b)).toBe(result));
    it.each(["", "development", "1.0", "01.0.0", "1.0.0-01", "v1.0.0"])(
        "does not order unknown version %s",
        (version) => {
            expect(comparePluginVersions(version, "1.0.0")).toBeUndefined();
            expect(comparePluginVersions("1.0.0", version)).toBeUndefined();
        }
    );
    it("excludes this device and unknown versions, and deduplicates versions", () => {
        const snapshot = {
            ...empty,
            devices: [
                { id: "self", accepted: false, pluginVersion: "9.0.0" },
                { id: "a", accepted: true, pluginVersion: "2.0.0" },
                { id: "b", accepted: false, pluginVersion: "2.0.0" },
                { id: "c", accepted: false, pluginVersion: "0.9.0" },
                { id: "d", accepted: true, pluginVersion: "custom" },
            ],
        };
        expect(differentDeviceVersions(snapshot, "self", "1.0.0")).toEqual({ newer: ["2.0.0"], older: ["0.9.0"] });
    });
});

describe("Coordinated GC joined-device actions", () => {
    it("labels only projected membership and treats missing membership as unknown", () => {
        const coordinatedGc: JoinedDevicesCoordinatedGcProjection = {
            kind: "available",
            locked: false,
            participants: { active: "active", excluded: "excluded", unverified: "unknown" },
            self: { membership: "unknown" },
        };

        expect(joinedDevicesGcMembershipFor(coordinatedGc, { id: "self", self: true })).toBe("unknown");
        expect(joinedDevicesGcMembershipFor(coordinatedGc, { id: "active", self: false })).toBe("active");
        expect(joinedDevicesGcMembershipFor(coordinatedGc, { id: "excluded", self: false })).toBe("excluded");
        expect(joinedDevicesGcMembershipFor(coordinatedGc, { id: "missing", self: false })).toBe("unknown");
        expect(joinedDevicesGcMembershipFor({ kind: "unavailable" }, { id: "active", self: false })).toBeUndefined();
    });

    it("allows removal only for a proven active participant while Coordinated GC is unlocked", () => {
        const unlocked: JoinedDevicesCoordinatedGcProjection = {
            kind: "available",
            locked: false,
            participants: { active: "active", excluded: "excluded", unverified: "unknown" },
            self: { membership: "active" },
        };
        const locked = { ...unlocked, locked: true } as const;

        expect(canRemoveJoinedDeviceFromCoordinatedGc(unlocked, "active")).toBe(true);
        expect(canRemoveJoinedDeviceFromCoordinatedGc(undefined, "active")).toBe(false);
        expect(canRemoveJoinedDeviceFromCoordinatedGc(unlocked, "excluded")).toBe(false);
        expect(canRemoveJoinedDeviceFromCoordinatedGc(unlocked, "unverified")).toBe(false);
        expect(canRemoveJoinedDeviceFromCoordinatedGc(unlocked, "missing")).toBe(false);
        expect(canRemoveJoinedDeviceFromCoordinatedGc(locked, "active")).toBe(false);
        expect(canRemoveJoinedDeviceFromCoordinatedGc({ ...unlocked, self: { membership: "unknown" } }, "active")).toBe(false);
        expect(canRemoveJoinedDeviceFromCoordinatedGc({
            ...unlocked, self: { membership: "excluded", rejoin: "eligible" },
        }, "active")).toBe(false);
        expect(canRemoveJoinedDeviceFromCoordinatedGc({ kind: "unavailable" }, "active")).toBe(false);
    });

    it("allows rejoining only for an excluded self with verified matching generation and binding", () => {
        const eligible: JoinedDevicesCoordinatedGcProjection = {
            kind: "available",
            locked: false,
            participants: {},
            self: { membership: "excluded", rejoin: "eligible" },
        };
        const fetchRequired: JoinedDevicesCoordinatedGcProjection = {
            ...eligible,
            self: { membership: "excluded", rejoin: "fresh-fetch-required" },
        };

        expect(canRejoinJoinedDeviceToCoordinatedGc(eligible)).toBe(true);
        expect(canRejoinJoinedDeviceToCoordinatedGc(undefined)).toBe(false);
        expect(canRejoinJoinedDeviceToCoordinatedGc({ ...eligible, locked: true })).toBe(false);
        expect(canRejoinJoinedDeviceToCoordinatedGc(fetchRequired)).toBe(false);
        expect(canRejoinJoinedDeviceToCoordinatedGc({ ...eligible, self: { membership: "unknown" } })).toBe(false);
        expect(canRejoinJoinedDeviceToCoordinatedGc({ ...eligible, self: { membership: "active" } })).toBe(false);
        expect(canRejoinJoinedDeviceToCoordinatedGc({ kind: "unavailable" })).toBe(false);
    });
});
