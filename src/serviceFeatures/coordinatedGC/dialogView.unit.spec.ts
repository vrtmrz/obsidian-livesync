import { expect, it, vi } from "vitest";
import { parse } from "svelte/compiler";
import { render } from "svelte/server";
import type { CoordinatedGCStatus } from "@/serviceFeatures/coordinatedGCMaintenance.ts";
import CoordinatedGCDialog from "./CoordinatedGCDialog.svelte";
import {
    closeOnLifecycleTransition,
    primaryAction,
    remoteStatus,
    statusGuidance,
} from "./dialogView.ts";

vi.mock("@/modules/services/LiveSyncUI/components/DialogHeader.svelte", () => ({ default: () => {} }));
vi.mock("@/modules/services/LiveSyncUI/components/InfoNote.svelte", () => ({ default: () => {} }));
vi.mock("@/common/translation", () => ({
    translateIfAvailable: (text: string) => text,
}));

const current = {
    isSetUp: true,
    hasRemoteMilestone: true,
    remoteId: "remote",
    remoteGeneration: 2,
    lockState: "open",
    memberCount: 1,
    enrolled: true,
    rejoinRequired: false,
    lastAppliedGC: 2,
    applyingGeneration: undefined,
    activeRun: false,
    ownedUnfinishedRun: false,
    guidance: [],
    useCoordinatedGC: true,
    readChunksOnline: false,
    useEden: false,
    target: {
        configurationIdentity: "remote",
        databaseId: "db",
        deviceId: "device",
        remoteId: "remote",
        expectedControl: { exists: true, rev: "1-control" },
    },
} satisfies CoordinatedGCStatus;

it("selects enable, enrol, rejoin, collect, and resume from their respective states", () => {
    expect(primaryAction({ ...current, isSetUp: false, lockState: undefined, enrolled: false })?.label).toBe(
        "Enable and enrol this device"
    );
    expect(primaryAction({ ...current, enrolled: false })?.label).toBe("Enrol this device");
    expect(primaryAction({ ...current, enrolled: false, rejoinRequired: true })).toEqual({
        kind: "rejoin",
        label: "Rejoin this device",
    });
    expect(primaryAction(current)?.label).toBe("Collect unused Chunks");
    const owned = {
        ...current,
        lockState: "deleting",
        ownedUnfinishedRun: true,
        activeRun: true,
        lastAppliedGC: 1,
    } satisfies CoordinatedGCStatus;
    expect(primaryAction(owned)?.label).toBe("Resume collection");
    expect(remoteStatus(owned)).toBe("Generation 2 (deleting) · Owned by this device (unfinished collection)");
});

it("gates collection on local Catch-up, remote ownership, and compatible settings", () => {
    const behind = { ...current, lastAppliedGC: 1 };
    expect(primaryAction(behind)).toEqual({ kind: "catchUp", label: "Apply generation 2" });
    expect(primaryAction({ ...current, applyingGeneration: 2 })).toEqual({ kind: "catchUp", label: "Apply generation 2" });
    expect(primaryAction({ ...behind, activeRun: true })).toBeUndefined();
    expect(statusGuidance(behind)).toContain(
        "Please apply generation 2 to protect unsent edits and apply remote deletions before resuming synchronisation."
    );
    expect(primaryAction({ ...current, lockState: "preparing" })).toBeUndefined();
    expect(primaryAction({ ...current, hasRemoteMilestone: false })).toBeUndefined();
    expect(primaryAction({ ...current, guidance: ["The configuration is incompatible."] })).toBeUndefined();
});

it("groups a disabled Refresh and an enabled Close in that order while status is unavailable", () => {
    const { body } = render(CoordinatedGCDialog, { props: { setResult: vi.fn() } });
    const { fragment } = parse(body, { modern: true });
    const groups = fragment.nodes
        .filter((node) => node.type === "RegularElement")
        .map((node) => node.fragment.nodes.flatMap((child) => (
            child.type === "RegularElement" && child.name === "button" ? [child] : []
        )))
        .filter((buttons) => buttons.length > 0);

    expect(groups.map((buttons) => buttons.map((button) => ({
        label: button.fragment.nodes.filter((node) => node.type === "Text").map((node) => node.data).join("").trim(),
        disabled: button.attributes.some((attribute) => attribute.type === "Attribute" && attribute.name === "disabled"),
    })))).toEqual([[{ label: "Refresh", disabled: true }, { label: "Close", disabled: false }]]);
});

it("distinguishes a collection to resume from a local marker left after the remote reopened", () => {
    const ownedMessage =
        "This device owns an unfinished collection. Please resume it on this remote before resetting or switching databases.";
    const staleMessage =
        "This local database still holds a stale collection marker while the remote is open. Please synchronise with CouchDB to clear it before resetting or switching databases.";
    expect(statusGuidance({ ...current, lockState: "deleting", activeRun: true, ownedUnfinishedRun: true })).toEqual([
        ownedMessage,
    ]);
    expect(statusGuidance({ ...current, activeRun: true })).toEqual([staleMessage]);
});

it("closes on mount if a lifecycle transition happened before rendering", () => {
    const controller = new AbortController();
    controller.abort();
    const setResult = vi.fn();
    const detach = closeOnLifecycleTransition(controller.signal, setResult);
    detach();
    expect(setResult).toHaveBeenCalledExactlyOnceWith("close");
});

it("distinguishes unconfigured, open, and peer-owned remote states", () => {
    expect(remoteStatus({ ...current, isSetUp: false })).toContain("Not set up");
    expect(remoteStatus(current)).toBe("Generation 2 (Open) · Enrolled devices: 1");
    expect(remoteStatus({ ...current, memberCount: 2 })).toBe("Generation 2 (Open) · Enrolled devices: 2");
    expect(remoteStatus({ ...current, lockState: "preparing" })).toContain("In progress on another device");
    expect(primaryAction({ ...current, isSetUp: false, activeRun: true })).toBeUndefined();
});

it("guides initial setup and allows the caller to cancel an abort listener", () => {
    const initial = { ...current, isSetUp: false, hasRemoteMilestone: false, remoteGeneration: undefined };
    expect(statusGuidance(initial)).toEqual([
        expect.stringContaining("Enrolling the first device"),
        expect.stringContaining("Please synchronise"),
    ]);
    const life = new AbortController();
    const setResult = vi.fn();
    const detach = closeOnLifecycleTransition(life.signal, setResult);
    detach();
    life.abort();
    expect(setResult).not.toHaveBeenCalled();
});

it("closes exactly once when the live signal aborts", () => {
    const life = new AbortController();
    const setResult = vi.fn();
    const detach = closeOnLifecycleTransition(life.signal, setResult);
    life.abort();
    detach();
    expect(setResult).toHaveBeenCalledExactlyOnceWith("close");
});
