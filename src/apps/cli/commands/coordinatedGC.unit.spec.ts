import { describe, expect, it, vi } from "vitest";
import type { StandardIo } from "@vrtmrz/livesync-commonlib/context";
import { GCCatchUpRequiredError } from "@vrtmrz/livesync-commonlib/replication";
import type { ObservedGCTarget, CoordinatedGCStatus } from "@/serviceFeatures/coordinatedGCMaintenance.ts";
import { runCoordinatedGCCommand } from "./coordinatedGC";
import type { CLIGCCommandOperations } from "./types";

function createStandardIoMock() {
    return {
        readStdin: vi.fn(async () => ""),
        prompt: vi.fn(async () => ""),
        writeStdout: vi.fn((_chunk: string | Uint8Array) => undefined),
        writeStderr: vi.fn((_chunk: string | Uint8Array) => undefined),
    } satisfies StandardIo;
}

const target: ObservedGCTarget = {
    configurationIdentity: "remote configuration",
    deviceId: "device-1",
    databaseId: "database-1",
    remoteId: "remote-1",
    expectedControl: { exists: true, rev: "1-control" },
};

function makeStatus(overrides: Partial<CoordinatedGCStatus> = {}): CoordinatedGCStatus {
    return {
        remoteId: "remote-1",
        hasRemoteMilestone: true,
        isSetUp: true,
        remoteGeneration: 3,
        lockState: "open",
        memberCount: 1,
        enrolled: true,
        rejoinRequired: false,
        ownedUnfinishedRun: false,
        lastAppliedGC: 3,
        applyingGeneration: undefined,
        activeRun: false,
        useCoordinatedGC: true,
        readChunksOnline: false,
        useEden: false,
        guidance: [],
        target,
        ...overrides,
    };
}

function createOperations(status = makeStatus()) {
    return {
        checkStatus: vi.fn(async () => status),
        enrol: vi.fn(async () => undefined),
        rejoin: vi.fn(async () => undefined),
        collect: vi.fn<CLIGCCommandOperations["collect"]>(async () =>
            ({ status: "completed", generation: 4, appliedLocally: true })
        ),
        resume: vi.fn<CLIGCCommandOperations["resume"]>(async () =>
            ({ status: "completed", generation: 4, appliedLocally: true })
        ),
        catchUp: vi.fn(async () => 4),
    } satisfies CLIGCCommandOperations;
}

describe("Coordinated GC CLI commands", () => {
    it("reports status successfully when Coordinated GC is not set up", async () => {
        const standardIo = createStandardIoMock();
        const operations = createOperations(
            makeStatus({
                hasRemoteMilestone: false,
                isSetUp: false,
                remoteGeneration: undefined,
                lockState: undefined,
                memberCount: 0,
                enrolled: false,
                target: undefined,
            })
        );

        await expect(
            runCoordinatedGCCommand("gc-status", [], { standardIo, operations })
        ).resolves.toBe(true);

        expect(operations.checkStatus).toHaveBeenCalledOnce();
        expect(standardIo.writeStdout).toHaveBeenCalledWith(`[Status] Remote GC: not set up\n`);
        expect(standardIo.writeStdout).toHaveBeenCalledWith(
            `[Status] Membership: unavailable (no remote GC milestone)\n`
        );
        expect(standardIo.writeStderr).not.toHaveBeenCalled();
    });

    it("does not mutate membership when this database is already enrolled", async () => {
        const standardIo = createStandardIoMock();
        const operations = createOperations();

        await expect(runCoordinatedGCCommand("gc-enrol", [], { standardIo, operations })).resolves.toBe(true);

        expect(operations.enrol).not.toHaveBeenCalled();
        expect(operations.rejoin).not.toHaveBeenCalled();
        expect(standardIo.writeStdout).toHaveBeenCalledWith(
            `[Done] This device is already enrolled. No change was needed.\n`
        );
    });

    it("rejoins a replacement local database", async () => {
        const standardIo = createStandardIoMock();
        const operations = createOperations(makeStatus({ enrolled: false, rejoinRequired: true }));

        await expect(runCoordinatedGCCommand("gc-enrol", [], { standardIo, operations })).resolves.toBe(true);

        expect(operations.rejoin).toHaveBeenCalledExactlyOnceWith(target);
        expect(operations.enrol).not.toHaveBeenCalled();
    });

    it("collects and reports the generation and local application", async () => {
        const standardIo = createStandardIoMock();
        const operations = createOperations(makeStatus({ lastAppliedGC: 3 }));

        await expect(runCoordinatedGCCommand("gc-collect", [], { standardIo, operations })).resolves.toBe(true);

        expect(operations.collect).toHaveBeenCalledExactlyOnceWith(target);
        expect(operations.resume).not.toHaveBeenCalled();
        expect(standardIo.writeStdout).toHaveBeenCalledWith(`[Done] Collection completed at generation 4.\n`);
        expect(standardIo.writeStdout).toHaveBeenCalledWith(`[Status] Local database generation applied: yes\n`);
    });

    it("resumes an owned collection and reports when local application remains pending", async () => {
        const standardIo = createStandardIoMock();
        const operations = createOperations(makeStatus({ ownedUnfinishedRun: true }));
        operations.resume.mockResolvedValue({ status: "completed", generation: 4, appliedLocally: false });

        await expect(runCoordinatedGCCommand("gc-collect", [], { standardIo, operations })).resolves.toBe(false);

        expect(operations.resume).toHaveBeenCalledExactlyOnceWith(target);
        expect(operations.collect).not.toHaveBeenCalled();
        expect(standardIo.writeStdout).toHaveBeenCalledWith(`[Status] Local database generation applied: no\n`);
        expect(standardIo.writeStderr).toHaveBeenCalledWith(
            `[Warning] Apply generation 4 to the local database with gc-apply before resuming synchronisation.\n`
        );
    });

    it("reports a skipped collection without assuming why it was skipped", async () => {
        const standardIo = createStandardIoMock();
        const operations = createOperations();
        operations.collect.mockResolvedValueOnce({ status: "skipped" });

        await expect(runCoordinatedGCCommand("gc-collect", [], { standardIo, operations })).resolves.toBe(false);

        expect(standardIo.writeStderr).toHaveBeenCalledExactlyOnceWith(
            "[Error] Collection was skipped before deletion started. Refresh the status and retry when synchronisation is quiet.\n"
        );
    });

    it("does not collect while the local database is behind the remote generation", async () => {
        const standardIo = createStandardIoMock();
        const operations = createOperations(makeStatus({ lastAppliedGC: 2 }));

        await expect(runCoordinatedGCCommand("gc-collect", [], { standardIo, operations })).resolves.toBe(false);

        expect(operations.collect).not.toHaveBeenCalled();
        expect(standardIo.writeStderr).toHaveBeenCalledWith(
            `[Error] Apply generation 3 with gc-apply before collecting.\n`
        );
    });

    it("applies a newer generation and treats the already-applied latest generation as an idempotent success", async () => {
        const standardIo = createStandardIoMock();
        const behindOperations = createOperations(makeStatus({ lastAppliedGC: 2 }));

        await expect(
            runCoordinatedGCCommand("gc-apply", [], { standardIo, operations: behindOperations })
        ).resolves.toBe(true);

        expect(behindOperations.catchUp).toHaveBeenCalledExactlyOnceWith(target);
        expect(standardIo.writeStdout).toHaveBeenCalledWith(
            `[Done] Generation 4 applied to the local database.\n`
        );

        const currentOperations = createOperations();
        await expect(
            runCoordinatedGCCommand("gc-apply", [], { standardIo, operations: currentOperations })
        ).resolves.toBe(true);
        expect(currentOperations.catchUp).not.toHaveBeenCalled();
        expect(standardIo.writeStdout).toHaveBeenCalledWith(
            `[Done] Generation 3 is already applied to the local database.\n`
        );
    });

    it("rejects unexpected command arguments before reading GC status", async () => {
        const standardIo = createStandardIoMock();
        const operations = createOperations();

        await expect(
            runCoordinatedGCCommand("gc-status", ["unexpected"], { standardIo, operations })
        ).resolves.toBe(false);

        expect(operations.checkStatus).not.toHaveBeenCalled();
        expect(standardIo.writeStderr).toHaveBeenCalledWith(
            `[Error] gc-status does not accept command arguments.\n`
        );
    });

    it.each([
        [{ lastAppliedGC: 0 }, true],
        [{ lastAppliedGC: 1 }, false],
        [{ lastAppliedGC: 0, applyingGeneration: 1 }, false],
        [{ lastAppliedGC: 0, activeRun: true }, false],
    ] as const)("handles an absent control document with local state %j", async (localState, success) => {
        const standardIo = createStandardIoMock();
        const operations = createOperations(makeStatus({
            isSetUp: false, remoteGeneration: undefined, lockState: undefined, ...localState,
        }));

        await expect(runCoordinatedGCCommand("gc-apply", [], { standardIo, operations })).resolves.toBe(success);

        expect(operations.catchUp).not.toHaveBeenCalled();
        if (success) {
            expect(standardIo.writeStdout).toHaveBeenCalledWith(
                "[Done] No Coordinated GC generation is available to apply.\n"
            );
            expect(standardIo.writeStderr).not.toHaveBeenCalled();
        } else {
            expect(standardIo.writeStdout).not.toHaveBeenCalledWith(expect.stringContaining("[Done]"));
            expect(standardIo.writeStderr).toHaveBeenCalledWith(expect.stringContaining("local database still has"));
        }
    });

    it("rejects a remote generation older than the local generation", async () => {
        const standardIo = createStandardIoMock();
        const operations = createOperations(makeStatus({ remoteGeneration: 2, lastAppliedGC: 3 }));

        await expect(runCoordinatedGCCommand("gc-apply", [], { standardIo, operations })).resolves.toBe(false);

        expect(operations.catchUp).not.toHaveBeenCalled();
        expect(standardIo.writeStdout).not.toHaveBeenCalledWith(expect.stringContaining("[Done]"));
        expect(standardIo.writeStderr).toHaveBeenCalledWith(
            "[Error] Remote Coordinated GC generation 2 is older than local generation 3. Verify the configured CouchDB remote.\n"
        );
    });

    it("prints the recovery guidance when Catch-up is required", async () => {
        const standardIo = createStandardIoMock();
        const operations = createOperations(makeStatus({ lastAppliedGC: 2 }));
        const guidance = "Apply the new Coordinated GC generation before resuming synchronisation.";
        operations.catchUp.mockRejectedValue(new GCCatchUpRequiredError(guidance));

        await expect(runCoordinatedGCCommand("gc-apply", [], { standardIo, operations })).resolves.toBe(false);

        expect(standardIo.writeStderr).toHaveBeenCalledExactlyOnceWith(`[Error] gc-apply failed: ${guidance}\n`);
    });

    it("does not print raw connection details from an unexpected error", async () => {
        const standardIo = createStandardIoMock();
        const operations = createOperations();
        operations.checkStatus.mockRejectedValue(new Error("https://user:secret@example.invalid/database"));

        await expect(runCoordinatedGCCommand("gc-status", [], { standardIo, operations })).resolves.toBe(false);

        expect(standardIo.writeStderr).toHaveBeenCalledWith(
            `[Error] gc-status failed: The operation failed (Error). Run with --debug for additional CLI diagnostics.\n`
        );
        expect(standardIo.writeStderr).not.toHaveBeenCalledWith(expect.stringContaining("secret"));
    });
});
