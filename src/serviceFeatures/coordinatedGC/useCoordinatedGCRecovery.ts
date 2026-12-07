import { LOG_LEVEL_NOTICE, Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { isCouchDBConfigured } from "@/common/core/replication/providers.ts";
import { ReplicationReceivePolicyError } from "@vrtmrz/livesync-commonlib/compat/common/LSError";
import type { ReplicationFailureRequest } from "@vrtmrz/livesync-commonlib/replication";
import { skipIfDuplicated } from "octagonal-wheels/concurrency/lock";
import { OPEN_COORDINATED_GC } from "./command.ts";
import { openCoordinatedGCDialog } from "./openCoordinatedGCDialog.ts";

type RecoveryHost = Parameters<typeof openCoordinatedGCDialog>[0];
/** Register maintenance and interactive recovery in the host's UI command registry. */
export function useCoordinatedGCRecovery(host: RecoveryHost): void {
    const { services } = host;
    const lifetime = new AbortController();
    const dialogKey = Symbol("coordinated-gc-dialog");
    const unregister = services.UI.commands.register(OPEN_COORDINATED_GC, async (options) => {
        await skipIfDuplicated(dialogKey, async () => {
            if (!lifetime.signal.aborted) {
                await openCoordinatedGCDialog(host, options?.initialNotice, lifetime.signal);
            }
        });
    });

    async function handleFailure({ context, outcome, interaction, setting }: ReplicationFailureRequest): Promise<boolean> {
        const policy = ReplicationReceivePolicyError.findIn(outcome.error);
        if (policy?.name !== "GCCatchUpRequiredError") {
            return true;
        }
        if (interaction.kind === "forbidden" || !interaction.permissions.failureRecovery) {
            return false;
        }
        const opened = await services.replicator.runWithActiveReplicatorContext((active) => {
            if (active !== context || JSON.stringify(setting) !== JSON.stringify(services.setting.currentSettings())) {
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

    services.replication.onReplicationFailed.addHandler(handleFailure, { priority: -10, signal: lifetime.signal });
    services.appLifecycle.onInitialise.addHandler(() => {
        services.API.addCommand({
            id: "coordinated-gc",
            name: "Coordinated Garbage Collection",
            icon: "recycle",
            checkCallback: (checking) => {
                if (lifetime.signal.aborted || !services.database.isDatabaseReady()) {
                    return false;
                }
                const settings = services.setting.currentSettings();
                if (settings.useCoordinatedGC !== true || !isCouchDBConfigured(settings)) {
                    return false;
                }
                if (!checking) {
                    void services.UI.commands.invoke(OPEN_COORDINATED_GC, undefined).catch((error) => {
                        Logger(error, LOG_LEVEL_NOTICE);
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
