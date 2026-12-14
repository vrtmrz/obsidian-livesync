import { REMOTE_MINIO } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { isLiveSyncJournalReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/journal/LiveSyncJournalReplicator";
import type { StandardIo } from "@vrtmrz/livesync-commonlib/context";
import { writeStderrLine, writeStdoutLine } from "@/apps/cli/cliOutput";
import {
    getJournalMaintenanceArgumentUsage,
    parseJournalMaintenanceRequest,
    type CLICommandContext,
    type CLIOptions,
    type JournalMaintenanceCommand,
} from "./types";

type JournalMaintenanceOptions = Pick<CLIOptions, "commandArgs"> & {
    command: JournalMaintenanceCommand;
};

type JournalMaintenanceContext = {
    standardIo: StandardIo;
    getActiveReplicator: CLICommandContext["core"]["services"]["replicator"]["getActiveReplicator"];
    currentSettings: CLICommandContext["core"]["services"]["setting"]["currentSettings"];
};

/** Rescan or reset only the active Object Storage Replicator's local Journal history. */
export async function runJournalMaintenanceCommand(
    options: JournalMaintenanceOptions,
    context: JournalMaintenanceContext
): Promise<boolean> {
    const { command, commandArgs } = options;
    const { standardIo } = context;
    const request = parseJournalMaintenanceRequest(command, commandArgs);

    if (!request) {
        writeStderrLine(
            standardIo,
            `[Error] ${command} requires one argument: ${getJournalMaintenanceArgumentUsage(command)}`
        );
        return false;
    }

    const requestedDirection = request.command === "journal-rescan" ? request.direction : request.scope;
    writeStdoutLine(standardIo, `[Command] ${command} ${requestedDirection}`);
    const settings = context.currentSettings();
    if (settings.remoteType !== REMOTE_MINIO) {
        writeStderrLine(standardIo, `[Error] ${command} is available only for Object Storage`);
        return false;
    }

    const replicator = context.getActiveReplicator();
    if (!isLiveSyncJournalReplicator(replicator)) {
        writeStderrLine(
            standardIo,
            `[Error] The active Object Storage Replicator does not support Journal maintenance`
        );
        return false;
    }

    const result =
        request.command === "journal-rescan"
            ? await replicator.rescanJournal(settings, request.direction, true)
            : await replicator.resetJournalHistory(settings, request.scope);
    if (result !== "completed") {
        writeStderrLine(standardIo, `[Error] ${command} ${requestedDirection} did not complete (${result})`);
        return false;
    }
    return true;
}
