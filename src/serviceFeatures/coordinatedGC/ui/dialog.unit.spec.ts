import { describe, expect, it, vi } from "vitest";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import type {
    CoordinatedGcManagementView,
    CoordinatedGcReview,
    CoordinatedGcStatus,
} from "@/serviceFeatures/coordinatedGC/managementView";
import { CouchDBGCTransferBlockedError, type GcCollectionOutcome } from "@vrtmrz/livesync-commonlib/replication";
import { createCoordinatedGcDialog, type CoordinatedGcDialogState } from "./dialog";
import { runConfirmedGcCollection, summariseCoordinatedGcReview } from "./review";

function review(overrides: Partial<CoordinatedGcReview> = {}): CoordinatedGcReview {
    return {
        kind: "ready",
        remoteId: "remote-one",
        localDatabaseId: "local-one",
        scope: {
            remoteId: "remote-one",
            observerDeviceId: "device-a",
            controlRevision: "3-control",
            control: { state: "open", completedGeneration: 0 },
            membershipVerified: true,
            deviceIds: ["device-a"],
            members: [],
            owners: [],
        },
        members: [],
        control: { state: "open", completedGeneration: 0 },
        diagnostics: {
            status: "complete",
            protected: ["protected"],
            candidates: ["candidate"],
            held: [],
            coverage: {
                enumerationComplete: true,
                documentsInspected: 2,
                documentsRetainingAllAvailableHistory: 1,
                changedDuringRun: false,
            },
            issues: [],
        },
        pendingCoverage: [],
        candidates: [{ id: "candidate", rev: "2-source" }],
        candidateCount: 1,
        candidateLimit: 100,
        counts: { live: 7, protected: 4, candidate: 1, held: 2 },
        deferredCandidateCount: 0,
        blockers: [],
        ...overrides,
    };
}

describe("Coordinated GC review actions", () => {
    it("shows the actual bounded batch and intended remaining Chunk count", () => {
        expect(summariseCoordinatedGcReview(review())).toMatchObject({
            runnable: true,
            candidateCount: 1,
            candidateLimit: 100,
            liveChunkCount: 7,
            intendedSurvivorCount: 6,
        });
    });

    it("allows a runnable provisional review with the same bounded selection", () => {
        const provisional = review({
            kind: "provisional",
            diagnostics: {
                ...review().diagnostics,
                status: "partial",
                issues: [{ reason: "participant-coverage", scope: "all" }],
            },
            blockers: [
                { code: "retention-unknown", participantIds: ["device-b"], chunkIds: [], count: 1, scope: "all" },
            ],
        });

        expect(summariseCoordinatedGcReview(provisional).runnable).toBe(true);
    });

    it("does not collect when the user selects No", async () => {
        const management = { run: vi.fn(async () => ({ kind: "completed" as const, generation: 1, deletions: [], skipped: [] })) };
        const confirm = vi.fn(async () => "no" as const);

        await expect(runConfirmedGcCollection(management, review(), confirm)).resolves.toEqual({ kind: "cancelled" });
        expect(confirm).toHaveBeenCalledOnce();
        expect(management.run).not.toHaveBeenCalled();
    });

    it("runs the exact review only after Yes", async () => {
        const preview = review({ kind: "provisional" });
        const management = { run: vi.fn(async () => ({ kind: "completed" as const, generation: 1, deletions: [], skipped: [] })) };

        await expect(runConfirmedGcCollection(management, preview, async () => "yes")).resolves.toMatchObject({
            kind: "outcome",
            outcome: { kind: "completed", generation: 1 },
        });
        expect(management.run).toHaveBeenCalledExactlyOnceWith(preview);
    });

    it("does not prompt or collect an empty, blocked, or out-of-bound review", async () => {
        const confirm = vi.fn(async () => "yes" as const);
        const management = { run: vi.fn() };
        const blocked = review({ kind: "blocked" });
        const empty = review({ candidateCount: 0, candidates: [] });
        const overLimit = review({ candidateCount: 101, candidateLimit: 100, candidates: Array.from({ length: 101 }, (_, index) => ({ id: `chunk-${index}`, rev: "2-source" })) });

        await expect(runConfirmedGcCollection(management, blocked, confirm)).resolves.toEqual({ kind: "not-runnable" });
        await expect(runConfirmedGcCollection(management, empty, confirm)).resolves.toEqual({ kind: "not-runnable" });
        await expect(runConfirmedGcCollection(management, overLimit, confirm)).resolves.toEqual({ kind: "not-runnable" });
        expect(confirm).not.toHaveBeenCalled();
        expect(management.run).not.toHaveBeenCalled();
    });

    it("offers remote enablement only when GC absence is authoritative", () => {
        const knownPreGcRemote = (controlRevision: string | null) => review({
            kind: "blocked",
            scope: {
                remoteId: "remote-one",
                observerDeviceId: "device-a",
                controlRevision,
                control: undefined,
                membershipVerified: true,
                deviceIds: ["device-a"],
                members: [],
                owners: [],
            },
            control: undefined,
            candidates: [],
            candidateCount: 0,
            blockers: [
                { code: "gc-not-enabled", participantIds: [], chunkIds: [], count: 1, scope: "remote" },
            ],
        });

        expect(summariseCoordinatedGcReview(knownPreGcRemote(null)).canEnableRemoteGc).toBe(true);
        expect(summariseCoordinatedGcReview(knownPreGcRemote("5-authority")).canEnableRemoteGc).toBe(true);

        const authorityUnavailable = review({
            kind: "blocked",
            scope: {
                ...review().scope!,
                controlRevision: undefined,
                control: undefined,
            },
            control: undefined,
            candidates: [],
            candidateCount: 0,
            blockers: [{ code: "source-unavailable", participantIds: [], chunkIds: [], count: 1, scope: "remote" }],
        });
        expect(summariseCoordinatedGcReview(authorityUnavailable).canEnableRemoteGc).toBe(false);
        expect(summariseCoordinatedGcReview(review()).canEnableRemoteGc).toBe(false);
    });

    it("offers owner recovery actions and retries copy release after an interrupted retirement", () => {
        const interrupted = review({
            kind: "blocked",
            control: { state: "manual-recovery", runId: "run-one", owner: "device-a", started: 123, completedGeneration: 0 },
        });
        expect(summariseCoordinatedGcReview(interrupted)).toMatchObject({ canResume: false, canCancel: false, canRelease: false });
        const preparing = review({
            kind: "blocked",
            control: { state: "preparing", runId: "run-one", owner: "device-a", started: 123, completedGeneration: 0 },
        });
        expect(summariseCoordinatedGcReview(preparing)).toMatchObject({ canResume: false, canCancel: true });

        const ownedByOtherDevice = review({
            kind: "blocked",
            control: { state: "deleting", runId: "run-one", owner: "device-b", started: 123, completedGeneration: 0 },
        });
        expect(summariseCoordinatedGcReview(ownedByOtherDevice)).toMatchObject({ canResume: false, canCancel: false });

        const copyReleasePending = review({
            control: {
                state: "open",
                completedGeneration: 1,
            },
        });
        expect(summariseCoordinatedGcReview(copyReleasePending).canRelease).toBe(true);
    });
});

function openStatus(): Extract<CoordinatedGcStatus, { kind: "available" }> {
    return { kind: "available", observerDeviceId: "device-a", control: { state: "open", completedGeneration: 0 } };
}

function lockedStatus(
    owner: string,
    state: "preparing" | "deleting" | "reconciling" | "manual-recovery" = "preparing"
): Extract<CoordinatedGcStatus, { kind: "available" }> {
    return {
        kind: "available",
        observerDeviceId: "device-a",
        control: { state, owner, runId: "run-one", started: 123, completedGeneration: 0 },
    };
}

function setupDialog(initialStatus = openStatus()) {
    const selectedReview = review();
    const outcome: GcCollectionOutcome = { kind: "completed", generation: 1, deletions: [], skipped: [] };
    const management = {
        readStatus: vi.fn<() => Promise<CoordinatedGcStatus>>().mockResolvedValue(initialStatus),
        review: vi.fn(async () => selectedReview),
        run: vi.fn<CoordinatedGcManagementView["run"]>().mockResolvedValue(outcome),
        enrol: vi.fn(),
        cancel: vi.fn(),
        resume: vi.fn(async () => outcome),
        release: vi.fn(async () => true),
    };
    const clearHistoryPins = vi.fn(async () => {});
    const confirm = vi.fn<(message: string, title: string) => Promise<"yes" | "no">>().mockResolvedValue("yes");
    const render = vi.fn<(state: CoordinatedGcDialogState) => void>();
    const dialog = createCoordinatedGcDialog({ management, clearHistoryPins, confirm }, render);
    return { dialog, management, selectedReview, clearHistoryPins, confirm, render };
}

describe("Coordinated GC dialogue", () => {
    it("reads only status under another device's lock and reviews after that lock is opened", async () => {
        const status = lockedStatus("device-b");
        const { dialog, management, clearHistoryPins, confirm, render } = setupDialog(status);

        await dialog.refresh();
        await dialog.collect();
        await dialog.enrol();
        await dialog.resume();
        await dialog.cancel();
        await dialog.release();
        await dialog.clearPins();

        expect(render).toHaveBeenLastCalledWith(
            expect.objectContaining({
                view: { kind: "locked", control: status.control, canResume: false, canCancel: false },
            })
        );
        expect(management.review).not.toHaveBeenCalled();
        for (const mutation of [
            management.run,
            management.enrol,
            management.resume,
            management.cancel,
            management.release,
            clearHistoryPins,
            confirm,
        ]) {
            expect(mutation).not.toHaveBeenCalled();
        }

        management.readStatus.mockResolvedValue(openStatus());
        await dialog.refresh();
        expect(management.review).toHaveBeenCalledOnce();
        expect(render).toHaveBeenLastCalledWith(
            expect.objectContaining({
                view: expect.objectContaining({ kind: "review" }),
            })
        );
    });

    it("allows owner cancellation only during preparation and keeps the known run ID for resume", async () => {
        const { dialog, management, render } = setupDialog(lockedStatus("device-a"));

        await dialog.refresh();
        expect(render).toHaveBeenLastCalledWith(
            expect.objectContaining({
                view: expect.objectContaining({ kind: "locked", canResume: false, canCancel: true }),
            })
        );

        management.readStatus.mockResolvedValue(lockedStatus("device-a", "deleting"));
        await dialog.refresh();
        await dialog.cancel();
        await dialog.resume();

        expect(render).toHaveBeenLastCalledWith(
            expect.objectContaining({
                view: expect.objectContaining({ kind: "locked", canResume: true, canCancel: false }),
            })
        );
        expect(management.cancel).not.toHaveBeenCalled();
        expect(management.resume).toHaveBeenCalledExactlyOnceWith("run-one");
        expect(management.review).not.toHaveBeenCalled();
    });

    it.each([
        ["preparing", false, true],
        ["deleting", true, false],
        ["reconciling", true, false],
        ["manual-recovery", false, false],
    ] as const)("offers the owning device the operations accepted in %s", async (phase, canResume, canCancel) => {
        const { dialog, management, render } = setupDialog(lockedStatus("device-a", phase));
        await dialog.refresh();
        expect(render).toHaveBeenLastCalledWith(expect.objectContaining({
            view: expect.objectContaining({ kind: "locked", canResume, canCancel }),
        }));
        if (!canResume) await dialog.resume();
        if (!canCancel) await dialog.cancel();
        expect(management.resume).not.toHaveBeenCalled();
        expect(management.cancel).not.toHaveBeenCalled();
    });

    it("shows the setting to turn off when on-demand Fetch prevents collection", async () => {
        const { dialog, management, render } = setupDialog(openStatus());
        const refusal = new CouchDBGCTransferBlockedError("on-demand-fetch-enabled");
        management.run.mockRejectedValueOnce(refusal);

        await dialog.refresh();
        await dialog.collect();

        expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ busy: false, error: refusal.message }));
    });

    it("requires explicit confirmation for enrolment and describes generation-zero summaries", async () => {
        const status = { ...openStatus(), control: undefined };
        const { dialog, management, selectedReview, confirm, render } = setupDialog(status);
        management.review.mockResolvedValue(
            review({
                kind: "blocked",
                scope: { ...selectedReview.scope!, controlRevision: null, control: undefined },
                control: undefined,
                candidates: [],
                candidateCount: 0,
                blockers: [{ code: "gc-not-enabled", participantIds: [], chunkIds: [], count: 1, scope: "remote" }],
            })
        );
        confirm.mockResolvedValue("no");

        await dialog.refresh();
        expect(confirm).not.toHaveBeenCalled();
        await dialog.enrol();

        expect(confirm).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining("generation-zero (G0) summaries the next time they sync"),
            "Enable Coordinated GC for this remote"
        );
        expect(management.enrol).not.toHaveBeenCalled();
        expect(management.run).not.toHaveBeenCalled();
        expect(render).toHaveBeenLastCalledWith(
            expect.objectContaining({
                message: "Enabling Coordinated GC was cancelled. No Chunks were changed.",
            })
        );
    });

    it("keeps successful cancellation visible and removes old recovery actions when status fails", async () => {
        const { dialog, management, render } = setupDialog(lockedStatus("device-a"));
        await dialog.refresh();
        management.cancel.mockResolvedValue({ kind: "cancelled" });
        management.readStatus.mockRejectedValue(new Error("offline"));

        await dialog.cancel();
        await dialog.cancel();
        await dialog.resume();

        expect(management.cancel).toHaveBeenCalledExactlyOnceWith("run-one");
        expect(management.resume).not.toHaveBeenCalled();
        expect(render).toHaveBeenLastCalledWith(
            expect.objectContaining({
                view: { kind: "unavailable" },
                message: "The previous collection was cancelled.",
                error: "The result is shown above, but the remote could not be refreshed.",
            })
        );
    });

    it("requires a separate confirmation and collects the exact review once while busy", async () => {
        const { dialog, management, selectedReview, confirm } = setupDialog();
        const confirmation = promiseWithResolvers<"yes" | "no">();
        confirm.mockReturnValue(confirmation.promise);

        await dialog.refresh();
        expect(confirm).not.toHaveBeenCalled();
        expect(management.run).not.toHaveBeenCalled();

        const collection = dialog.collect();
        await dialog.collect();
        await dialog.refresh();
        confirmation.resolve("yes");
        await collection;

        expect(confirm).toHaveBeenCalledOnce();
        expect(management.run).toHaveBeenCalledOnce();
        expect(management.run.mock.calls[0]?.[0]).toBe(selectedReview);
        expect(management.readStatus).toHaveBeenCalledTimes(2);
    });

    it("shows a peer lock acquired after confirmation without attempting collection again", async () => {
        const { dialog, management, confirm, render } = setupDialog();
        const status = lockedStatus("device-b");
        management.readStatus.mockResolvedValueOnce(openStatus()).mockResolvedValue(status);
        management.run.mockResolvedValue({ kind: "blocked", reason: "locked" });

        await dialog.refresh();
        await dialog.collect();
        await dialog.collect();

        expect(confirm).toHaveBeenCalledOnce();
        expect(management.run).toHaveBeenCalledOnce();
        expect(management.readStatus).toHaveBeenCalledTimes(2);
        expect(management.review).toHaveBeenCalledOnce();
        expect(render).toHaveBeenLastCalledWith(
            expect.objectContaining({
                view: { kind: "locked", control: status.control, canResume: false, canCancel: false },
            })
        );
    });

    it("keeps release available after an incomplete release and hides it once copies are released", async () => {
        const control = { state: "open", completedGeneration: 1 } as const;
        const { dialog, management, render } = setupDialog({ ...openStatus(), control });
        management.review.mockResolvedValue(review({ control }));
        management.release.mockResolvedValueOnce(false);

        await dialog.refresh();
        await dialog.release();
        expect(render).toHaveBeenLastCalledWith(
            expect.objectContaining({ view: expect.objectContaining({ kind: "review", canRelease: true }) })
        );

        await dialog.release();
        await dialog.release();
        expect(management.release).toHaveBeenCalledTimes(2);
        expect(management.run).not.toHaveBeenCalled();
        expect(render).toHaveBeenLastCalledWith(
            expect.objectContaining({ view: expect.objectContaining({ kind: "review", canRelease: false }) })
        );
    });

    it("starts neither collection nor another refresh when closed during confirmation", async () => {
        const { dialog, management, confirm } = setupDialog();
        const confirmation = promiseWithResolvers<"yes" | "no">();
        confirm.mockReturnValue(confirmation.promise);

        await dialog.refresh();
        const collection = dialog.collect();
        dialog.close();
        confirmation.resolve("yes");
        await collection;
        await dialog.refresh();

        expect(management.run).not.toHaveBeenCalled();
        expect(management.readStatus).toHaveBeenCalledOnce();
    });

    it("starts no full review when closed during the initial status check", async () => {
        const { dialog, management } = setupDialog();
        const status = promiseWithResolvers<CoordinatedGcStatus>();
        management.readStatus.mockReturnValue(status.promise);

        const refresh = dialog.refresh();
        dialog.close();
        status.resolve(openStatus());
        await refresh;

        expect(management.review).not.toHaveBeenCalled();
    });

    it("starts no follow-up refresh if the collection finishes after the dialogue closes", async () => {
        const { dialog, management } = setupDialog();
        const started = promiseWithResolvers<void>();
        const result = promiseWithResolvers<GcCollectionOutcome>();
        management.run.mockImplementation(() => {
            started.resolve();
            return result.promise;
        });
        await dialog.refresh();

        const collection = dialog.collect();
        await started.promise;
        dialog.close();
        result.resolve({ kind: "completed", generation: 1, deletions: [], skipped: [] });
        await collection;

        expect(management.run).toHaveBeenCalledOnce();
        expect(management.readStatus).toHaveBeenCalledOnce();
    });

    it("keeps the collection result when refresh fails and invalidates the old review", async () => {
        const { dialog, management, render } = setupDialog();
        await dialog.refresh();
        management.readStatus.mockResolvedValue({ kind: "unavailable" });

        await dialog.collect();
        await dialog.collect();

        expect(management.run).toHaveBeenCalledOnce();
        expect(management.review).toHaveBeenCalledOnce();
        expect(render).toHaveBeenLastCalledWith(
            expect.objectContaining({
                view: { kind: "unavailable" },
                message: expect.stringContaining("Collection generation 1 completed"),
                error: "The result is shown above, but the remote could not be refreshed.",
            })
        );
    });

    it("clears only local history Pins after confirmation and requires a new review before collecting", async () => {
        const { dialog, management, clearHistoryPins, confirm } = setupDialog();
        await dialog.refresh();

        confirm.mockResolvedValueOnce("no");
        await dialog.clearPins();
        expect(clearHistoryPins).not.toHaveBeenCalled();

        await dialog.clearPins();
        await dialog.collect();
        expect(clearHistoryPins).toHaveBeenCalledOnce();
        expect(management.readStatus).toHaveBeenCalledOnce();
        expect(management.review).toHaveBeenCalledOnce();
        expect(management.run).not.toHaveBeenCalled();
    });

    it.each(["status", "review"])("permits local Pin clearing when the %s is unavailable", async (failed) => {
        const { dialog, management, clearHistoryPins, confirm } = setupDialog();
        if (failed === "status") {
            management.readStatus.mockResolvedValue({ kind: "unavailable" });
        } else {
            management.review.mockRejectedValue(new Error("offline"));
        }

        await dialog.refresh();
        await dialog.collect();
        await dialog.clearPins();

        expect(confirm).toHaveBeenCalledExactlyOnceWith(
            "Clear the history Pins captured by this device?",
            "Clear history Pins"
        );
        expect(clearHistoryPins).toHaveBeenCalledOnce();
        expect(management.run).not.toHaveBeenCalled();
        expect(management.readStatus).toHaveBeenCalledOnce();
        expect(management.review).toHaveBeenCalledTimes(failed === "status" ? 0 : 1);
    });

    it("shows only the owning device's lock details when review sees a lock after the open status", async () => {
        const { dialog, management, clearHistoryPins, confirm, render } = setupDialog();
        const { control } = lockedStatus("device-b");
        management.review.mockResolvedValue(review({ kind: "blocked", control }));

        await dialog.refresh();
        await dialog.clearPins();
        await dialog.resume();

        expect(render).toHaveBeenLastCalledWith(
            expect.objectContaining({
                view: { kind: "locked", control, canResume: false, canCancel: false },
            })
        );
        expect(confirm).not.toHaveBeenCalled();
        expect(clearHistoryPins).not.toHaveBeenCalled();
        expect(management.resume).not.toHaveBeenCalled();
    });
});
