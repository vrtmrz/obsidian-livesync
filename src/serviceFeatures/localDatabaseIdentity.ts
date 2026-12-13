import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import {
    classifySavedIdentity,
    compareLocalDatabaseIdentity,
    encodeIdentity,
    readNodeId,
    readPouchIdentity,
    type DecodedIdentity,
} from "@vrtmrz/livesync-commonlib/compat/pouchdb/localDatabaseIdentity";
import type { EntryDoc } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import { LOG_LEVEL_INFO, LOG_LEVEL_NOTICE, LOG_LEVEL_VERBOSE } from "octagonal-wheels/common/logger";
import { fireAndForget } from "octagonal-wheels/promises";
import type PouchDB from "pouchdb-core";
import { $msg } from "@/common/translation";

type IdentityDialogueHost = Pick<NecessaryServices<"API" | "UI" | "setting" | "appLifecycle", never>, "services">;

type IdentityHost = NecessaryServices<
    "API" | "UI" | "setting" | "database" | "databaseEvents" | "appLifecycle",
    "rebuilder"
>;

/** Services and modules needed to durably accept a database identity. */
type IdentitySaveHost = NecessaryServices<"setting", "rebuilder">;

type PouchReader = <T>(operation: (database: PouchDB.Database<EntryDoc>) => Promise<T>) => Promise<T>;

type IdentityDialogueReason = "mismatch" | "failure" | "no-history" | "open-failure";

type Inspection =
    | { readonly outcome: "continue" }
    | { readonly outcome: "register"; readonly encoded: string }
    | { readonly outcome: "mismatch"; readonly saved: string; readonly observed: string }
    | { readonly outcome: "failure" | "no-history" };

/** Enter SCRAM before any dialogue: hold file reflection in both directions until restart. */
async function enterScram(
    host: IdentityDialogueHost,
    log: ReturnType<typeof createInstanceLogFunction>
): Promise<void> {
    try {
        await host.services.setting.applyPartial({ suspendFileWatching: true, suspendParseReplicationResult: true }, true);
    } catch (error) {
        // applyPartial has already enabled both switches for this session.
        log($msg("Could not save the suspension settings. Staying paused for this session."), LOG_LEVEL_NOTICE);
        log(error, LOG_LEVEL_VERBOSE);
    }
}

/** Only an existing node ID establishes prior use when the Vault has no identity record yet. */
async function inspectLegacyNode(
    observed: DecodedIdentity,
    read: PouchReader,
    log: ReturnType<typeof createInstanceLogFunction>
): Promise<Inspection> {
    const node = await read((pouch) => readNodeId(pouch));
    if (!node) {
        log("The local database identity could not be confirmed. Staying paused.", LOG_LEVEL_INFO);
        return { outcome: "failure" };
    }
    if (node.nodeId === null) {
        log("The local database has no saved identity to verify against. Staying paused.", LOG_LEVEL_INFO);
        return { outcome: "no-history" };
    }
    return { outcome: "register", encoded: encodeIdentity(observed.name, observed.pouchId) };
}

/** Inspect the selected Pouch. Only first registration requires a node-document read. */
async function inspectSelectedDatabase(
    savedValue: unknown,
    read: PouchReader,
    log: ReturnType<typeof createInstanceLogFunction>
): Promise<Inspection> {
    const saved = classifySavedIdentity(savedValue);
    if (saved.state === "malformed") {
        log($msg("The saved local database identity is malformed. Staying paused."), LOG_LEVEL_NOTICE);
        return { outcome: "failure" };
    }
    const observed = await read((pouch) => readPouchIdentity(pouch));
    if (!observed) {
        log("The local database identity could not be confirmed. Staying paused.", LOG_LEVEL_INFO);
        return { outcome: "failure" };
    }
    if (saved.state === "absent") return inspectLegacyNode(observed, read, log);
    const comparison = compareLocalDatabaseIdentity(saved.encoded, observed);
    if (comparison === "Full Matched") {
        return { outcome: "continue" };
    }
    log(
        $msg("The local database does not match the saved record for this Vault (${comparison}). Staying paused.", {
            comparison,
        }),
        LOG_LEVEL_INFO
    );
    return { outcome: "mismatch", saved: saved.encoded, observed: encodeIdentity(observed.name, observed.pouchId) };
}

/**
 * Save an accepted identity and discard any stale initial-fetch checkpoint first.
 * Checkpoints belong to the previously recorded Fetch target, so changing the
 * accepted database invalidates them. The caller supplies the freshness guard, which
 * runs before and after invalidation; live settings change only on durable success.
 */
async function saveAcceptedIdentity(
    host: IdentitySaveHost,
    log: ReturnType<typeof createInstanceLogFunction>,
    encoded: string,
    isCurrent: () => boolean
): Promise<boolean> {
    if (!isCurrent()) return false;
    try {
        await host.serviceModules.rebuilder.clearFastFetchCheckpoint();
    } catch (error) {
        log($msg("Could not remove the previous Fast Fetch checkpoint. Staying paused."), LOG_LEVEL_NOTICE);
        log(error, LOG_LEVEL_VERBOSE);
        return false;
    }
    if (!isCurrent()) return false;
    try {
        await host.services.setting.savePartialSettings({ localDatabaseIdentity: encoded });
        return true;
    } catch (error) {
        log($msg("Could not save the local database identity. Staying paused."), LOG_LEVEL_NOTICE);
        log(error, LOG_LEVEL_VERBOSE);
        return false;
    }
}

/** Describe only what the check established, even when first registration failed. */
function identityExplanation(reason: Exclude<IdentityDialogueReason, "open-failure">): string {
    switch (reason) {
        case "mismatch":
            return $msg("The local database does not match the saved record for this Vault.");
        case "no-history":
            return $msg("We could not find a record of which local database this Vault used before.");
        case "failure":
            return $msg("We could not confirm that this is the correct local database for this Vault.");
    }
}

/** Give the next action for this failure. Only a readable mismatch can be accepted. */
function identityDialogueText(reason: IdentityDialogueReason): { title: string; message: string } {
    const pause = $msg(
        "Self-hosted LiveSync pauses file updates and synchronisation if the local database cannot be verified."
    );
    const report = $msg("To see the detailed log, close this dialogue and search for **Generate full report** in the command palette.");
    const guide = $msg("Please also refer to the troubleshooting guide in the Self-hosted LiveSync repository.");
    if (reason === "open-failure") {
        return {
            title: $msg("Could not start the local database"),
            message: `${pause}\n\n${$msg("We recommend restarting Obsidian to try again.")}\n\n${report} ${guide}`,
        };
    }
    const explanation = identityExplanation(reason);
    const risk = $msg("Using this database could apply changes to the wrong version of a note.");
    const retry = $msg("We recommend restarting Obsidian to check the database again.");
    const message = `${pause}\n\n${explanation} ${risk}\n\n${retry}`;
    if (reason !== "mismatch") {
        const help = $msg("If the problem persists, stay paused and search for **Generate full report** in the command palette to check the detailed log.");
        return { title: $msg("Could not verify the local database"), message: `${message}\n\n${help} ${guide}` };
    }
    const adoption = $msg(
        "Deliberately copying, editing, or restoring this plug-in's `data.json` can leave a record for a different database. If you know this is the database you intend to keep, back up the Vault, then select **${action}**. This records this database for future checks and restarts Obsidian. After restarting, you may be asked whether to resume file monitoring and apply database changes to your Vault. Resuming these operations requires another restart.",
        { action: $msg("Use this local database") }
    );
    return {
        title: $msg("Local database mismatch detected"),
        message: `${message}\n\n${report} ${guide}\n\n${adoption}`,
    };
}

async function openIdentityDialogue(
    host: IdentityDialogueHost,
    reason: IdentityDialogueReason,
    isCurrent: () => boolean,
    adopt?: () => Promise<boolean>
): Promise<void> {
    if (!isCurrent()) return;
    const CLOSE = $msg("Close and stay paused");
    const RESTART = $msg("Restart Obsidian");
    const USE_THIS = $msg("Use this local database");
    const { title, message } = identityDialogueText(reason);
    const options = adopt ? [CLOSE, USE_THIS, RESTART] : [CLOSE, RESTART];
    const choice = await host.services.UI.confirm.askSelectStringDialogue(message, options, { title, defaultAction: CLOSE });
    if (!isCurrent()) return;
    if (choice === RESTART || (choice === USE_THIS && adopt && (await adopt()) && isCurrent())) {
        host.services.appLifecycle.performRestart();
    }
}

/** Handle a failed ordinary open. A returned veto never enters this path. */
export async function reportLocalDatabaseOpenFailure(
    host: IdentityDialogueHost,
    error: unknown,
    isCurrent: () => boolean
): Promise<void> {
    if (!isCurrent() || !host.services.setting.currentSettings().isConfigured) return;
    const log = createInstanceLogFunction("SF:LocalDatabaseIdentity", host.services.API);
    log("Self-hosted LiveSync could not open the local database. Staying paused.", LOG_LEVEL_INFO);
    log(error, LOG_LEVEL_VERBOSE);
    await enterScram(host, log);
    fireAndForget(openIdentityDialogue(host, "open-failure", isCurrent));
}

/**
 * Check ordinary opens before node IDs are issued. An explicit reset records its own target.
 * Enter SCRAM before offering a decision, which can outlive rollback of the rejected owner.
 */
export function useLocalDatabaseIdentityFeature(host: IdentityHost): void {
    const log = createInstanceLogFunction("SF:LocalDatabaseIdentity", host.services.API);
    let dialogueOpen = false;
    host.services.databaseEvents.onDatabaseInitialisation.addHandler(async (db, purpose) => {
        if (!host.services.setting.currentSettings().isConfigured) return true;
        if (purpose === "reset-target") return true;
        const database = host.services.database;
        const selection = database.readiness.capture();
        // Rollback may close this owner while its dialogue is still open.
        const isCurrent = () => {
            const current = database.localDatabaseDirect;
            return selection.isCurrent() && (current === null || current === db);
        };
        const result = await inspectSelectedDatabase(
            host.services.setting.currentSettings().localDatabaseIdentity,
            (operation) => db.readFromDatabase(operation),
            log
        );
        if (!isCurrent()) return false;
        if (result.outcome === "continue") return true;
        if (result.outcome === "register") {
            if (await saveAcceptedIdentity(host, log, result.encoded, isCurrent)) return true;
            if (!isCurrent()) return false;
        }

        const adopt =
            result.outcome === "mismatch"
                ? () => saveAcceptedIdentity(host, log, result.observed, () =>
                      isCurrent() && host.services.setting.currentSettings().localDatabaseIdentity === result.saved
                  )
                : undefined;
        await enterScram(host, log);
        if (dialogueOpen) return false;
        dialogueOpen = true;
        const reason = result.outcome === "register" ? "failure" : result.outcome;
        fireAndForget(openIdentityDialogue(host, reason, isCurrent, adopt).finally(() => {
            dialogueOpen = false;
        }));
        return false;
    });
}
