import {
    ExtraOnLocal,
    FullScanModes,
    isVaultScanCompleted,
    synchroniseAllFilesBetweenDBandStorage,
} from "@vrtmrz/livesync-commonlib/compat/serviceFeatures/offlineScanner";
import { UnresolvedErrorManager } from "@vrtmrz/livesync-commonlib/compat/services/base/UnresolvedErrorManager";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import { keepJoinedDeviceName, UnsupportedEncryptedDocumentFormatError } from "@vrtmrz/livesync-commonlib/replication";
import { writeStderrLine } from "@/apps/cli/cliOutput";
import type { CLICommandContext, FetchCommand } from "./types";

async function runFastFetch(core: CLICommandContext["core"], deleteRemoteDeleted: boolean): Promise<void> {
    const { API, setting, appLifecycle, context } = core.services;
    const { rebuilder } = core.serviceModules;
    const { doNotSuspendOnFetching } = setting.currentSettings();

    // The Rebuilder selects the app ID during reset. Use that same scope before its first
    // checkpoint lookup, but leave the settings file untouched until reconstruction succeeds.
    await keepJoinedDeviceName(setting.config, () =>
        setting.applyPartial({
            additionalSuffixOfDatabaseName: API.getAppID() || "",
            doNotSuspendOnFetching: false,
        })
    );
    try {
        // Each invocation starts fresh. Transport retries still use this run's durable progress.
        await rebuilder.clearFastFetchCheckpoint();
        await rebuilder.$fetchLocalDBFast(!deleteRemoteDeleted);
        if (!deleteRemoteDeleted) return;

        // As in Simple Fetch, apply the explicit policy only after the download succeeds,
        // while ordinary reflection is suspended. Never infer deletion from a missing record.
        const result = await synchroniseAllFilesBetweenDBandStorage(
            core,
            createInstanceLogFunction("fetch-fast", API),
            new UnresolvedErrorManager(appLifecycle, context.events),
            {
                mode: FullScanModes.NEWER_WINS,
                extraOnLocal: ExtraOnLocal.DELETE_DB_DELETED,
                showingNotice: true,
                ignoreSuspending: true,
                omitEvents: true,
                strictContentCheck: true,
            }
        );
        if (!isVaultScanCompleted(result)) throw new Error("Fast Fetch could not finish updating the Vault.");
        if (!(await rebuilder.finishRebuild())) throw new Error("Fast Fetch could not finalise the rebuilt database.");
    } finally {
        if (doNotSuspendOnFetching) {
            await setting.applyPartial({ doNotSuspendOnFetching });
        }
    }
}

export async function runFetchCommand(
    core: CLICommandContext["core"],
    command: FetchCommand,
    deleteRemoteDeleted: boolean
): Promise<boolean> {
    const { standardIo } = core.services.context;
    writeStderrLine(standardIo, `[Command] ${command}`);
    try {
        if (command === "fetch-fast") {
            await runFastFetch(core, deleteRemoteDeleted);
        } else {
            // Standard Fetch replaces the local database without first storing local files.
            await core.serviceModules.rebuilder.$fetchLocal(false, true);
        }
        return true;
    } catch (error) {
        if (UnsupportedEncryptedDocumentFormatError.findIn(error)) {
            writeStderrLine(
                standardIo,
                "[Error] Fetch stopped because the remote database contains data in an unsupported E2EE format."
            );
            writeStderrLine(
                standardIo,
                "Please back up the Vaults and the remote database. " +
                    "On another device whose Vault contains all the files and changes you need, " +
                    "rebuild the remote database ('rebuild --force' in the CLI). " +
                    `Then run '${command} --force' again on this device.`
            );
        } else {
            writeStderrLine(standardIo, "[Error] Fetch failed:", error);
        }
        return false;
    }
}
