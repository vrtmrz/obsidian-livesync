import { expect, it, vi } from "vitest";
import type { ObservedGCTarget } from "@/serviceFeatures/coordinatedGCMaintenance.ts";
import { primaryOperation, runDialogueOperation } from "./dialogActions.ts";
import type { CoordinatedGCDialogOptions, PrimaryAction } from "./dialogView.ts";

const target: ObservedGCTarget = {
    configurationIdentity: "connection",
    deviceId: "device",
    databaseId: "database",
    remoteId: "remote",
    expectedControl: { exists: true, rev: "1-a" },
};

function fixture() {
    const operations = {
        closeSignal: new AbortController().signal,
        checkStatus: vi.fn<CoordinatedGCDialogOptions["checkStatus"]>(),
        enrol: vi.fn(async () => {}),
        rejoin: vi.fn(async () => {}),
        collect: vi.fn<CoordinatedGCDialogOptions["collect"]>(),
        resume: vi.fn<CoordinatedGCDialogOptions["resume"]>(),
        catchUp: vi.fn<CoordinatedGCDialogOptions["catchUp"]>(),
    } satisfies CoordinatedGCDialogOptions;
    const view = {
        reportSuccess: vi.fn(),
        reportFailure: vi.fn(),
        isDisposed: vi.fn(() => false),
        refresh: vi.fn(async () => {}),
    };
    return { operations, view };
}

it.each([
    { kind: "enrol", label: "Enrol this device" },
    { kind: "rejoin", label: "Rejoin this device" },
] satisfies PrimaryAction[])("sends the displayed target to $kind and refreshes the open dialogue", async (action) => {
    const { operations, view } = fixture();
    await runDialogueOperation(primaryOperation(action, target), operations, view);
    expect(operations[action.kind]).toHaveBeenCalledExactlyOnceWith(target);
    expect(view.reportSuccess).toHaveBeenCalledWith(expect.stringContaining("is enrolled"));
    expect(view.refresh).toHaveBeenCalledOnce();
    expect(view.reportFailure).not.toHaveBeenCalled();
});

it("distinguishes a skipped collection from a resumed run that completes", async () => {
    const { operations } = fixture();
    operations.collect.mockResolvedValue({ status: "skipped" });
    operations.resume.mockResolvedValue({ status: "completed", generation: 12, appliedLocally: false });
    const expected = { ...target, expectedControl: { exists: true, rev: "2-a", runId: "run" } } satisfies ObservedGCTarget;
    await expect(primaryOperation({ kind: "collect", label: "Collect unused Chunks" }, target)(operations)).resolves.toBe(
        "Collection was skipped before deletion started. Refresh the status and retry when synchronisation is quiet."
    );
    await expect(primaryOperation({ kind: "resume", label: "Resume collection" }, expected)(operations)).resolves.toContain("generation 12");
    expect(operations.collect).toHaveBeenCalledExactlyOnceWith(target);
    expect(operations.resume).toHaveBeenCalledExactlyOnceWith(expected);
});

it("applies the displayed generation only when the primary action is chosen", async () => {
    const { operations, view } = fixture();
    operations.catchUp.mockResolvedValue(12);
    const action = primaryOperation({ kind: "catchUp", label: "Apply generation 12" }, target);
    expect(operations.catchUp).not.toHaveBeenCalled();
    await runDialogueOperation(action, operations, view);
    expect(operations.catchUp).toHaveBeenCalledExactlyOnceWith(target);
    expect(view.reportSuccess).toHaveBeenCalledWith("Generation 12 applied. You can now resume synchronisation.");
    expect(view.refresh).toHaveBeenCalledOnce();
});

it.each([true, false])("only presents an action failure while its dialogue is open (disposed: %s)", async (disposed) => {
    const { operations, view } = fixture();
    view.isDisposed.mockReturnValue(disposed);
    const failure = new Error("enrolment was refused");
    operations.enrol.mockRejectedValueOnce(failure);
    await runDialogueOperation(primaryOperation({ kind: "enrol", label: "Enrol this device" }, target), operations, view);
    expect(operations.enrol).toHaveBeenCalledExactlyOnceWith(target);
    expect(view.reportFailure).toHaveBeenCalledTimes(disposed ? 0 : 1);
    if (!disposed) expect(view.reportFailure).toHaveBeenCalledWith(failure);
    expect(view.refresh).not.toHaveBeenCalled();
    expect(view.reportSuccess).not.toHaveBeenCalled();
});
