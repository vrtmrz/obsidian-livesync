import {
    FlagFilesHumanReadable,
    FlagFilesOriginal,
} from "@vrtmrz/livesync-commonlib/compat/common/models/redflag.const";
import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";

export class FlagCleanupError extends Error {
    constructor(
        name: string,
        readonly originalError?: unknown
    ) {
        super(`Could not remove or verify ${name}. The operation may be offered again on restart.`);
    }
}

/** Keep the canonical flag (including any saved Fetch choices) until the legacy alias is gone. */
export async function deleteScheduledFlags(
    host: NecessaryServices<never, "storageAccess">,
    operation: "REBUILD_ALL" | "FETCH_ALL"
): Promise<void> {
    const storage = host.serviceModules.storageAccess;
    for (const name of [FlagFilesOriginal[operation], FlagFilesHumanReadable[operation]]) {
        try {
            const path = storage.normalisePath(name);
            const stat = await storage.statHidden(path);
            if (!stat && !(await storage.isExists(path))) continue;
            if (stat?.type === "file") {
                // Bypass the user's trash preference for these control files only.
                await storage.removeHidden(path);
                if ((await storage.statHidden(path)) === null) continue;
            }
        } catch (ex) {
            throw new FlagCleanupError(name, ex);
        }
        throw new FlagCleanupError(name);
    }
}
