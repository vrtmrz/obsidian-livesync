import { describe, expect, it, vi } from "vitest";
import type { ChunkCandidateResult } from "@vrtmrz/livesync-commonlib/diagnostics";
import type { CouchDBGcCollectionRequest, GcCollectionOutcome } from "@vrtmrz/livesync-commonlib/replication";
import {
    createCoordinatedGcManagementView,
    type CoordinatedGcManagementContext,
    type CoordinatedGcReview,
} from "./managementView";

const candidate = { id: "chunk-one", rev: "3-source" };
const outcome: GcCollectionOutcome = { kind: "completed", generation: 1, deletions: [], skipped: [] };

function diagnostics(): ChunkCandidateResult {
    return {
        status: "complete",
        protected: [],
        candidates: [candidate.id],
        held: [],
        coverage: {
            enumerationComplete: true,
            documentsInspected: 1,
            documentsRetainingAllAvailableHistory: 1,
            changedDuringRun: false,
        },
        issues: [],
    };
}

function review(kind: CoordinatedGcReview["kind"] = "ready"): CoordinatedGcReview {
    return {
        kind,
        remoteId: "remote-one",
        localDatabaseId: "local-one",
        members: [],
        control: undefined,
        diagnostics: diagnostics(),
        pendingCoverage: [],
        candidates: [candidate],
        candidateCount: 1,
        candidateLimit: 100,
        counts: { live: 1, protected: 0, candidate: 1, held: 0 },
        deferredCandidateCount: 0,
        blockers: [],
    };
}

function context(session: object = {}): CoordinatedGcManagementContext {
    return { localDatabaseId: "local-one", session, settingsFingerprint: "settings-one" };
}

function makeView(overrides: Record<string, unknown> = {}, boundContext = context()) {
    const dependencies = {
        readStatus: vi.fn(async () => ({ kind: "unavailable" as const })),
        inspect: vi.fn(async () => ({ review: review(), context: boundContext })),
        currentContext: vi.fn(async () => boundContext),
        enrol: vi.fn(async () => ({ kind: "enrolled" as const, revision: "1-control" })),
        collect: vi.fn(async (_request: CouchDBGcCollectionRequest) => outcome),
        resume: vi.fn(async () => outcome),
        cancel: vi.fn(async () => ({ kind: "cancelled" as const, runId: "run-one" })),
        release: vi.fn(async () => false),
        recheckCandidates: vi.fn(async () => new Set([candidate.id])),
        createRunId: () => "run-one",
        now: () => 123,
        ...overrides,
    };
    return { view: createCoordinatedGcManagementView(dependencies), dependencies, boundContext };
}

describe("coordinated GC management view", () => {
    it("exposes status without running a review or management action", async () => {
        const status = { kind: "available" as const, observerDeviceId: "laptop", control: undefined };
        const { view, dependencies } = makeView({ readStatus: vi.fn(async () => status) });

        await expect(view.readStatus()).resolves.toEqual(status);
        expect(dependencies.readStatus).toHaveBeenCalledTimes(1);
        expect(dependencies.inspect).not.toHaveBeenCalled();
        expect(dependencies.collect).not.toHaveBeenCalled();
        expect(dependencies.enrol).not.toHaveBeenCalled();
    });

    it("reports unavailable when the status reader fails", async () => {
        const { view } = makeView({ readStatus: vi.fn(async () => Promise.reject(new Error("read failed"))) });

        await expect(view.readStatus()).resolves.toEqual({ kind: "unavailable" });
    });

    it("does not run a blocked projection", async () => {
        const { view, dependencies } = makeView({
            inspect: vi.fn(async () => ({ review: review("blocked"), context: context() })),
        });
        const preview = await view.review();

        await expect(view.run(preview)).rejects.toThrow("review is unavailable");
        expect(dependencies.collect).not.toHaveBeenCalled();
    });

    it("runs the latest provisional preview through the same guarded collection action", async () => {
        const boundContext = context();
        const { view, dependencies } = makeView({
            inspect: vi.fn(async () => ({ review: review("provisional"), context: boundContext })),
        }, boundContext);
        const preview = await view.review();

        await expect(view.run(preview)).resolves.toEqual(outcome);
        expect(dependencies.collect).toHaveBeenCalledTimes(1);
    });

    it("runs only the private exact candidate selection from the latest review", async () => {
        const { view, dependencies } = makeView();
        const preview = await view.review();

        (preview.candidates as Array<{ id: string; rev: string }>)[0] = { id: "changed", rev: "changed" };
        await expect(view.run(preview)).resolves.toEqual(outcome);
        const request = dependencies.collect.mock.calls[0]?.[0];
        expect(request).toMatchObject({ runId: "run-one", started: 123, candidates: [candidate] });
        await expect(request?.recheckCandidates({} as never)).resolves.toEqual(new Set([candidate.id]));
    });

    it("rejects an older review and a changed local or remote session", async () => {
        const { view, dependencies, boundContext } = makeView();
        const first = await view.review();
        const latest = await view.review();
        await expect(view.run(first)).rejects.toThrow("review is unavailable");

        dependencies.currentContext.mockResolvedValue({ ...boundContext, session: {} });
        await expect(view.run(latest)).rejects.toThrow("changed after");
        expect(dependencies.collect).not.toHaveBeenCalled();
    });
});
