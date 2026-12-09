import type { StandardIo } from "@vrtmrz/livesync-commonlib/context";
import {
    GCCatchUpRequiredError,
    GCRemoteMismatchError,
    GCSettingsIncompatibleError,
    GCStateError,
    GCLockConflictError,
} from "@vrtmrz/livesync-commonlib/replication";
import type { CoordinatedGCStatus, ObservedGCTarget } from "@/serviceFeatures/coordinatedGCMaintenance.ts";
import { writeStderrLine, writeStdoutLine } from "@/apps/cli/cliOutput";
import type { CLIGCCommandOperations, CoordinatedGCCommand } from "./types";

type CoordinatedGCCommandContext = {
    standardIo: StandardIo;
    operations: CLIGCCommandOperations;
};

function errorMessage(error: unknown): string {
    if (
        error instanceof GCCatchUpRequiredError ||
        error instanceof GCRemoteMismatchError ||
        error instanceof GCSettingsIncompatibleError ||
        error instanceof GCStateError ||
        error instanceof GCLockConflictError
    ) {
        return error.message;
    }
    const name = error instanceof Error ? error.name : "unknown error";
    return `The operation failed (${name}). Run with --debug for additional CLI diagnostics.`;
}

function reportFailure(standardIo: StandardIo, command: CoordinatedGCCommand, error: unknown): false {
    writeStderrLine(standardIo, `[Error] ${command} failed: ${errorMessage(error)}`);
    return false;
}

function statusLine(standardIo: StandardIo, status: CoordinatedGCStatus): void {
    writeStdoutLine(standardIo, `[Status] Coordinated GC: ${status.useCoordinatedGC ? "enabled" : "disabled"}`);
    if (!status.isSetUp) {
        writeStdoutLine(standardIo, `[Status] Remote GC: not set up`);
    } else {
        const generation = status.remoteGeneration === undefined ? "unknown" : status.remoteGeneration;
        const lockState = status.lockState ?? "unknown";
        writeStdoutLine(standardIo, `[Status] Remote GC: generation ${generation} (${lockState})`);
    }
    writeStdoutLine(standardIo, `[Status] Local database generation: ${status.lastAppliedGC}`);
    const membership = !status.hasRemoteMilestone
        ? "unavailable (no remote GC milestone)"
        : status.rejoinRequired
          ? "rejoin required"
          : status.enrolled
            ? "enrolled"
            : "not enrolled";
    writeStdoutLine(standardIo, `[Status] Membership: ${membership}`);
    writeStdoutLine(standardIo, `[Status] Applying local database generation: ${status.applyingGeneration ?? "none"}`);
    writeStdoutLine(standardIo, `[Status] Active local collection: ${status.activeRun ? "yes" : "no"}`);
    for (const guidance of status.guidance) {
        writeStdoutLine(standardIo, `[Status] Guidance: ${guidance}`);
    }
}

function requireTarget(
    standardIo: StandardIo,
    command: CoordinatedGCCommand,
    status: CoordinatedGCStatus
): ObservedGCTarget | undefined {
    if (!status.hasRemoteMilestone || !status.target) {
        writeStderrLine(
            standardIo,
            `[Error] ${command} requires a Coordinated GC milestone on the configured CouchDB remote.`
        );
        return undefined;
    }
    return status.target;
}

function noGenerationAvailable(standardIo: StandardIo): true {
    writeStdoutLine(standardIo, `[Done] No Coordinated GC generation is available to apply.`);
    return true;
}

function membershipChangeBlock(status: CoordinatedGCStatus): string | undefined {
    if (status.ownedUnfinishedRun) {
        return `This device owns an unfinished collection. Run gc-collect to resume it.`;
    }
    if (status.isSetUp && status.lockState !== "open") {
        return `Coordinated GC is in progress on another device. Try again when it is open.`;
    }
    if (!status.isSetUp && status.activeRun) {
        return `This local database has an active collection marker. Synchronise with CouchDB before enrolling.`;
    }
    return undefined;
}

function settingsBlock(status: CoordinatedGCStatus): string | undefined {
    return status.guidance.length > 0 ? status.guidance.join(" ") : undefined;
}

async function runGCEnrolCommand(
    status: CoordinatedGCStatus,
    { standardIo, operations }: CoordinatedGCCommandContext
): Promise<boolean> {
    if (status.enrolled && !status.rejoinRequired) {
        writeStdoutLine(standardIo, `[Done] This device is already enrolled. No change was needed.`);
        return true;
    }
    const target = requireTarget(standardIo, "gc-enrol", status);
    if (!target) {
        return false;
    }
    const block = settingsBlock(status) ?? membershipChangeBlock(status);
    if (block) {
        writeStderrLine(standardIo, `[Error] ${block}`);
        return false;
    }

    const rejoining = status.rejoinRequired;
    if (rejoining) {
        await operations.rejoin(target);
    } else {
        await operations.enrol(target);
    }
    const action = rejoining ? "Rejoined" : "Enrolled";
    writeStdoutLine(standardIo, `[Done] ${action} this device. Synchronise to publish its retained references.`);
    return true;
}

function collectionBlock(status: CoordinatedGCStatus): string | undefined {
    if (status.isSetUp && status.lockState !== "open") {
        return `Coordinated GC is in progress on another device. Try again when it is open.`;
    }
    if (status.activeRun) {
        return `This local database has an active collection marker. Synchronise with CouchDB before collecting.`;
    }
    if (!status.isSetUp || !status.enrolled || status.rejoinRequired) {
        return `Enrol or rejoin this device with gc-enrol before collecting.`;
    }
    if (
        status.remoteGeneration !== undefined &&
        (status.lastAppliedGC < status.remoteGeneration || status.applyingGeneration !== undefined)
    ) {
        return `Apply generation ${status.remoteGeneration} with gc-apply before collecting.`;
    }
    return undefined;
}

async function runGCCollectCommand(
    status: CoordinatedGCStatus,
    { standardIo, operations }: CoordinatedGCCommandContext
): Promise<boolean> {
    const target = requireTarget(standardIo, "gc-collect", status);
    if (!target) {
        return false;
    }
    const resuming = status.ownedUnfinishedRun;
    const block = settingsBlock(status) ?? (resuming ? undefined : collectionBlock(status));
    if (block) {
        writeStderrLine(standardIo, `[Error] ${block}`);
        return false;
    }

    const result = resuming ? await operations.resume(target) : await operations.collect(target);
    if (result.status === "skipped") {
        writeStderrLine(
            standardIo,
            `[Error] Collection was skipped before deletion started. Refresh the status and retry when synchronisation is quiet.`
        );
        return false;
    }
    writeStdoutLine(standardIo, `[Done] Collection completed at generation ${result.generation}.`);
    writeStdoutLine(
        standardIo,
        `[Status] Local database generation applied: ${result.appliedLocally ? "yes" : "no"}`
    );
    if (!result.appliedLocally) {
        writeStderrLine(
            standardIo,
            `[Warning] Apply generation ${result.generation} to the local database with gc-apply before resuming synchronisation.`
        );
        return false;
    }
    return true;
}

function applyStateBlock(status: CoordinatedGCStatus): string | undefined {
    if (status.ownedUnfinishedRun) {
        return `This device owns an unfinished collection. Run gc-collect to resume it.`;
    }
    if (status.lockState !== "open") {
        return `Coordinated GC is in progress. Apply the generation after collection finishes.`;
    }
    if (status.rejoinRequired || !status.enrolled) {
        return `Enrol or rejoin this device with gc-enrol before applying a generation.`;
    }
    if (status.activeRun) {
        return `This local database has an active collection marker. Synchronise with CouchDB before applying a generation.`;
    }
    return undefined;
}

async function runGCApplyCommand(
    status: CoordinatedGCStatus,
    { standardIo, operations }: CoordinatedGCCommandContext
): Promise<boolean> {
    if (!status.hasRemoteMilestone || status.remoteGeneration === undefined || !status.isSetUp) {
        if (status.lastAppliedGC > 0 || status.applyingGeneration !== undefined || status.activeRun) {
            writeStderrLine(
                standardIo,
                "[Error] The local database still has a Coordinated GC binding, but the remote has no generation to apply. Verify the configured CouchDB remote."
            );
            return false;
        }
        return noGenerationAvailable(standardIo);
    }
    if (status.remoteGeneration < status.lastAppliedGC) {
        writeStderrLine(
            standardIo,
            `[Error] Remote Coordinated GC generation ${status.remoteGeneration} is older than local generation ${status.lastAppliedGC}. Verify the configured CouchDB remote.`
        );
        return false;
    }
    const stateBlock = applyStateBlock(status);
    if (stateBlock) {
        writeStderrLine(standardIo, `[Error] ${stateBlock}`);
        return false;
    }
    if (status.remoteGeneration === status.lastAppliedGC && status.applyingGeneration === undefined) {
        writeStdoutLine(
            standardIo,
            `[Done] Generation ${status.remoteGeneration} is already applied to the local database.`
        );
        return true;
    }
    const block = settingsBlock(status);
    if (block) {
        writeStderrLine(standardIo, `[Error] ${block}`);
        return false;
    }
    const target = requireTarget(standardIo, "gc-apply", status);
    if (!target) {
        return false;
    }

    const generation = await operations.catchUp(target);
    writeStdoutLine(standardIo, `[Done] Generation ${generation} applied to the local database.`);
    return true;
}

/** Run one explicit Coordinated GC maintenance command without opening a UI surface. */
export async function runCoordinatedGCCommand(
    command: CoordinatedGCCommand,
    commandArgs: readonly string[],
    context: CoordinatedGCCommandContext
): Promise<boolean> {
    const { standardIo, operations } = context;
    if (commandArgs.length !== 0) {
        writeStderrLine(standardIo, `[Error] ${command} does not accept command arguments.`);
        return false;
    }

    writeStdoutLine(standardIo, `[Command] ${command}`);
    try {
        const status = await operations.checkStatus();
        switch (command) {
            case "gc-status":
                statusLine(standardIo, status);
                return true;
            case "gc-enrol":
                return await runGCEnrolCommand(status, context);
            case "gc-collect":
                return await runGCCollectCommand(status, context);
            case "gc-apply":
                return await runGCApplyCommand(status, context);
        }
        return false;
    } catch (error) {
        return reportFailure(standardIo, command, error);
    }
}
