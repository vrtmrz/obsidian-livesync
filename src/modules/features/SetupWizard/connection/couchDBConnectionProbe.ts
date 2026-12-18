import { $msg } from "@/common/translation";
import type { Confirm } from "@vrtmrz/livesync-commonlib/compat/interfaces/Confirm";
import type { CouchDBConnection } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { generateCredentialObject } from "@vrtmrz/livesync-commonlib/compat/replication/httplib";
import type { RemoteConnectionProbe, RemoteConnectionProbeResult } from "@vrtmrz/livesync-commonlib/replication";
import { withOwnedRemoteResource } from "@/common/core/replication/ownedRemoteResource";

/** Run the selected CouchDB setup mode within one owned probe lifetime. */
export async function probeCouchDBConnection(
    probe: RemoteConnectionProbe,
    createIfMissing: boolean
): Promise<RemoteConnectionProbeResult> {
    return await withOwnedRemoteResource(probe, (ownedProbe) =>
        ownedProbe.check({ createIfMissing, showResult: false })
    );
}

export function isValidCouchDBServerURL(value: string): boolean {
    try {
        const url = new URL(value);
        return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "";
    } catch {
        return false;
    }
}

export function canProceedWithCouchDB(settings: CouchDBConnection): boolean {
    if (!isValidCouchDBServerURL(settings.couchDB_URI.trim()) || !settings.couchDB_DBNAME.trim()) return false;
    const credentials = generateCredentialObject(settings);
    if (credentials.type === "none") return true;
    return (
        settings.couchDB_USER.trim().length > 0 &&
        settings.couchDB_PASSWORD.trim().length > 0 &&
        (!settings.useJWT || settings.jwtKey.trim().length > 0)
    );
}

export async function confirmCouchDBConnection(
    settings: CouchDBConnection,
    confirm: Pick<Confirm, "askYesNoDialog">
): Promise<boolean> {
    if (generateCredentialObject(settings).type !== "none") return true;
    const answer = await confirm.askYesNoDialog(
        $msg(
            "Both fields are blank. Try connecting without a CouchDB username and password? Any custom headers will still be sent."
        ),
        { title: $msg("Connect without CouchDB credentials?"), defaultOption: "No" }
    );
    return answer === "yes";
}
