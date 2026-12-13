import {
    type BucketSyncSetting,
    type EncryptionSettings,
    type ObsidianLiveSyncSettings,
    type P2PSyncSetting,
    LOG_LEVEL_NOTICE,
    LOG_LEVEL_VERBOSE,
    REMOTE_COUCHDB,
    REMOTE_MINIO,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { normaliseAcceptUnencryptedContent } from "@vrtmrz/livesync-commonlib/settings";
import { createNewVaultSettings } from "@/common/core/settings/newVaultSettings";
import { prepareManualP2PProfile, prepareManualStorageProfile } from "./SetupWizard/manualRemoteSettings";
import {
    disabledSetupSettings,
    enablesUnencryptedContent,
    isDirectSetupEdit,
    needsSetupConfirmation,
    prepareWizardSettings,
    type PreparedWizardSettings,
} from "./SetupWizard/setupConfirmation";
import Intro from "./SetupWizard/dialogs/Intro.svelte";
import SelectMethodNewUser from "./SetupWizard/dialogs/SelectMethodNewUser.svelte";
import SelectMethodExisting from "./SetupWizard/dialogs/SelectMethodExisting.svelte";
import ScanQRCode from "./SetupWizard/dialogs/ScanQRCode.svelte";
import UseSetupURI from "./SetupWizard/dialogs/UseSetupURI.svelte";
import OutroNewUser from "./SetupWizard/dialogs/OutroNewUser.svelte";
import OutroExistingUser from "./SetupWizard/dialogs/OutroExistingUser.svelte";
import OutroAskUserMode from "./SetupWizard/dialogs/OutroAskUserMode.svelte";
import ApplySettingsInitialisation from "./SetupWizard/dialogs/ApplySettingsInitialisation.svelte";
import SetupRemote from "./SetupWizard/dialogs/SetupRemote.svelte";
import SetupRemoteCouchDB from "./SetupWizard/dialogs/SetupRemoteCouchDB.svelte";
import SetupRemoteBucket from "./SetupWizard/dialogs/SetupRemoteBucket.svelte";
import SetupRemoteP2P from "./SetupWizard/dialogs/SetupRemoteP2P.svelte";
import SetupRemoteE2EE from "./SetupWizard/dialogs/SetupRemoteE2EE.svelte";
import { decodeQRCodeSettingsInput } from "@vrtmrz/livesync-commonlib/setup-uri";
import { mergeSetupSettings, normaliseSetupImport } from "./SetupWizard/setupSettings";
import { getConfName, type AllBooleanItemKey } from "./SettingDialogue/settingConstants";
import { AbstractModule } from "@/modules/AbstractModule.ts";
import { $msg } from "@/common/translation";
import type {
    OutroAskUserModeResultType,
    OutroExistingUserResultType,
    OutroNewUserResultType,
    ScanQRCodeResultType,
    SetupRemoteBucketResultType,
    SetupRemoteCouchDBResultType,
    SetupRemoteCouchDBInitialData,
    SetupRemoteE2EEResultType,
    SetupRemoteE2EEInitialData,
    SetupRemoteP2PInitialData,
    SetupRemoteP2PResultType,
    SetupRemoteResultType,
    UseSetupURIResultType,
    ApplySettingsInitialisationResultType,
    ApplySettingsInitialisationInitialData,
    OutroApplyInitialData,
} from "./SetupWizard/dialogs/setupDialogTypes.ts";
import { isP2PMainRemote } from "@/common/core/settings/remoteConfiguration.ts";
import { REMOTE_RESOURCE_KINDS } from "@vrtmrz/livesync-commonlib/replication";
import { resolveInitialPathIdentity } from "@/common/core/replication/initialPathIdentity";
import type { P2PConnectionProbeAdmission } from "@vrtmrz/livesync-commonlib/p2p";

/**
 * User modes for onboarding and setup
 */
export const enum UserMode {
    /**
     * New User Mode - for users who are new to the plugin
     */
    NewUser = "new-user",
    /**
     * Existing User Mode - for users who have used the plugin before, or just configuring again
     */
    ExistingUser = "existing-user",
    /**
     * Unknown User Mode - for cases where the user mode is not determined
     */
    Unknown = "unknown",
    /**
     * Update User Mode - for users who are updating configuration. May be `existing-user` as well, but possibly they want to treat it differently.
     */
    // eslint-disable-next-line @typescript-eslint/no-duplicate-enum-values -- Update is a semantic alias for the unknown setup mode.
    Update = "unknown", // Alias for Unknown for better readability
}

type SetupInitialisationMode = "fetch" | "rebuild";

type SetupOperation = SetupInitialisationMode | "apply" | "restore";

/** Whether the wizard is setting up a new device or adding a device to an existing remote. */
function isNewOrExistingUserMode(mode: UserMode): boolean {
    return mode === UserMode.NewUser || mode === UserMode.ExistingUser;
}

export type SettingsInitialisationApplicationResult =
    | { result: "scheduled"; mode: SetupInitialisationMode }
    | { result: "cancelled" }
    | { result: "failed"; mode: SetupInitialisationMode };

export type ApplySettingsWithInitialisationChoiceOptions = {
    applySettings: () => Promise<void>;
    isP2P: boolean;
    validateChoice?: (mode: SetupInitialisationMode) => Promise<boolean>;
};

/**
 * Setup Manager to handle onboarding and configuration setup
 */
export class SetupManager extends AbstractModule {
    private p2pSetupConnectionProbe?: P2PConnectionProbeAdmission;

    // /**
    //  * Dialog manager for handling Svelte dialogs
    //  */
    // private dialogManager: SvelteDialogManager = new SvelteDialogManager(this.plugin);
    get dialogManager() {
        return this.services.UI.dialogManager;
    }

    /** Bind the stable P2P owner's probe view to host-owned Setup dialogues. */
    registerP2PSetupConnectionProbe(connectionProbe: P2PConnectionProbeAdmission): void {
        if (this.p2pSetupConnectionProbe && this.p2pSetupConnectionProbe !== connectionProbe) {
            throw new Error("The P2P Setup connection probe has already been registered.");
        }
        this.p2pSetupConnectionProbe = connectionProbe;
    }

    /** Open P2P Setup with the owner-arbitrated connection-probe boundary. */
    openP2PSetup(settings: P2PSyncSetting): Promise<SetupRemoteP2PResultType> {
        const connectionProbe = this.p2pSetupConnectionProbe;
        if (!connectionProbe) {
            throw new Error("The P2P Setup connection probe is not available.");
        }
        return this.dialogManager.openWithExplicitCancel<SetupRemoteP2PResultType, SetupRemoteP2PInitialData>(
            SetupRemoteP2P,
            { settings, connectionProbe }
        );
    }

    /**
     * Ask which existing data should be authoritative for pending setting changes,
     * then reserve the matching next-start operation before applying them.
     *
     * Cancellation and reservation failure remain distinct so the caller may
     * offer an explicit settings-only fallback only after a user cancellation.
     */
    async applySettingsWithInitialisationChoice({
        applySettings,
        isP2P,
        validateChoice = () => Promise.resolve(true),
    }: ApplySettingsWithInitialisationChoiceOptions): Promise<SettingsInitialisationApplicationResult> {
        const mode = await this.dialogManager.openWithExplicitCancel<
            ApplySettingsInitialisationResultType,
            ApplySettingsInitialisationInitialData
        >(ApplySettingsInitialisation, { isP2P });
        if (mode === "cancelled") {
            return { result: "cancelled" };
        }
        if (!(await validateChoice(mode))) {
            return { result: "failed", mode };
        }
        const scheduled = await this.scheduleInitialisation(mode, applySettings);
        return scheduled ? { result: "scheduled", mode } : { result: "failed", mode };
    }

    /**
     * Reserve the next-start initialisation operation before enabling settings.
     * The scheduler owns suspension, rollback, and restart ordering.
     */
    private scheduleInitialisation(
        mode: SetupInitialisationMode,
        prepareBeforeRestart: () => Promise<void>
    ): Promise<boolean> {
        if (mode === "fetch") return this.core.rebuilder.scheduleFetch(prepareBeforeRestart);
        return this.core.rebuilder.scheduleRebuild(prepareBeforeRestart);
    }

    /**
     * Starts the onboarding process
     * @returns Promise that resolves to true if onboarding completed successfully, false otherwise
     */
    async startOnBoarding(): Promise<boolean> {
        const isUserNewOrExisting = await this.dialogManager.openWithExplicitCancel(Intro);
        if (isUserNewOrExisting === "new-user") {
            await this.onOnboard(UserMode.NewUser);
        } else if (isUserNewOrExisting === "existing-user") {
            await this.onOnboard(UserMode.ExistingUser);
        } else if (isUserNewOrExisting === "cancelled") {
            this._log("Onboarding cancelled by user.", LOG_LEVEL_NOTICE);
            return false;
        }
        return false;
    }

    /**
     *  Handles the onboarding process based on user mode
     * @param userMode
     * @returns Promise that resolves to true if onboarding completed successfully, false otherwise
     */
    async onOnboard(userMode: UserMode): Promise<boolean> {
        const originalSetting = userMode === UserMode.NewUser ? createNewVaultSettings() : this.core.settings;
        if (userMode === UserMode.NewUser) {
            //Ask how to apply initial setup
            const method = await this.dialogManager.openWithExplicitCancel(SelectMethodNewUser);
            if (method === "use-setup-uri") {
                await this.onUseSetupURI(userMode);
            } else if (method === "configure-manually") {
                await this.onConfigureManually(originalSetting, userMode);
            } else if (method === "cancelled") {
                this._log("Onboarding cancelled by user.", LOG_LEVEL_NOTICE);
                return false;
            }
        } else if (userMode === UserMode.ExistingUser) {
            const method = await this.dialogManager.openWithExplicitCancel(SelectMethodExisting);
            if (method === "use-setup-uri") {
                await this.onUseSetupURI(userMode);
            } else if (method === "configure-manually") {
                await this.onConfigureManually(originalSetting, userMode);
            } else if (method === "scan-qr-code") {
                await this.onPromptQRCodeInstruction();
            } else if (method === "cancelled") {
                this._log("Onboarding cancelled by user.", LOG_LEVEL_NOTICE);
                return false;
            }
        }
        return false;
    }

    /**
     * Handles setup using a setup URI
     * @param userMode
     * @param setupURI
     * @returns Promise that resolves to true if onboarding completed successfully, false otherwise
     */
    async onUseSetupURI(userMode: UserMode, setupURI: string = ""): Promise<boolean> {
        const newSetting = await this.dialogManager.openWithExplicitCancel<UseSetupURIResultType, string>(
            UseSetupURI,
            setupURI
        );
        if (newSetting === "cancelled") {
            this._log("Setup URI dialog cancelled.", LOG_LEVEL_NOTICE);
            return false;
        }
        this._log("Setup URI dialog closed.", LOG_LEVEL_VERBOSE);
        return await this.confirmImportedSettings(newSetting, userMode);
    }

    /**
     * Review a manual CouchDB connection and pass the accepted form fields to confirmation.
     * @param userMode The device setup or settings-editing mode.
     * @param currentSetting The settings preview used to populate the connection form.
     * @param activate Whether to select this profile as the main remote.
     * @param encryption Fields accepted in the preceding encryption dialogue, when it was shown.
     * @returns Whether the wizard completed in the current process.
     */
    async onCouchDBManualSetup(
        userMode: UserMode,
        currentSetting: ObsidianLiveSyncSettings,
        activate = true,
        encryption?: EncryptionSettings
    ): Promise<boolean> {
        const couchConf = await this.dialogManager.openWithExplicitCancel<
            SetupRemoteCouchDBResultType,
            SetupRemoteCouchDBInitialData
        >(SetupRemoteCouchDB, {
            settings: currentSetting,
            mode:
                userMode === UserMode.NewUser
                    ? "create-or-connect"
                    : userMode === UserMode.ExistingUser
                      ? "connect-existing"
                      : "settings",
        });
        if (couchConf === "cancelled") {
            this._log("Manual configuration cancelled.", LOG_LEVEL_NOTICE);
            return await this.onOnboard(userMode);
        }
        return await this.confirmManualStorageSetup(
            currentSetting,
            couchConf,
            "couchdb",
            userMode,
            activate,
            encryption
        );
    }

    /**
     * Review a manual S3-compatible bucket connection and pass the accepted form fields to confirmation.
     * @param userMode The device setup or settings-editing mode.
     * @param currentSetting The settings preview used to populate the connection form.
     * @param activate Whether to select this profile as the main remote.
     * @param encryption Fields accepted in the preceding encryption dialogue, when it was shown.
     * @returns Whether the wizard completed in the current process.
     */
    async onBucketManualSetup(
        userMode: UserMode,
        currentSetting: ObsidianLiveSyncSettings,
        activate = true,
        encryption?: EncryptionSettings
    ): Promise<boolean> {
        const bucketConf = await this.dialogManager.openWithExplicitCancel<
            SetupRemoteBucketResultType,
            BucketSyncSetting
        >(SetupRemoteBucket, currentSetting);
        if (bucketConf === "cancelled") {
            this._log("Manual configuration cancelled.", LOG_LEVEL_NOTICE);
            return await this.onOnboard(userMode);
        }
        return await this.confirmManualStorageSetup(currentSetting, bucketConf, "s3", userMode, activate, encryption);
    }

    /** Resolve the selected remote's path identity before adding its initial profile to the draft. */
    private async selectInitialPathIdentity(settings: ObsidianLiveSyncSettings): Promise<boolean> {
        try {
            const probe = await this.services.replicator.createRemoteResource(
                REMOTE_RESOURCE_KINDS.CONNECTION,
                settings
            );
            settings.pathNormalizationVersion = await resolveInitialPathIdentity(
                probe,
                settings.pathNormalizationVersion
            );
            return true;
        } catch (error) {
            this._log(
                "The remote path identity could not be inspected. Settings have not been applied.",
                LOG_LEVEL_NOTICE
            );
            this._log(error, LOG_LEVEL_VERBOSE);
            return false;
        }
    }

    /**
     * Review a manual P2P connection and pass the accepted form fields to confirmation.
     * @param userMode The device setup or settings-editing mode.
     * @param currentSetting The settings preview used to populate the connection form.
     * @param activate Whether to select this profile as the main remote.
     * @param encryption Fields accepted in the preceding encryption dialogue, when it was shown.
     * @returns Whether the wizard completed in the current process.
     */
    async onP2PManualSetup(
        userMode: UserMode,
        currentSetting: ObsidianLiveSyncSettings,
        activate = true,
        encryption?: EncryptionSettings
    ): Promise<boolean> {
        const p2pConf = await this.openP2PSetup(currentSetting);
        if (p2pConf === "cancelled") {
            this._log("Manual configuration cancelled.", LOG_LEVEL_NOTICE);
            return await this.onOnboard(userMode);
        }
        // P2P uses the draft's path identity here. CouchDB and bucket setup probe the remote in confirmManualStorageSetup.
        const accepted = prepareManualP2PProfile(
            mergeSetupSettings(currentSetting, p2pConf),
            currentSetting.P2P_ActiveRemoteConfigurationId,
            p2pConf.P2P_DevicePeerName,
            activate,
            isNewOrExistingUserMode(userMode),
            encryption
        );
        return this.onConfirmApplySettingsFromWizard(accepted, userMode, activate);
    }

    /** Probe the initial CouchDB or bucket remote, then pass the accepted form fields to confirmation. */
    private async confirmManualStorageSetup(
        current: ObsidianLiveSyncSettings,
        connection: Partial<ObsidianLiveSyncSettings>,
        type: "couchdb" | "s3",
        userMode: UserMode,
        activate: boolean,
        encryption?: EncryptionSettings
    ): Promise<boolean> {
        const draft = mergeSetupSettings(current, connection);
        const deviceSetup = isNewOrExistingUserMode(userMode);
        if (activate) {
            draft.remoteType = type === "couchdb" ? REMOTE_COUCHDB : REMOTE_MINIO;
            if (deviceSetup && !(await this.selectInitialPathIdentity(draft))) return false;
        }
        const accepted = prepareManualStorageProfile(draft, type, activate, deviceSetup, encryption);
        return this.onConfirmApplySettingsFromWizard(accepted, userMode, activate);
    }

    /**
     * Handles only E2EE configuration
     * @param userMode
     * @param currentSetting
     * @returns
     */
    async onlyE2EEConfiguration(userMode: UserMode, currentSetting: ObsidianLiveSyncSettings): Promise<boolean> {
        const e2eeConf = await this.dialogManager.openWithExplicitCancel<
            SetupRemoteE2EEResultType,
            SetupRemoteE2EEInitialData
        >(SetupRemoteE2EE, { settings: currentSetting, newVault: userMode === UserMode.NewUser });
        if (e2eeConf === "cancelled") {
            this._log("E2EE configuration cancelled.", LOG_LEVEL_NOTICE);
            return false;
        }
        const internalMetadataPreferenceChanged =
            currentSetting.encryptInternalMetadata !== e2eeConf.encryptInternalMetadata;
        const plaintextReceiptPreferenceChanged =
            normaliseAcceptUnencryptedContent(currentSetting.acceptUnencryptedContent) !==
            normaliseAcceptUnencryptedContent(e2eeConf.acceptUnencryptedContent);
        const onlyE2EEPreferenceChanges =
            (internalMetadataPreferenceChanged || plaintextReceiptPreferenceChanged) &&
            currentSetting.encrypt === e2eeConf.encrypt &&
            currentSetting.passphrase === e2eeConf.passphrase &&
            currentSetting.E2EEAlgorithm === e2eeConf.E2EEAlgorithm &&
            currentSetting.usePathObfuscation === e2eeConf.usePathObfuscation &&
            currentSetting.idDerivationVersion === e2eeConf.idDerivationVersion &&
            currentSetting.idDerivationKey === e2eeConf.idDerivationKey;
        if (userMode === UserMode.Update && onlyE2EEPreferenceChanges) {
            if (
                internalMetadataPreferenceChanged &&
                e2eeConf.encryptInternalMetadata &&
                currentSetting.remoteType === REMOTE_COUCHDB
            ) {
                const proceed = "Enable without rebuilding — update every other device first";
                const choice = await this.core.confirm.askSelectStringDialogue(
                    "A manual remote Rebuild is strongly recommended to protect existing file properties. " +
                        "Before continuing without rebuilding, update every other synchronising device to a version " +
                        "which supports this option, including devices currently running LiveSync. " +
                        "Existing properties remain unchanged until they are rewritten or rebuilt.",
                    [proceed, "Cancel"],
                    { title: "Encrypt internal file Properties", defaultAction: "Cancel" }
                );
                if (choice !== proceed) return false;
            }
            const partial: Partial<ObsidianLiveSyncSettings> = {};
            if (internalMetadataPreferenceChanged) {
                partial.encryptInternalMetadata = e2eeConf.encryptInternalMetadata;
            }
            if (plaintextReceiptPreferenceChanged) {
                partial.acceptUnencryptedContent = normaliseAcceptUnencryptedContent(e2eeConf.acceptUnencryptedContent);
            }
            await this.services.setting.applyPartial(partial, true);
            return true;
        }
        return await this.onConfirmApplySettingsFromWizard(e2eeConf, userMode);
    }

    /**
     * Handles manual configuration flow (E2EE + select server)
     * @param originalSetting
     * @param userMode
     * @returns
     */
    async onConfigureManually(originalSetting: ObsidianLiveSyncSettings, userMode: UserMode): Promise<boolean> {
        const e2eeConf = await this.dialogManager.openWithExplicitCancel<
            SetupRemoteE2EEResultType,
            SetupRemoteE2EEInitialData
        >(SetupRemoteE2EE, { settings: originalSetting, newVault: userMode === UserMode.NewUser });
        if (e2eeConf === "cancelled") {
            this._log("Manual configuration cancelled.", LOG_LEVEL_NOTICE);
            return await this.onOnboard(userMode);
        }
        const currentSetting = {
            ...originalSetting,
            ...e2eeConf,
        } as ObsidianLiveSyncSettings;
        return await this.onSelectServer(currentSetting, userMode, e2eeConf);
    }

    /**
     * Open the connection form for the selected remote type.
     * @param currentSetting The settings preview passed to the selected form.
     * @param userMode The device setup or settings-editing mode.
     * @param encryption Fields accepted in the preceding encryption dialogue, when it was shown.
     * @returns Whether the wizard completed in the current process.
     */
    async onSelectServer(
        currentSetting: ObsidianLiveSyncSettings,
        userMode: UserMode,
        encryption?: EncryptionSettings
    ): Promise<boolean> {
        const method = await this.dialogManager.openWithExplicitCancel<SetupRemoteResultType>(SetupRemote);
        if (method === "couchdb") {
            return await this.onCouchDBManualSetup(userMode, currentSetting, true, encryption);
        } else if (method === "bucket") {
            return await this.onBucketManualSetup(userMode, currentSetting, true, encryption);
        } else if (method === "p2p") {
            return await this.onP2PManualSetup(userMode, currentSetting, true, encryption);
        } else if (method === "cancelled") {
            this._log("Manual configuration cancelled.", LOG_LEVEL_NOTICE);
            if (userMode !== UserMode.Unknown) {
                return await this.onOnboard(userMode);
            }
        }
        // Should not reach here.
        return false;
    }

    /**
     * Resolve Setup URI or QR connections against local profiles, then ask how to apply the import.
     * @param input The fields supplied by the decoded URI or QR code.
     * @param userMode The entry mode that determines which confirmation the wizard shows.
     * @returns True for an immediate application or an unchanged import. Cancellation and the
     * Fetch or Rebuild reservation paths return false.
     */
    private async confirmImportedSettings(
        input: Partial<ObsidianLiveSyncSettings>,
        userMode: UserMode
    ): Promise<boolean> {
        const settings = await normaliseSetupImport(input, this.settings.remoteConfigurations, (draft) =>
            this.services.setting.adjustSettings(draft)
        );
        return await this.onConfirmApplySettingsFromWizard(settings, userMode, true, true);
    }

    /** Review the accepted input and commit the operation chosen in the wizard. */
    async onConfirmApplySettingsFromWizard(
        input: Partial<ObsidianLiveSyncSettings>,
        mode: UserMode,
        activate: boolean = true,
        imported = false
    ): Promise<boolean> {
        const current = this.settings;
        const prepared = await prepareWizardSettings(current, input, imported, isNewOrExistingUserMode(mode), (draft) =>
            this.services.setting.adjustSettings(draft)
        );
        if (mode === UserMode.Unknown && !needsSetupConfirmation(current, prepared, imported)) {
            this._log("No changes in settings detected. Skipping applying settings from wizard.", LOG_LEVEL_NOTICE);
            return true;
        }

        const { preview } = prepared;
        const initialData = {
            isP2P: isP2PMainRemote(preview),
            enableUnencryptedContent: enablesUnencryptedContent(current, preview),
        };
        const operation = await this.chooseSetupOperation(
            mode,
            initialData,
            isDirectSetupEdit(current, preview, activate, imported)
        );
        if (!operation) {
            this._log("User cancelled applying settings from wizard.", LOG_LEVEL_NOTICE);
            return false;
        }

        return this.applySetupOperation(operation, prepared, imported);
    }

    /** Route each entry mode to the confirmation for the operation it can authorise. */
    private chooseSetupOperation(
        mode: UserMode,
        initialData: OutroApplyInitialData,
        directEdit: boolean
    ): Promise<SetupOperation | false> {
        if (mode === UserMode.NewUser) return this.confirmNewDeviceRebuild(initialData);
        if (mode === UserMode.ExistingUser) return this.confirmAdditionalDeviceFetch(initialData);
        if (directEdit) return Promise.resolve("apply");
        return this.chooseImportedOrEditedSetup(initialData);
    }

    /** For an import or edit, let the user choose restoration or the matching device confirmation. */
    private async chooseImportedOrEditedSetup(initialData: OutroApplyInitialData): Promise<SetupOperation | false> {
        const choice = await this.dialogManager.openWithExplicitCancel<
            OutroAskUserModeResultType,
            OutroApplyInitialData
        >(OutroAskUserMode, initialData);
        switch (choice) {
            case "new-user":
                return this.confirmNewDeviceRebuild(initialData);
            case "existing-user":
                return this.confirmAdditionalDeviceFetch(initialData);
            case "compatible-existing-user":
                return "restore";
            case "cancelled":
                return false;
        }
    }

    /** Return the Rebuild choice only when the user confirms the new-device setup. */
    private async confirmNewDeviceRebuild(initialData: OutroApplyInitialData): Promise<"rebuild" | false> {
        const choice = await this.dialogManager.openWithExplicitCancel<OutroNewUserResultType, OutroApplyInitialData>(
            OutroNewUser,
            initialData
        );
        if (choice === "apply") return "rebuild";
        return false;
    }

    /** A reservation owns its save and restart. An immediate edit or restoration can finish in this process. */
    private async applySetupOperation(
        operation: SetupOperation,
        prepared: PreparedWizardSettings,
        imported: boolean
    ): Promise<boolean> {
        if (operation === "fetch" || operation === "rebuild") {
            await this.scheduleInitialisation(operation, async () => {
                const disabled = await this.saveConfiguredSetup(prepared);
                this.reportDisabledSettings(disabled);
            });
            return false;
        }
        const restoringImport = operation === "restore" && imported;
        let disabled: AllBooleanItemKey[];
        if (restoringImport && !this.settings.isConfigured) {
            disabled = await this.saveConfiguredSetup(prepared);
        } else {
            disabled = disabledSetupSettings(this.settings, prepared);
            await this.applySetting(prepared.accepted);
        }
        if (restoringImport) {
            this._log($msg("Ui.SetupWizard.ImportedSettingsApplied"), LOG_LEVEL_NOTICE);
        }
        this.reportDisabledSettings(disabled);
        return true;
    }

    /** Publish the accepted setup after a durable save and return the settings it turned off. */
    private async saveConfiguredSetup(prepared: PreparedWizardSettings): Promise<AllBooleanItemKey[]> {
        const disabled = disabledSetupSettings(this.settings, prepared);
        await this.services.setting.saveAcceptedSetupSettings({ ...prepared.accepted, isConfigured: true });
        return disabled;
    }

    /** Logs the setting names that the setup safety filter turned off. */
    private reportDisabledSettings(keys: AllBooleanItemKey[]): void {
        if (!keys.length) return;
        const confs = keys
            .map((key) => {
                // Hidden file synchronisation has its own label in the settings pane.
                if (key === "syncInternalFiles") return $msg("obsidianLiveSyncSettingTab.nameHiddenFileSynchronization");
                return getConfName(key);
            })
            .map((name) => `• ${name}`)
            .join("\n");
        this._log($msg("Ui.SetupWizard.SettingsTurnedOff", { confs }), LOG_LEVEL_NOTICE);
    }

    /** Return Fetch only after both the additional-device review and the restart confirmation. */
    private async confirmAdditionalDeviceFetch(initialData: OutroApplyInitialData): Promise<"fetch" | false> {
        const review = await this.dialogManager.openWithExplicitCancel<
            OutroExistingUserResultType,
            OutroApplyInitialData
        >(OutroExistingUser, initialData);
        if (review !== "apply") {
            return false;
        }

        const title = $msg("Ui.SetupWizard.OutroExistingUser.RestartConfirmationTitle");
        const message = $msg(
            initialData.isP2P
                ? "Ui.SetupWizard.OutroExistingUser.P2PFetchSyncGuidance"
                : "Ui.SetupWizard.OutroExistingUser.FetchSyncGuidance"
        );
        const restart = $msg(initialData.isP2P ? "Restart and Select Source Device" : "Restart and Fetch Data");
        const action = await this.core.confirm.confirmWithMessage(title, message, [restart, $msg("Cancel")], restart);
        if (action === restart) return "fetch";
        return false;
    }

    /**
     * Prompts the user with QR code scanning instructions
     * @returns Promise that resolves to false as QR code instruction dialog does not yield settings directly
     */

    async onPromptQRCodeInstruction(): Promise<boolean> {
        const qrResult = await this.dialogManager.open<ScanQRCodeResultType>(ScanQRCode);
        this._log("QR Code dialog closed.", LOG_LEVEL_VERBOSE);
        // Result is not used, but log it for debugging.
        this._log(qrResult, LOG_LEVEL_VERBOSE);
        // QR Code instruction dialog never yields settings directly.
        return false;
    }

    /**
     * Decodes settings from a QR code string and applies them
     * @param qr QR code string containing encoded settings
     * @returns Promise that resolves to true if settings applied successfully, false otherwise
     */
    async decodeQR(qr: string) {
        let newSettings: Partial<ObsidianLiveSyncSettings>;
        try {
            newSettings = decodeQRCodeSettingsInput(qr);
        } catch {
            this._log("The QR configuration could not be decoded or contains unsupported settings.", LOG_LEVEL_NOTICE);
            return false;
        }
        return await this.confirmImportedSettings(newSettings, UserMode.Unknown);
    }

    /**
     * Save the accepted fields through the ordinary settings-change path, retaining other profile rows.
     */
    private async applySetting(accepted: Partial<ObsidianLiveSyncSettings>): Promise<void> {
        const { remoteConfigurations, ...fields } = accepted;
        await this.services.setting.applyExternalSettings(
            {
                ...fields,
                ...(remoteConfigurations
                    ? { remoteConfigurations: { ...this.settings.remoteConfigurations, ...remoteConfigurations } }
                    : {}),
            },
            true
        );
    }
}
