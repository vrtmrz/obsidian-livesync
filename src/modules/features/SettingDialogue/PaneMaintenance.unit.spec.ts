import { afterEach, describe, expect, it, vi } from "vitest";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import { OPEN_COORDINATED_GC } from "@/serviceFeatures/coordinatedGC/ui/command";

const maintenanceHarness = vi.hoisted(() => ({
    createdSettings: [] as Array<{
        name: string;
        click?: () => Promise<void>;
        change?: (value: boolean) => Promise<void>;
        value?: boolean;
        disabled?: boolean;
        toggleKey?: string;
        onUpdate?: () => { visibility?: boolean };
    }>,
    buttons: [] as Array<{
        text: string;
        click?: () => void | Promise<void>;
        disabled: boolean;
        buttonEl: { hidden: boolean; classList: { toggle: ReturnType<typeof vi.fn> } };
    }>,
    logger: vi.fn(),
    notice: vi.fn(),
    numericSetting: vi.fn(),
    numericDropdown: vi.fn(),
    textComponents: [] as Array<{
        inputEl: {
            valueAsNumber: number;
            value: string;
            setAttribute: ReturnType<typeof vi.fn>;
            setAttr: ReturnType<typeof vi.fn>;
            toggleClass: ReturnType<typeof vi.fn>;
            addEventListener: (event: string, handler: () => void) => void;
        };
        type: (value: string) => void;
        change: (value: string) => void;
    }>,
}));

vi.mock("@/common/events.ts", () => ({
    EVENT_REQUEST_PERFORM_GC_V3: "request-gc-v3",
    eventHub: { emitEvent: vi.fn() },
}));
vi.mock("@/common/translation", () => ({
    $msg: (message: string, replacements?: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(replacements ?? {})) {
            message = message.split(String.fromCharCode(36) + "{" + key + "}").join(String(value));
        }
        return message;
    },
    translateLiveSyncMessage: (message: string) => message,
}));
vi.mock("@/deps.ts", () => {
    class TextComponent {
        commit?: () => void;
        inputHandler?: (value: string) => unknown;
        readonly inputEl = {
            valueAsNumber: NaN,
            value: "",
            setAttribute: vi.fn(),
            setAttr: vi.fn(),
            toggleClass: vi.fn(),
            addEventListener: (_event: string, handler: () => void) => {
                this.commit = handler;
            },
        };

        setValue(value: string) {
            this.inputEl.value = value;
        }

        onChange(callback: (value: string) => unknown) {
            this.inputHandler = callback;
            return this;
        }

        type(value: string) {
            this.inputEl.value = value;
            this.inputEl.valueAsNumber = value === "" ? NaN : Number(value);
            this.inputHandler?.(value);
        }

        change(value: string) {
            this.type(value);
            this.commit?.();
        }
    }

    class Setting {
        readonly settingEl = { toggleClass: vi.fn() };

        setName(_name: string) {
            return this;
        }

        setDesc(_desc: string) {
            return this;
        }

        setTooltip = vi.fn();

        addText(callback: (component: TextComponent) => void) {
            const component = new TextComponent();
            maintenanceHarness.textComponents.push(component);
            callback(component);
            return this;
        }
    }

    return {
        Notice: class {
            constructor(message: string) {
                maintenanceHarness.notice(message);
            }
        },
        Setting,
        TextComponent,
    };
});
vi.mock("@/serviceFeatures/setupObsidian/settingsReset.ts", () => ({
    createCoreSettingsAfterFullReset: vi.fn(),
    createEditingSettingsAfterFullReset: vi.fn(),
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/logger", () => ({
    LOG_LEVEL_NOTICE: "notice",
    Logger: maintenanceHarness.logger,
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/types", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@vrtmrz/livesync-commonlib/compat/common/types")>()),
    FlagFilesHumanReadable: {
        FETCH_ALL: "fetch-all",
        REBUILD_ALL: "rebuild-all",
    },
    FlagFilesOriginal: { SUSPEND_ALL: "suspend-all" },
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/utils", () => ({
    fireAndForget: (operation: Promise<unknown>) => operation,
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/replication/couchdb/LiveSyncReplicator", () => ({
    LiveSyncCouchDBReplicator: class {},
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/replication/journal/LiveSyncJournalReplicator", () => {
    class LiveSyncJournalReplicator {}
    return {
        LiveSyncJournalReplicator,
        isLiveSyncJournalReplicator: (value: unknown) => value instanceof LiveSyncJournalReplicator,
    };
});
vi.mock("./LiveSyncSetting.ts", () => ({
    LiveSyncSetting: class {
        name = "";
        buttonText = "";
        click?: () => Promise<void>;
        change?: (value: boolean) => Promise<void>;
        value?: boolean;
        disabled?: boolean;
        toggleKey?: string;
        onUpdate?: () => { visibility?: boolean };

        constructor() {
            maintenanceHarness.createdSettings.push(this);
        }

        setName(name: string) {
            this.name = name;
            return this;
        }

        setDesc() {
            return this;
        }

        autoWireToggle(key: string) {
            this.toggleKey = key;
            return this;
        }

        autoWireNumeric(key: string, options: unknown) {
            maintenanceHarness.numericSetting(key, options);
            return this;
        }

        autoWireNumericDropDown(key: string, options: unknown) {
            maintenanceHarness.numericDropdown(key, options);
            return this;
        }

        addButton(callback: (button: this) => void) {
            const component = {
                text: "",
                click: undefined as (() => void | Promise<void>) | undefined,
                disabled: false,
                buttonEl: {
                    hidden: false,
                    toggle(visible: boolean) {
                        this.hidden = !visible;
                    },
                    classList: { toggle: vi.fn() },
                },
                setButtonText(text: string) {
                    this.text = text;
                    return this;
                },
                setDisabled(disabled: boolean) {
                    this.disabled = disabled;
                    return this;
                },
                onClick(click: () => void | Promise<void>) {
                    this.click = click;
                    return this;
                },
            };
            callback(component as unknown as this);
            maintenanceHarness.buttons.push(component);
            if (!this.click && component.click) this.click = async () => await component.click?.();
            return this;
        }

        addToggle(callback: (toggle: this) => void) {
            callback(this);
            return this;
        }

        setValue(value: boolean) {
            this.value = value;
            return this;
        }

        onChange(callback: (value: boolean) => Promise<void>) {
            this.change = callback;
            return this;
        }

        setButtonText() {
            return this;
        }

        setDisabled(disabled: boolean) {
            this.disabled = disabled;
            return this;
        }

        setCta() {
            return this;
        }

        onClick(callback: () => Promise<void>) {
            this.click = callback;
            return this;
        }

        addOnUpdate(onUpdate: () => { visibility?: boolean }) {
            this.onUpdate = onUpdate;
            return this;
        }
    },
}));
vi.mock("./SettingPane", () => ({
    visibleOnly: vi.fn(() => vi.fn()),
}));
vi.mock("./settingComponentStyles.ts", () => ({
    setButtonDestructiveState: <T>(button: T) => button,
}));

import { LiveSyncJournalReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/journal/LiveSyncJournalReplicator";
import { paneMaintenance } from "./PaneMaintenance.ts";

afterEach(() => {
    maintenanceHarness.createdSettings.length = 0;
    maintenanceHarness.buttons.length = 0;
    maintenanceHarness.logger.mockClear();
    maintenanceHarness.notice.mockClear();
    maintenanceHarness.textComponents.length = 0;
    vi.clearAllMocks();
});

type TestStoppedJournal = Readonly<{ key: string; stage: string }>;
type ConfirmationOptions = { title: string; defaultOption: "No" };
type AskYesNoDialog = (message: string, options: ConfirmationOptions) => Promise<"yes" | "no">;

function createJournalReplicator(stoppedJournal: TestStoppedJournal | undefined, result = true) {
    const getStoppedJournal = vi.fn(() => stoppedJournal);
    const skipStoppedJournalAndResume = vi.fn(async (_settings: unknown, _snapshot: unknown) => result);
    const replicator = Object.assign(new LiveSyncJournalReplicator({} as never), {
        getStoppedJournal,
        skipStoppedJournalAndResume,
    });
    return { replicator, getStoppedJournal, skipStoppedJournalAndResume };
}

function createSyncingPane(replicator: unknown, askYesNoDialog: AskYesNoDialog = async () => "no") {
    const settings = { databaseName: "test-database" };
    const onlyOnMinIO = vi.fn(() => ({ visibility: true }));
    const confirmation = vi.fn(askYesNoDialog);
    const host = {
        core: { replicator, settings, confirm: { askYesNoDialog: confirmation } },
        createEl: vi.fn(),
        getMinioJournalSyncClient: vi.fn(),
        onlyOnCouchDB: vi.fn(),
        onlyOnCouchDBOrMinIO: vi.fn(),
        onlyOnMinIO,
        services: { replication: { markLocked: vi.fn(), markUnlocked: vi.fn() } },
    };
    const addPanel = vi.fn((_parent: HTMLElement, heading: string) => ({
        then(callback: (paneEl: HTMLElement) => void) {
            if (heading === "Syncing") {
                callback({} as HTMLElement);
            }
            return Promise.resolve();
        },
    }));

    paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);

    const setting = maintenanceHarness.createdSettings.find(({ name }) => name === "Skip stopped Journal and resume");
    if (!setting?.click) {
        throw new Error("Skip stopped Journal action was not registered");
    }
    return { setting, click: setting.click, host, settings, askYesNoDialog: confirmation, onlyOnMinIO };
}

function lastNumericInput() {
    const { textComponents } = maintenanceHarness;
    const input = textComponents[textComponents.length - 1];
    if (!input) throw new Error("The numeric input was not registered");
    return input;
}

function registerLocalDatabaseDeleteAction() {
    const resetDatabase = vi.fn<(options: { cancelPendingUse: true }) => Promise<boolean>>();
    const resetIsReady = vi.fn();
    const initialiseDatabase = vi.fn(async () => true);
    const performRestart = vi.fn();
    const askRestart = vi.fn();
    const addPanel = vi.fn((_parent: HTMLElement, heading: string) => ({
        then(callback: (paneEl: HTMLElement) => void) {
            if (heading === "Reset") {
                callback({} as HTMLElement);
            }
            return Promise.resolve();
        },
    }));
    const host = {
        createEl: vi.fn(),
        services: {
            appLifecycle: { askRestart, performRestart, resetIsReady },
            database: { resetDatabase },
            databaseEvents: { initialiseDatabase },
        },
    };

    paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);
    const setting = maintenanceHarness.createdSettings.find(
        ({ name }) => name === "Delete local database to reset or uninstall Self-hosted LiveSync"
    );
    if (!setting?.click) {
        throw new Error("Delete local database action was not registered");
    }

    return { click: setting.click, resetDatabase, resetIsReady, initialiseDatabase, performRestart, askRestart };
}

describe("paneMaintenance", () => {
    it("wires shared Pin preferences and invokes the Coordinated GC command on click", async () => {
        const management = { readStatus: vi.fn(), review: vi.fn(), run: vi.fn(), enrol: vi.fn() };
        const result = promiseWithResolvers<{ status: "handled"; value: "closed" }>();
        const invoke = vi.fn(() => result.promise);
        const open = vi.fn().mockResolvedValue("close");
        const host = {
            editingSettings: { useAdvancedMode: true },
            services: { UI: { commands: { invoke }, dialogManager: { open } } },
            createEl: vi.fn(),
            onlyOnCouchDB: vi.fn(),
        };
        const addPanel = vi.fn((_parent: HTMLElement, heading: string) => ({
            then(callback: (paneEl: HTMLElement) => void) {
                if (heading === "Coordinated garbage collection") callback({} as HTMLElement);
                return Promise.resolve();
            },
        }));

        paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);

        expect(addPanel).toHaveBeenCalledWith(
            expect.anything(),
            "Coordinated garbage collection",
            expect.any(Function),
            host.onlyOnCouchDB
        );
        expect(maintenanceHarness.numericDropdown).toHaveBeenCalledExactlyOnceWith("gcHistoryPinIntervalMinutes", {
            options: { 10: "Standard (10 minutes)", 60: "Longer interval (1 hour)" },
        });
        expect(maintenanceHarness.numericSetting).toHaveBeenCalledExactlyOnceWith("gcHistoryPinMaxCount", {
            clampMin: 0,
            clampMax: Number.MAX_SAFE_INTEGER,
            safeInteger: true,
            commitOnNativeChange: true,
        });
        expect(invoke).not.toHaveBeenCalled();
        expect(maintenanceHarness.buttons.map(({ text }) => text)).toEqual(["Open Coordinated GC"]);
        const [button] = maintenanceHarness.buttons;
        const click = button.click?.();

        expect(invoke).toHaveBeenCalledExactlyOnceWith(OPEN_COORDINATED_GC, undefined);
        expect(button.disabled).toBe(true);
        expect(open).not.toHaveBeenCalled();
        for (const action of [
            management.readStatus,
            management.review,
            management.run,
            management.enrol,
        ]) {
            expect(action).not.toHaveBeenCalled();
        }

        result.resolve({ status: "handled", value: "closed" });
        await click;
        expect(button.disabled).toBe(false);
    });

    it("allows zero to disable optional history Pins while validating the Pin count", async () => {
        const { LiveSyncSetting } = await vi.importActual<typeof import("./LiveSyncSetting.ts")>("./LiveSyncSetting.ts");
        const editingSettings = { gcHistoryPinMaxCount: 32 };
        const saveSettings = vi.fn(async () => {});
        LiveSyncSetting.env = {
            settingComponents: [],
            editingSettings,
            saveSettings,
            requestUpdate: vi.fn(),
        } as unknown as typeof LiveSyncSetting.env;

        const setting = new LiveSyncSetting({} as HTMLElement).autoWireNumeric("gcHistoryPinMaxCount", {
            clampMin: 0,
            clampMax: Number.MAX_SAFE_INTEGER,
            safeInteger: true,
            commitOnNativeChange: true,
        });
        const count = lastNumericInput();

        expect(setting.settingEl.toggleClass).toHaveBeenCalledWith("sls-setting-advanced", true);
        expect(count.inputEl.value).toBe("32");
        expect(count.inputEl.setAttribute).toHaveBeenCalledWith("min", "0");
        expect(count.inputEl.setAttribute).toHaveBeenCalledWith("step", "1");

        count.type("6");
        expect(saveSettings).not.toHaveBeenCalled();
        expect(editingSettings.gcHistoryPinMaxCount).toBe(32);
        editingSettings.gcHistoryPinMaxCount = 40;
        setting.invalidateValue?.();
        expect(count.inputEl.value).toBe("6");
        editingSettings.gcHistoryPinMaxCount = 32;
        setting.invalidateValue?.();

        for (const invalid of ["", "-1", "1.5", "9007199254740992"]) {
            count.change(invalid);
        }
        expect(saveSettings).not.toHaveBeenCalled();
        expect(editingSettings.gcHistoryPinMaxCount).toBe(32);

        count.type("0");
        expect(saveSettings).not.toHaveBeenCalled();
        count.change("0");
        await Promise.resolve();

        expect(saveSettings).toHaveBeenCalledExactlyOnceWith(["gcHistoryPinMaxCount"]);
        expect(editingSettings.gcHistoryPinMaxCount).toBe(0);
    });

    it("does not announce success when the remote wipe reports failure", async () => {
        const updateCheckPointInfo = vi.fn(async () => undefined);
        const resetRemoteBucket = vi.fn(async () => false);
        const addPanel = vi.fn((_parent: HTMLElement, heading: string) => ({
            then(callback: (paneEl: HTMLElement) => void) {
                if (heading === "Rebuilding Operations (Remote Only)") {
                    callback({} as HTMLElement);
                }
                return Promise.resolve();
            },
        }));
        const host = {
            core: {
                replicator: {},
                storageAccess: {},
            },
            createEl: vi.fn(),
            getMinioJournalSyncClient: vi.fn(() => ({ updateCheckPointInfo })),
            onlyOnCouchDB: vi.fn(),
            onlyOnCouchDBOrMinIO: vi.fn(),
            onlyOnMinIO: vi.fn(),
            resetRemoteBucket,
            services: {
                appLifecycle: { performRestart: vi.fn() },
                database: { resetDatabase: vi.fn() },
                databaseEvents: { initialiseDatabase: vi.fn() },
                replication: { markLocked: vi.fn(), markUnlocked: vi.fn() },
                setting: { saveSettingData: vi.fn() },
            },
        };

        paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);
        const freshStartWipe = maintenanceHarness.createdSettings.find(({ name }) => name === "Fresh Start Wipe");
        if (!freshStartWipe?.click) {
            throw new Error("Fresh Start Wipe action was not registered");
        }

        await freshStartWipe.click();

        expect(resetRemoteBucket).toHaveBeenCalledOnce();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "Fresh Start Wipe did not complete. Keep all synchronising devices stopped and run it again.",
            "notice"
        );
        expect(maintenanceHarness.logger).not.toHaveBeenCalledWith("Deleted all data on remote server", "notice");
    });

    it.each(["completed", "incomplete", "exception"] as const)(
        "marks the application not ready before local database deletion (%s)",
        async (outcome) => {
            const { click, resetDatabase, resetIsReady, initialiseDatabase, performRestart, askRestart } =
                registerLocalDatabaseDeleteAction();
            if (outcome === "exception") {
                const error = new Error("reset failed");
                resetDatabase.mockRejectedValue(error);
                await expect(click()).rejects.toBe(error);
            } else {
                resetDatabase.mockResolvedValue(outcome === "completed");
                await click();
            }

            expect(resetIsReady).toHaveBeenCalledOnce();
            expect(resetIsReady).toHaveBeenCalledBefore(resetDatabase);
            expect(resetDatabase).toHaveBeenCalledExactlyOnceWith({ cancelPendingUse: true });
            expect(initialiseDatabase).not.toHaveBeenCalled();
            expect(performRestart).not.toHaveBeenCalled();
            expect(askRestart).not.toHaveBeenCalled();
            expect(maintenanceHarness.logger).not.toHaveBeenCalledWith(
                "Ui.Common.LocalDatabaseInitialisationFailed",
                "notice"
            );
            const failureNotice = "The local database reset did not complete.";
            if (outcome === "completed") {
                expect(maintenanceHarness.logger).not.toHaveBeenCalledWith(failureNotice, "notice");
            } else {
                expect(maintenanceHarness.logger).toHaveBeenCalledWith(failureNotice, "notice");
            }
        }
    );

    it("removes the broken journal toggle and preserves received history reset semantics", async () => {
        const checkpoint = {
            receivedFiles: new Set(["received-file"]),
            knownIDs: new Set(["known-id"]),
            sentIDs: new Set(["sent-id"]),
            sentFiles: new Set(["sent-file"]),
            lastLocalSeq: 23,
        };
        let updatedCheckpoint: typeof checkpoint | undefined;
        const updateCheckPointInfo = vi.fn(async (update: (info: typeof checkpoint) => typeof checkpoint) => {
            updatedCheckpoint = update(checkpoint);
        });
        const onlyOnMinIO = vi.fn(() => ({ visibility: true }));
        const addPanel = vi.fn((_parent: HTMLElement, heading: string) => ({
            then(callback: (paneEl: HTMLElement) => void) {
                if (heading === "Syncing") {
                    callback({} as HTMLElement);
                }
                return Promise.resolve();
            },
        }));
        const host = {
            core: { replicator: {}, storageAccess: {} },
            createEl: vi.fn(),
            getMinioJournalSyncClient: vi.fn(() => ({ updateCheckPointInfo })),
            onlyOnCouchDB: vi.fn(),
            onlyOnCouchDBOrMinIO: vi.fn(),
            onlyOnMinIO,
            services: { replication: { markLocked: vi.fn(), markUnlocked: vi.fn() } },
        };

        paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);

        expect(maintenanceHarness.createdSettings.some(({ toggleKey }) => toggleKey === "ignoreBrokenJournals")).toBe(
            false
        );
        const resetReceivedHistory = maintenanceHarness.createdSettings.find(
            ({ name }) => name === "Reset journal received history"
        );
        if (!resetReceivedHistory?.click) {
            throw new Error("Reset journal received history action was not registered");
        }
        await resetReceivedHistory.click();

        expect(updateCheckPointInfo).toHaveBeenCalledOnce();
        expect(updatedCheckpoint).toEqual({
            ...checkpoint,
            receivedFiles: new Set(),
            knownIDs: new Set(),
        });
        expect(maintenanceHarness.logger).toHaveBeenCalledWith("Journal received history has been cleared.", "notice");
    });

    it("asks the user to retry when there is no stopped Journal", async () => {
        const { replicator, getStoppedJournal, skipStoppedJournalAndResume } = createJournalReplicator(undefined);
        const rendered = createSyncingPane(replicator);

        expect(rendered.setting.onUpdate).toBe(rendered.onlyOnMinIO);
        await rendered.click();

        expect(getStoppedJournal).toHaveBeenCalledOnce();
        expect(rendered.askYesNoDialog).not.toHaveBeenCalled();
        expect(skipStoppedJournalAndResume).not.toHaveBeenCalled();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "No stopped Journal is available. Retry replication to identify the stopped Journal.",
            "notice"
        );
        expect(maintenanceHarness.notice).not.toHaveBeenCalled();
    });

    it("does not skip the stopped Journal when confirmation is cancelled", async () => {
        const stoppedJournal = { key: "journal/one", stage: "save-records" } as const;
        const { replicator, skipStoppedJournalAndResume } = createJournalReplicator(stoppedJournal);
        const rendered = createSyncingPane(replicator);

        await rendered.click();

        expect(rendered.askYesNoDialog).toHaveBeenCalledOnce();
        const call = rendered.askYesNoDialog.mock.calls[0];
        if (!call) {
            throw new Error("Stopped Journal confirmation was not requested");
        }
        const [message, options] = call;
        expect(message).toContain(stoppedJournal.key);
        expect(message).toContain(stoppedJournal.stage);
        expect(options).toEqual({ title: "Skip stopped Journal and resume", defaultOption: "No" });
        expect(skipStoppedJournalAndResume).not.toHaveBeenCalled();
    });

    it("skips and resumes with the exact confirmed stopped Journal snapshot", async () => {
        const stoppedJournal = { key: "journal/one", stage: "save-records" } as const;
        const { replicator, skipStoppedJournalAndResume } = createJournalReplicator(stoppedJournal);
        const confirm = vi.fn(async () => "yes" as const);
        const rendered = createSyncingPane(replicator, confirm);

        await rendered.click();

        expect(skipStoppedJournalAndResume).toHaveBeenCalledOnce();
        expect(skipStoppedJournalAndResume.mock.calls[0]?.[0]).toBe(rendered.settings);
        expect(skipStoppedJournalAndResume.mock.calls[0]?.[1]).toBe(stoppedJournal);
    });

    it("does not skip after the active replicator changes during confirmation", async () => {
        const stoppedJournal = { key: "journal/one", stage: "save-records" } as const;
        const active = createJournalReplicator(stoppedJournal);
        const replacement = createJournalReplicator(stoppedJournal);
        const confirm = vi.fn(async () => "yes" as const);
        const rendered = createSyncingPane(active.replicator, confirm);
        confirm.mockImplementation(async () => {
            rendered.host.core.replicator = replacement.replicator;
            return "yes";
        });

        await rendered.click();

        expect(active.skipStoppedJournalAndResume).not.toHaveBeenCalled();
        expect(replacement.skipStoppedJournalAndResume).not.toHaveBeenCalled();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "The active replicator changed. Retry replication to identify the stopped Journal.",
            "notice"
        );
        expect(maintenanceHarness.notice).not.toHaveBeenCalled();
    });

    it("reports when receipt does not complete after skip and resume", async () => {
        const stoppedJournal = { key: "journal/one", stage: "save-records" } as const;
        const { replicator, skipStoppedJournalAndResume } = createJournalReplicator(stoppedJournal, false);
        const rendered = createSyncingPane(replicator, async () => "yes");

        await rendered.click();

        expect(skipStoppedJournalAndResume).toHaveBeenCalledOnce();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "Journal receipt did not complete after this action. Check the current failure before retrying.",
            "notice"
        );
        expect(maintenanceHarness.notice).not.toHaveBeenCalled();
    });
});

it("keeps ordinary numeric drafts separate from committed settings", async () => {
    const { LiveSyncSetting } = await vi.importActual<typeof import("./LiveSyncSetting.ts")>("./LiveSyncSetting.ts");
    const editingSettings = { notifyThresholdOfRemoteStorageSize: 256 };
    const saved: number[] = [];
    const requestUpdate = vi.fn();
    LiveSyncSetting.env = {
        settingComponents: [],
        editingSettings,
        saveSettings: vi.fn(async () => {
            saved.push(editingSettings.notifyThresholdOfRemoteStorageSize);
        }),
        requestUpdate,
    } as unknown as typeof LiveSyncSetting.env;
    const setting = new LiveSyncSetting({} as HTMLElement).autoWireNumeric("notifyThresholdOfRemoteStorageSize", {});

    const field = lastNumericInput();
    field.type("");
    await Promise.resolve();
    expect(saved).toEqual([]);
    expect(editingSettings.notifyThresholdOfRemoteStorageSize).toBe(256);
    expect(requestUpdate).not.toHaveBeenCalled();
    setting.invalidateValue?.();
    expect(field.inputEl.value).toBe("");
    editingSettings.notifyThresholdOfRemoteStorageSize = 300;
    setting.invalidateValue?.();
    expect(field.inputEl.value).toBe("");

    field.type("3");
    await Promise.resolve();
    expect(saved).toEqual([3]);
    expect(editingSettings.notifyThresholdOfRemoteStorageSize).toBe(3);
    expect(requestUpdate).toHaveBeenCalledTimes(1);

    field.type("invalid");
    await Promise.resolve();
    expect(saved).toEqual([3]);
    expect(editingSettings.notifyThresholdOfRemoteStorageSize).toBe(3);
    expect(requestUpdate).toHaveBeenCalledTimes(1);
    editingSettings.notifyThresholdOfRemoteStorageSize = 4;
    setting.invalidateValue?.();
    expect(field.inputEl.value).toBe("invalid");

    field.type("0");
    await Promise.resolve();
    expect(saved).toEqual([3, 0]);
    expect(editingSettings.notifyThresholdOfRemoteStorageSize).toBe(0);
    expect(requestUpdate).toHaveBeenCalledTimes(2);
});

it("applies the native-change commit trigger without imposing integer validation", async () => {
    const { LiveSyncSetting } = await vi.importActual<typeof import("./LiveSyncSetting.ts")>("./LiveSyncSetting.ts");
    const editingSettings = { notifyThresholdOfRemoteStorageSize: 256 };
    const saved: number[] = [];
    LiveSyncSetting.env = {
        settingComponents: [],
        editingSettings,
        saveSettings: vi.fn(async () => {
            saved.push(editingSettings.notifyThresholdOfRemoteStorageSize);
        }),
        requestUpdate: vi.fn(),
    } as unknown as typeof LiveSyncSetting.env;
    new LiveSyncSetting({} as HTMLElement).autoWireNumeric("notifyThresholdOfRemoteStorageSize", {
        commitOnNativeChange: true,
    });

    const field = lastNumericInput();
    field.type("1.5");
    await Promise.resolve();
    expect(saved).toEqual([]);
    expect(editingSettings.notifyThresholdOfRemoteStorageSize).toBe(256);

    field.change("1.5");
    await Promise.resolve();
    expect(saved).toEqual([1.5]);
    expect(editingSettings.notifyThresholdOfRemoteStorageSize).toBe(1.5);
});
