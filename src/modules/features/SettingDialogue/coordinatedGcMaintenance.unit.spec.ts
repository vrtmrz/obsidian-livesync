import { describe, expect, it, vi } from "vitest";
import type { CoordinatedGcReview } from "@/serviceFeatures/coordinatedGC/managementView";
import { runConfirmedGcCollection, summariseCoordinatedGcReview } from "./coordinatedGcMaintenance";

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

describe("coordinated garbage collection Maintenance actions", () => {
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
        expect(summariseCoordinatedGcReview(interrupted)).toMatchObject({ canResume: true, canCancel: false, canRelease: false });
        const preparing = review({
            kind: "blocked",
            control: { state: "preparing", runId: "run-one", owner: "device-a", started: 123, completedGeneration: 0 },
        });
        expect(summariseCoordinatedGcReview(preparing)).toMatchObject({ canResume: true, canCancel: true });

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
