import { isObjectDifferent } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import {
    normaliseAcceptUnencryptedContent,
    prepareAcceptedSetupSettings,
    type AcceptedSetupSettingChange,
    type ObsidianLiveSyncSettings,
} from "@vrtmrz/livesync-commonlib/settings";
import type { AllBooleanItemKey } from "@/modules/features/SettingDialogue/settingConstants";
import { importsSetupCredentials, mergeSetupSettings } from "./setupSettings";

type SetupSettings = Partial<ObsidianLiveSyncSettings>;

/** Fields to save, their policy changes, and the full settings used to explain the proposed operation. */
export interface PreparedWizardSettings {
    accepted: SetupSettings;
    changes: AcceptedSetupSettingChange[];
    preview: ObsidianLiveSyncSettings;
}

/** Apply the setup policy when required, then normalise just the accepted fields against the full preview. */
export async function prepareWizardSettings(
    current: ObsidianLiveSyncSettings,
    input: SetupSettings,
    imported: boolean,
    initialSetup: boolean,
    adjust: (settings: ObsidianLiveSyncSettings) => Promise<ObsidianLiveSyncSettings>
): Promise<PreparedWizardSettings> {
    const { settings: accepted, changes } =
        imported || initialSetup
            ? prepareAcceptedSetupSettings(input, { importsCredentials: importsSetupCredentials(input) })
            : { settings: { ...input }, changes: [] };
    delete accepted.isConfigured;
    if (!imported && input.P2P_DevicePeerName !== undefined) {
        accepted.P2P_DevicePeerName = input.P2P_DevicePeerName;
    }
    const preview = await adjust(mergeSetupSettings(current, accepted));
    for (const key of Object.keys(accepted) as (keyof ObsidianLiveSyncSettings)[]) {
        // Only the rows in the form or import were accepted. The preview also contains the receiver's rows.
        if (key === "remoteConfigurations") continue;
        if (Object.prototype.hasOwnProperty.call(preview, key)) {
            Object.assign(accepted, { [key]: preview[key] });
        } else {
            delete accepted[key];
        }
    }
    return { accepted, changes, preview };
}

/** A selected imported connection can restore an unconfigured vault even when its fields already match. */
export function needsSetupConfirmation(
    current: ObsidianLiveSyncSettings,
    { accepted, changes }: PreparedWizardSettings,
    imported: boolean
): boolean {
    const supplied = { ...accepted };
    for (const change of changes) {
        if (change.action === "set") {
            delete supplied[change.key];
        }
    }
    if (imported && !current.isConfigured && supplied.activeConfigurationId) return true;
    return isObjectDifferent(current, mergeSetupSettings(current, supplied), true);
}

/** Whether the choice newly permits receiving unencrypted content in an encrypted vault. */
export function enablesUnencryptedContent(
    current: ObsidianLiveSyncSettings,
    preview: ObsidianLiveSyncSettings
): boolean {
    // The warning applies when the proposed encrypted vault will accept plaintext.
    if (preview.encrypt !== true) return false;
    if (!normaliseAcceptUnencryptedContent(preview.acceptUnencryptedContent)) return false;

    // A stored plaintext preference only took effect if encryption was already enabled.
    if (current.encrypt !== true) return true;
    return !normaliseAcceptUnencryptedContent(current.acceptUnencryptedContent);
}

/** An inactive profile or a local device-name edit can be applied directly in the settings editor. */
export function isDirectSetupEdit(
    current: ObsidianLiveSyncSettings,
    preview: ObsidianLiveSyncSettings,
    activate: boolean,
    imported: boolean
): boolean {
    // An inactive profile can be saved without changing the main remote.
    if (!activate) return true;
    // An import for the active remote goes through the operation chooser.
    if (imported) return false;
    // Changing just the local P2P display name can also be saved directly.
    return !isObjectDifferent({ ...current, P2P_DevicePeerName: "" }, { ...preview, P2P_DevicePeerName: "" }, true);
}

/** Select only safety changes that turn off a setting enabled on this device at the time of saving. */
export function disabledSetupSettings(
    current: ObsidianLiveSyncSettings,
    { accepted, changes }: PreparedWizardSettings
): AllBooleanItemKey[] {
    const disabled: AllBooleanItemKey[] = [];
    for (const { action, reason, key } of changes) {
        if (action === "set" && reason === "Safety" && current[key] === true && accepted[key] === false) {
            disabled.push(key as AllBooleanItemKey);
        }
    }
    return disabled;
}
