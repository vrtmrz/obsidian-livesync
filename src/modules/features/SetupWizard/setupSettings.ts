import {
    DEFAULT_SETTINGS,
    normaliseAcceptUnencryptedContent,
    SETTINGS_PROPERTY_POLICY,
    type ObsidianLiveSyncSettings,
} from "@vrtmrz/livesync-commonlib/settings";
import {
    upsertRemoteConfigurationInPlace,
    type RemoteConfiguration,
} from "@vrtmrz/livesync-commonlib/remote-configurations";
import { REMOTE_COUCHDB, REMOTE_MINIO, REMOTE_P2P } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { ConnectionStringParser } from "@vrtmrz/livesync-commonlib/compat/common/ConnectionString";
import type { SyncGuardSettings } from "@/modules/services/ObsidianSettingService";

type SetupSettings = Partial<ObsidianLiveSyncSettings>;

/**
 * Legacy identity defaults for an import that omits the old format values.
 * Explicit values are kept by nullish completion.
 */
const LEGACY_IDENTITY_DEFAULTS = {
    pathNormalizationVersion: 0,
    idDerivationVersion: 0,
    idDerivationKey: "",
    encryptInternalMetadata: false,
} satisfies Partial<ObsidianLiveSyncSettings>;

/** Any of these explicit fields requests completion of missing legacy identity settings. */
const LEGACY_IDENTITY_INPUT_KEYS: readonly (keyof ObsidianLiveSyncSettings)[] = [
    "pathNormalizationVersion",
    "idDerivationVersion",
    "idDerivationKey",
    "encrypt",
    "passphrase",
    "usePathObfuscation",
];

/**
 * Profile selection IDs that refer to rows in the same imported data.
 * An ID alone carries no credential.
 */
const SETUP_PROFILE_SELECTION_IDS: readonly (keyof ObsidianLiveSyncSettings)[] = [
    "activeConfigurationId",
    "P2P_ActiveRemoteConfigurationId",
];

/** Return a settings preview with accepted fields overlaid and remote profiles merged by ID. */
export function mergeSetupSettings(
    current: ObsidianLiveSyncSettings,
    accepted: SetupSettings
): ObsidianLiveSyncSettings {
    return {
        ...current,
        ...accepted,
        remoteConfigurations: { ...current.remoteConfigurations, ...accepted.remoteConfigurations },
    };
}

/**
 * Normalises imported Setup URI or QR fields before accepted-setup filtering and application.
 * Migrate legacy connection fields when the input lacks profile rows. Keep Sync Guard settings local.
 */
export async function normaliseSetupImport(
    input: SetupSettings & Partial<SyncGuardSettings>,
    localProfiles: ObsidianLiveSyncSettings["remoteConfigurations"],
    adjustSettings: (settings: ObsidianLiveSyncSettings) => Promise<ObsidianLiveSyncSettings>
): Promise<SetupSettings> {
    const settings = { ...input };
    delete settings.syncGuardEnabled;
    delete settings.syncGuardMinimumFiles;
    const hasLegacyConnection = [settings.couchDB_URI, settings.endpoint, settings.P2P_roomID].some(hasText);
    const hasSelectedProfile =
        refersToImportedProfileRow(settings.remoteConfigurations, settings.activeConfigurationId) ||
        refersToImportedProfileRow(settings.remoteConfigurations, settings.P2P_ActiveRemoteConfigurationId);
    const hasIdentityInput = LEGACY_IDENTITY_INPUT_KEYS.some((key) =>
        Object.prototype.hasOwnProperty.call(settings, key)
    );
    if (hasLegacyConnection || hasSelectedProfile || hasIdentityInput) {
        applyLegacyIdentityDefaults(settings);
    }
    if (
        (hasLegacyConnection || hasSelectedProfile) &&
        settings.encrypt === true &&
        settings.permitEmptyPassphrase === true
    ) {
        settings.passphrase ??= "";
    }
    if (hasLegacyConnection && !Object.keys(settings.remoteConfigurations ?? {}).length) {
        await migrateLegacyConnectionsToProfiles(settings, localProfiles, adjustSettings);
    }

    projectSelectedProfilesToCompatSettings(settings);
    return settings;
}

/**
 * Returns whether a selection ID refers to an existing profile row in the same imported data.
 * An empty ID or a missing row is not a selection.
 */
function refersToImportedProfileRow(
    profiles: ObsidianLiveSyncSettings["remoteConfigurations"] | undefined,
    selectionId: string | undefined
): boolean {
    return Boolean(selectionId && profiles?.[selectionId]);
}

/**
 * Fills missing legacy identity fields on the import copy and normalises plaintext receipt.
 * An omitted ID derivation key uses the legacy empty key so the imported connection cannot inherit the local key.
 */
function applyLegacyIdentityDefaults(settings: SetupSettings): void {
    settings.pathNormalizationVersion ??= LEGACY_IDENTITY_DEFAULTS.pathNormalizationVersion;
    settings.idDerivationVersion ??= LEGACY_IDENTITY_DEFAULTS.idDerivationVersion;
    settings.idDerivationKey ??= LEGACY_IDENTITY_DEFAULTS.idDerivationKey;
    settings.encryptInternalMetadata ??= LEGACY_IDENTITY_DEFAULTS.encryptInternalMetadata;
    settings.acceptUnencryptedContent = normaliseAcceptUnencryptedContent(settings.acceptUnencryptedContent);
}

/**
 * Migrates legacy connection fields on the import copy into profile rows, then remaps selection IDs.
 * Runs only when the copy holds a legacy connection and no profile rows. The copy is updated in place.
 */
async function migrateLegacyConnectionsToProfiles(
    settings: SetupSettings,
    localProfiles: ObsidianLiveSyncSettings["remoteConfigurations"],
    adjustSettings: (settings: ObsidianLiveSyncSettings) => Promise<ObsidianLiveSyncSettings>
): Promise<void> {
    const migrated = await adjustSettings(mergeSetupSettings(DEFAULT_SETTINGS, settings));
    const acceptedByLegacyId = resolveLegacyImportProfiles(migrated, localProfiles);
    settings.remoteConfigurations = Object.fromEntries(
        [...acceptedByLegacyId.values()].map((profile) => [profile.id, profile])
    );
    remapMigratedSelectionIdsToAcceptedProfiles(settings, migrated, acceptedByLegacyId);
}

/**
 * Remaps migrated selection IDs on the import copy to the accepted profile rows.
 * An unmapped main selection becomes an empty string. An unmapped P2P selection is left unchanged.
 */
function remapMigratedSelectionIdsToAcceptedProfiles(
    settings: SetupSettings,
    migrated: ObsidianLiveSyncSettings,
    acceptedByLegacyId: Map<string, RemoteConfiguration>
): void {
    settings.activeConfigurationId = acceptedByLegacyId.get(migrated.activeConfigurationId)?.id ?? "";
    const p2p = acceptedByLegacyId.get(migrated.P2P_ActiveRemoteConfigurationId ?? "");
    if (p2p) {
        settings.P2P_ActiveRemoteConfigurationId = p2p.id;
    }
}

/**
 * Projects the selected profile rows on the import copy back to compatibility fields.
 * Import-only rows do not select a remote. P2P values override main values on conflict.
 */
function projectSelectedProfilesToCompatSettings(settings: SetupSettings): void {
    const main = parseSetupProfile(settings.remoteConfigurations?.[settings.activeConfigurationId ?? ""]?.uri);
    const remoteTypes = { couchdb: REMOTE_COUCHDB, s3: REMOTE_MINIO, p2p: REMOTE_P2P };
    if (main && main.type !== "webdav") {
        Object.assign(settings, main.settings, { remoteType: remoteTypes[main.type] });
    }
    const p2p = parseSetupProfile(settings.remoteConfigurations?.[settings.P2P_ActiveRemoteConfigurationId ?? ""]?.uri);
    if (p2p?.type === "p2p") {
        Object.assign(settings, p2p.settings);
    }
}

/**
 * Maps migrated legacy profile IDs to accepted rows, reusing matching local unencrypted URIs where possible.
 * A supported profile whose ID collides with unrelated local data is inserted under an available profile ID.
 */
function resolveLegacyImportProfiles(
    migrated: ObsidianLiveSyncSettings,
    localProfiles: ObsidianLiveSyncSettings["remoteConfigurations"]
): Map<string, RemoteConfiguration> {
    const profiles = { ...localProfiles };
    const acceptedByLegacyId = new Map<string, RemoteConfiguration>();
    for (const legacy of Object.values(migrated.remoteConfigurations)) {
        const matching = Object.values(profiles).find(({ isEncrypted, uri }) => !isEncrypted && uri === legacy.uri);
        if (matching) {
            acceptedByLegacyId.set(legacy.id, matching);
            continue;
        }
        let profile = legacy;
        if (Object.prototype.hasOwnProperty.call(profiles, legacy.id)) {
            const parsed = parseSetupProfile(legacy.uri);
            if (!parsed || parsed.type === "webdav") continue;
            profile = upsertRemoteConfigurationInPlace(
                { ...migrated, ...parsed.settings, remoteConfigurations: profiles },
                parsed.type
            );
        }
        profiles[profile.id] = profile;
        acceptedByLegacyId.set(legacy.id, profile);
    }
    return acceptedByLegacyId;
}

/** Returns the parsed remote profile, or `undefined` for a blank or invalid URI. */
function parseSetupProfile(uri: string | undefined) {
    if (!hasText(uri)) return undefined;
    try {
        return ConnectionStringParser.parse(uri);
    } catch {
        return undefined;
    }
}

/** Returns whether a value is a non-blank string. */
function hasText(value: unknown): value is string {
    return typeof value === "string" && value.trim() !== "";
}

/** Checks whether supplied settings contain a non-blank field classified as a credential. */
function hasCredentialFields(settings: SetupSettings): boolean {
    return Object.entries(settings).some(
        ([key, value]) =>
            hasText(value) &&
            !SETUP_PROFILE_SELECTION_IDS.some((id) => id === key) &&
            // A managed token is omitted from Markdown policy yet is treated as a credential here.
            (key === "P2P_managedToken" ||
                (Object.prototype.hasOwnProperty.call(SETTINGS_PROPERTY_POLICY, key) &&
                    SETTINGS_PROPERTY_POLICY[key as keyof ObsidianLiveSyncSettings].markdown === "credentials"))
    );
}

/**
 * Detects credentials in imported fields or profile URIs before applying setup safety rules.
 * Encrypted profile URIs are treated as credential-bearing because their contents cannot be inspected here.
 */
export function importsSetupCredentials(settings: SetupSettings): boolean {
    if (hasCredentialFields(settings)) return true;
    return Object.values(settings.remoteConfigurations ?? {}).some((profile) => {
        if (!hasText(profile?.uri)) return false;
        if (profile.isEncrypted) return true;
        const parsed = parseSetupProfile(profile.uri);
        return Boolean(parsed?.settings && hasCredentialFields(parsed.settings));
    });
}
