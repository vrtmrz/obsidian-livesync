import type { EncryptionSettings, ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/settings";
import {
    upsertRemoteConfigurationInPlace,
    type RemoteConfiguration,
} from "@vrtmrz/livesync-commonlib/remote-configurations";
import {
    pickBucketSyncSettings,
    pickCouchDBSyncSettings,
    pickP2PSyncSettings,
} from "@vrtmrz/livesync-commonlib/compat/common/utils";

type SetupSettings = Partial<ObsidianLiveSyncSettings>;

/**
 * Collect the profile row and fields accepted in the wizard. A direct profile edit can skip the encryption
 * dialogue, so only include encryption fields when the caller supplies that dialogue's result.
 */
function acceptedProfileSettings(
    draft: ObsidianLiveSyncSettings,
    profile: RemoteConfiguration,
    activate: boolean,
    initialSetup: boolean,
    encryption?: EncryptionSettings
): SetupSettings {
    const accepted: SetupSettings = { ...encryption, remoteConfigurations: { [profile.id]: profile } };
    if (activate) {
        accepted.activeConfigurationId = profile.id;
        accepted.remoteType = draft.remoteType;
        if (initialSetup) {
            accepted.pathNormalizationVersion = draft.pathNormalizationVersion;
        }
    }
    return accepted;
}

/** Add a CouchDB or bucket profile to the draft. Accept its connection fields when it becomes the main remote. */
export function prepareManualStorageProfile(
    draft: ObsidianLiveSyncSettings,
    type: "couchdb" | "s3",
    activate: boolean,
    initialSetup: boolean,
    encryption?: EncryptionSettings
): SetupSettings {
    const profile = upsertRemoteConfigurationInPlace(draft, type, { activate });
    const accepted = acceptedProfileSettings(draft, profile, activate, initialSetup, encryption);
    if (activate) {
        const connection = type === "couchdb" ? pickCouchDBSyncSettings(draft) : pickBucketSyncSettings(draft);
        Object.assign(accepted, connection);
    }
    return accepted;
}

/** Select the P2P profile on the draft. Take the local device name only from explicit form input. */
export function prepareManualP2PProfile(
    draft: ObsidianLiveSyncSettings,
    selectedId: string | undefined,
    deviceName: string | undefined,
    activate: boolean,
    initialSetup: boolean,
    encryption?: EncryptionSettings
): SetupSettings {
    const profile = upsertRemoteConfigurationInPlace(draft, "p2p", {
        id: selectedId || undefined,
        activate,
        activateForP2P: true,
    });
    const accepted = acceptedProfileSettings(draft, profile, activate, initialSetup, encryption);
    const connection = pickP2PSyncSettings(draft);
    delete connection.P2P_DevicePeerName;
    Object.assign(accepted, connection, { P2P_ActiveRemoteConfigurationId: profile.id });
    if (deviceName !== undefined) {
        accepted.P2P_DevicePeerName = deviceName;
    }
    return accepted;
}
