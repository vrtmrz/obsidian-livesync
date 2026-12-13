import { redactTurnSettingsForReport } from "@/common/core/settings/turnPrivacy";
import { REMOTE_COUCHDB, REMOTE_MINIO } from "@vrtmrz/livesync-commonlib/compat/common/models/setting.const";
import { DEFAULT_SETTINGS, type ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/settings";
import { generateCredentialObject } from "@vrtmrz/livesync-commonlib/compat/replication/httplib";
import { parseHeaderValues } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { requestToCouchDBWithCredentials } from "@/common/utils";
import { LOG_LEVEL_VERBOSE, Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { isCloudantURI } from "@vrtmrz/livesync-commonlib/compat/pouchdb/utils_couchdb";
import { compatGlobal } from "@vrtmrz/livesync-commonlib/compat/common/coreEnvFunctions";
import { manifestVersion, packageVersion } from "@vrtmrz/livesync-commonlib/compat/common/coreEnvVars";
import type { NecessaryServicesInterfaces } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";

function redactObject(obj: Record<string, unknown>, dotted: string, redactedValue = "REDACTED") {
    const keys = dotted.split(".");
    let current = obj;
    for (let i = 0; i < keys.length - 1; i++) {
        const key = keys[i];
        if (!(key in current)) {
            current[key] = {};
        }
        current = current[key] as Record<string, unknown>;
    }
    const lastKey = keys[keys.length - 1];
    if (lastKey in current) {
        current[lastKey] = redactedValue;
    }
    return obj;
}
/** Format the settings and the host's diagnostic observations for the full Report. */
export async function generateReport(host: NecessaryServicesInterfaces<"setting" | "vault" | "database", never>) {
    // Both the comparison and the redacted length must describe the settings before any await.
    const pluginConfig = JSON.parse(
        JSON.stringify(host.services.setting.currentSettings())
    ) as ObsidianLiveSyncSettings;
    const identitySource = pluginConfig.localDatabaseIdentity;
    const fileSystem = host.services.vault.isStorageInsensitive() ? "insensitive" : "sensitive";
    const identityComparison = await host.services.database.compareSavedIdentity();
    let responseConfig: Record<string, unknown> = {};
    const REDACTED = "𝑅𝐸𝐷𝐴𝐶𝑇𝐸𝐷";
    if (pluginConfig.remoteType == REMOTE_COUCHDB) {
        try {
            const credential = generateCredentialObject(pluginConfig);
            const customHeaders = parseHeaderValues(pluginConfig.couchDB_CustomHeaders);
            const r = await requestToCouchDBWithCredentials(
                pluginConfig.couchDB_URI,
                credential,
                compatGlobal.origin,
                undefined,
                undefined,
                undefined,
                customHeaders
            );
            responseConfig = r.json as Record<string, unknown>;
            redactObject(responseConfig, "couch_httpd_auth.secret");
            redactObject(responseConfig, "couch_httpd_auth.authentication_db");
            redactObject(responseConfig, "couch_httpd_auth.authentication_redirect");
            redactObject(responseConfig, "couchdb.uuid");
            redactObject(responseConfig, "admins");
            redactObject(responseConfig, "users");
            redactObject(responseConfig, "chttpd_auth.secret");
            delete responseConfig["jwt_keys"];
        } catch (ex) {
            Logger(ex, LOG_LEVEL_VERBOSE);
            responseConfig = {
                error: "Requesting information from the remote CouchDB has failed. If you are using IBM Cloudant, this is normal behaviour.",
            };
        }
    } else if (pluginConfig.remoteType == REMOTE_MINIO) {
        responseConfig = { error: "Object Storage Synchronisation" };
        //
    }
    const defaultKeys = Object.keys(DEFAULT_SETTINGS) as (keyof ObsidianLiveSyncSettings)[];
    const pluginKeys = Object.keys(pluginConfig);
    for (const key of pluginKeys) {
        if (defaultKeys.includes(key as keyof ObsidianLiveSyncSettings)) continue;
        delete pluginConfig[key as keyof ObsidianLiveSyncSettings];
    }

    redactTurnSettingsForReport(pluginConfig);
    pluginConfig.couchDB_DBNAME = REDACTED;
    pluginConfig.couchDB_PASSWORD = REDACTED;
    const scheme = pluginConfig.couchDB_URI.startsWith("http:")
        ? "(HTTP)"
        : pluginConfig.couchDB_URI.startsWith("https:")
          ? "(HTTPS)"
          : "";
    pluginConfig.couchDB_URI = isCloudantURI(pluginConfig.couchDB_URI) ? "cloudant" : `self-hosted${scheme}`;
    pluginConfig.couchDB_USER = REDACTED;
    pluginConfig.passphrase = REDACTED;
    pluginConfig.encryptedPassphrase = REDACTED;
    pluginConfig.idDerivationKey = REDACTED;
    pluginConfig.encryptedIdDerivationKey = REDACTED;
    pluginConfig.encryptedCouchDBConnection = REDACTED;
    pluginConfig.accessKey = REDACTED;
    pluginConfig.secretKey = REDACTED;
    const redact = (source: string) => `${REDACTED}(${source.length} letters)`;
    if (typeof identitySource !== "string") {
        delete pluginConfig.localDatabaseIdentity;
    } else {
        pluginConfig.localDatabaseIdentity = `${redact(identitySource)} (${identityComparison})`;
    }
    const toSchemeOnly = (uri: string) => {
        try {
            return `${new URL(uri).protocol}//`;
        } catch {
            const matched = uri.match(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//);
            return matched?.[0] ?? REDACTED;
        }
    };
    pluginConfig.remoteConfigurations = Object.fromEntries(
        Object.entries(pluginConfig.remoteConfigurations || {}).map(([id, config]) => [
            id,
            {
                ...config,
                uri: toSchemeOnly(config.uri),
            },
        ])
    );
    pluginConfig.region = redact(pluginConfig.region);
    pluginConfig.bucket = redact(pluginConfig.bucket);
    pluginConfig.pluginSyncExtendedSetting = {};
    pluginConfig.P2P_AppID = redact(pluginConfig.P2P_AppID);
    pluginConfig.P2P_passphrase = redact(pluginConfig.P2P_passphrase);
    pluginConfig.P2P_roomID = redact(pluginConfig.P2P_roomID);
    pluginConfig.P2P_relays = redact(pluginConfig.P2P_relays);
    pluginConfig.jwtKey = redact(pluginConfig.jwtKey);
    pluginConfig.jwtSub = redact(pluginConfig.jwtSub);
    pluginConfig.jwtKid = redact(pluginConfig.jwtKid);
    pluginConfig.bucketCustomHeaders = redact(pluginConfig.bucketCustomHeaders);
    pluginConfig.couchDB_CustomHeaders = redact(pluginConfig.couchDB_CustomHeaders);
    pluginConfig.P2P_turnCredential = redact(pluginConfig.P2P_turnCredential);
    pluginConfig.P2P_turnUsername = redact(pluginConfig.P2P_turnUsername);
    pluginConfig.P2P_turnServers = `(${pluginConfig.P2P_turnServers.split(",").length} servers configured)`;
    const endpoint = pluginConfig.endpoint;
    if (endpoint == "") {
        pluginConfig.endpoint = "Not configured or AWS";
    } else {
        const endpointScheme = pluginConfig.endpoint.startsWith("http:")
            ? "(HTTP)"
            : pluginConfig.endpoint.startsWith("https:")
              ? "(HTTPS)"
              : "";
        pluginConfig.endpoint = `${endpoint.indexOf(".r2.cloudflarestorage.") !== -1 ? "R2" : "self-hosted?"}(${endpointScheme})`;
    }
    const obsidianInfo = {
        navigator: compatGlobal.navigator.userAgent,
        fileSystem,
    };
    const result = {
        obsidianInfo,
        responseConfig,
        pluginConfig,
        manifestVersion,
        packageVersion,
    };
    return result;
}
