import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import { LOG_LEVEL_NOTICE } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { REMOTE_COUCHDB } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { getCouchDBReplicatorConfigurationIdentity } from "@/common/core/replication/configurationIdentity.ts";
import { isCouchDBConfigured } from "@/common/core/replication/providers.ts";
import { ReplicationReceivePolicyError } from "@vrtmrz/livesync-commonlib/compat/common/LSError";
import { GCCatchUpRequiredError, type ReplicationFailureRequest } from "@vrtmrz/livesync-commonlib/replication";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import { skipIfDuplicated } from "octagonal-wheels/concurrency/lock";
import { OPEN_COORDINATED_GC } from "./command.ts";
import { openCoordinatedGCDialog } from "./openCoordinatedGCDialog.ts";

type RecoveryHost = NecessaryServices<
    "API" | "UI" | "context" | "database" | "databaseEvents" | "setting" | "replicator" | "remote" | "replication" | "appLifecycle",
    never
>;
type Services = RecoveryHost["services"];

async function handleFailure(
    services: Services,
    { context, outcome, interaction, setting }: ReplicationFailureRequest
): Promise<boolean> {
    const policy = ReplicationReceivePolicyError.findIn(outcome.error);
    if (policy?.name !== GCCatchUpRequiredError.name) {
        return true;
    }
    if (interaction.kind === "forbidden" || !interaction.permissions.failureRecovery) {
        return false;
    }
    const opened = await services.replicator.runWithActiveReplicatorContext((active) => {
        const current = services.setting.currentSettings();
        if (
            active !== context ||
            setting.remoteType !== REMOTE_COUCHDB ||
            current.remoteType !== REMOTE_COUCHDB ||
            getCouchDBReplicatorConfigurationIdentity(current) !== context.configurationIdentity ||
            (setting.useCoordinatedGC === true && current.useCoordinatedGC !== true)
        ) {
            return;
        }
        // Open while the failed publication is still current. Its lifecycle hooks then own closure.
        return {
            dialogue: services.UI.commands.invoke(OPEN_COORDINATED_GC, { initialNotice: policy.message }),
        };
    });
    // A dialogue operation can take its own publication reservation.
    await opened?.dialogue;
    return false;
}

function canOpenMaintenance(services: Services, signal: AbortSignal): boolean {
    if (signal.aborted || !services.database.isDatabaseReady()) {
        return false;
    }
    const settings = services.setting.currentSettings();
    return settings.useCoordinatedGC === true && isCouchDBConfigured(settings);
}

/** Register maintenance and interactive recovery in the host's UI command registry. */
export function useCoordinatedGCRecovery(host: RecoveryHost): void {
    const { services } = host;
    const log = createInstanceLogFunction("SF:CoordinatedGC", services.API);
    const lifetime = new AbortController();
    const dialogKey = Symbol("coordinated-gc-dialog");
    const unregister = services.UI.commands.register(OPEN_COORDINATED_GC, async (options) => {
        await skipIfDuplicated(dialogKey, async () => {
            if (!lifetime.signal.aborted) {
                await openCoordinatedGCDialog(host, options?.initialNotice, lifetime.signal);
            }
        });
    });

    services.replication.onReplicationFailed.addHandler((request) => handleFailure(services, request), {
        priority: -10,
        signal: lifetime.signal,
    });
    services.appLifecycle.onInitialise.addHandler(() => {
        services.API.addCommand({
            id: "coordinated-gc",
            name: "Coordinated Garbage Collection",
            icon: "recycle",
            checkCallback: (checking) => {
                if (!canOpenMaintenance(services, lifetime.signal)) {
                    return false;
                }
                if (!checking) {
                    void services.UI.commands.invoke(OPEN_COORDINATED_GC, undefined).catch((error) => {
                        log(error, LOG_LEVEL_NOTICE);
                    });
                }
                return true;
            },
        });
        return Promise.resolve(true);
    }, { signal: lifetime.signal });
    services.appLifecycle.onUnload.addHandler(() => {
        lifetime.abort();
        unregister();
        return Promise.resolve(true);
    }, { signal: lifetime.signal });
}
