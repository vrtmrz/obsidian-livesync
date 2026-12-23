import { eventHub } from "@/common/events";
import { translateLiveSyncMessage } from "@/common/translation";
import { ServiceContext, type StandardIo } from "@vrtmrz/livesync-commonlib/context";
import type { CLICommand } from "@/apps/cli/commands/types";

/** Host capabilities owned by one Self-hosted LiveSync CLI composition. */
export class NodeServiceContext extends ServiceContext {
    constructor(
        readonly databasePath: string,
        readonly standardIo: StandardIo,
        readonly runtimeVaultPath: string = databasePath,
        readonly command?: CLICommand,
        /** True when this invocation was given `--ignore-offline-deletion-limit` for its start-up scan. */
        readonly ignoreOfflineDeletionLimit: boolean = false,
        /**
         * True while a fetch or rebuild of this database has started and not completed, including one this
         * invocation has just started.
         */
        readonly reconstructionIncomplete: boolean = false
    ) {
        super({ events: eventHub, translate: translateLiveSyncMessage });
    }
}
