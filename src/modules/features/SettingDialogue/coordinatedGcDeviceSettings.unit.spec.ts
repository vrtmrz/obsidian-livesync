import { beforeEach, describe, expect, it, vi } from "vitest";

type SettingRow = { name: string; desc: string; control?: unknown };
const settingsHarness = vi.hoisted(() => ({ rows: [] as SettingRow[], notices: [] as string[] }));

vi.mock("@/deps.ts", () => {
    class Toggle {
        readonly kind = "toggle";
        value = false;
        disabled = false;
        handler?: (value: boolean) => void;

        setValue(value: boolean) {
            this.value = value;
            return this;
        }

        setDisabled(disabled: boolean) {
            this.disabled = disabled;
            return this;
        }

        onChange(handler: (value: boolean) => void) {
            this.handler = handler;
            return this;
        }

        change(value: boolean) {
            this.value = value;
            this.handler?.(value);
        }
    }

    class TextComponent {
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
        commit?: () => void;

        setValue(value: string) {
            this.inputEl.value = value;
        }

        type(value: string) {
            this.inputEl.value = value;
            this.inputEl.valueAsNumber = value === "" ? NaN : Number(value);
        }

        change(value: string) {
            this.type(value);
            this.commit?.();
        }
    }

    class Setting {
        readonly row: SettingRow;
        readonly settingEl = { toggleClass: vi.fn() };
        setTooltip = vi.fn();

        constructor(_parent: HTMLElement) {
            this.row = { name: "", desc: "" };
            settingsHarness.rows.push(this.row);
        }

        setName(name: string) {
            this.row.name = name;
            return this;
        }

        setDesc(desc: string) {
            this.row.desc = desc;
            return this;
        }

        addToggle(callback: (component: Toggle) => void) {
            const component = new Toggle();
            this.row.control = component;
            callback(component);
            return this;
        }

        addText(callback: (component: TextComponent) => void) {
            const component = new TextComponent();
            this.row.control = component;
            callback(component);
            return this;
        }
    }

    return { Setting, TextComponent };
});

vi.mock("@/common/translation", () => ({
    $msg: (message: string) => message,
    translateLiveSyncMessage: (message: string) => message,
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/logger", () => ({
    LOG_LEVEL_NOTICE: 3,
    Logger: (message: string) => settingsHarness.notices.push(message),
}));

import { showCoordinatedGcBackgroundSetting } from "./coordinatedGcDeviceSettings.ts";
import { LiveSyncSetting } from "./LiveSyncSetting.ts";

type ToggleControl = { kind: "toggle"; value: boolean; disabled: boolean; change(value: boolean): void };
function createPreparation() {
    return {
        getBackgroundPreparationEnabled: vi.fn(() => Promise.resolve(true)),
        setBackgroundPreparationEnabled: vi.fn((_enabled: boolean) => Promise.resolve()),
    };
}

function row(name: string): SettingRow {
    const result = settingsHarness.rows.find((item) => item.name === name);
    if (!result) throw new Error(`Missing setting row: ${name}`);
    return result;
}

function flushAsyncUi(): Promise<void> {
    return Promise.resolve()
        .then(() => Promise.resolve())
        .then(() => Promise.resolve())
        .then(() => Promise.resolve());
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

describe("Coordinated GC background setting", () => {
    beforeEach(() => {
        settingsHarness.rows.length = 0;
        settingsHarness.notices.length = 0;
        vi.clearAllMocks();
    });

    it("loads the local background preparation setting without writing it", async () => {
        const preparation = createPreparation();
        showCoordinatedGcBackgroundSetting({} as HTMLElement, preparation);

        expect(settingsHarness.rows.map(({ name }) => name)).toEqual([
            "Prepare for garbage collection in the background",
        ]);
        expect(preparation.setBackgroundPreparationEnabled).not.toHaveBeenCalled();

        await flushAsyncUi();

        expect(preparation.getBackgroundPreparationEnabled).toHaveBeenCalledOnce();
        expect((row("Prepare for garbage collection in the background").control as ToggleControl).value).toBe(true);
        expect(settingsHarness.notices).toEqual([]);
    });

    it("keeps the background control unavailable when its local preference cannot be read", async () => {
        const preparation = createPreparation();
        preparation.getBackgroundPreparationEnabled.mockRejectedValueOnce(new Error("local read failed"));
        showCoordinatedGcBackgroundSetting({} as HTMLElement, preparation);

        await flushAsyncUi();

        expect(settingsHarness.notices).toEqual(["Could not read the background garbage collection preference."]);
        expect((row("Prepare for garbage collection in the background").control as ToggleControl).disabled).toBe(true);
    });

    it("restores a failed background update and disables the control while saving", async () => {
        const preparation = createPreparation();
        const pendingWrite = deferred<void>();
        preparation.setBackgroundPreparationEnabled.mockReturnValueOnce(pendingWrite.promise);
        showCoordinatedGcBackgroundSetting({} as HTMLElement, preparation);
        await flushAsyncUi();

        const toggle = row("Prepare for garbage collection in the background").control as ToggleControl;
        toggle.change(false);
        expect(toggle.disabled).toBe(true);
        await flushAsyncUi();
        expect(preparation.setBackgroundPreparationEnabled).toHaveBeenCalledWith(false);

        pendingWrite.reject(new Error("local write failed"));
        await flushAsyncUi();

        expect(toggle.value).toBe(true);
        expect(toggle.disabled).toBe(false);
        expect(settingsHarness.notices).toEqual(["Could not save the background garbage collection preference."]);
    });
});

it("wires the advanced Pin count and saves only non-negative safe integers", async () => {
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
    });
    const count = row("Maximum history Pins on this device").control as {
        change(value: string): void;
        type(value: string): void;
        inputEl: { setAttribute: ReturnType<typeof vi.fn>; value: string };
    };
    expect(setting.settingEl.toggleClass).toHaveBeenCalledWith("sls-setting-advanced", true);
    expect(count.inputEl.value).toBe("32");
    expect(count.inputEl.setAttribute).toHaveBeenCalledWith("min", "0");
    expect(count.inputEl.setAttribute).toHaveBeenCalledWith("step", "1");

    for (const invalid of ["", "-1", "1.5", "9007199254740992"]) {
        count.change(invalid);
    }
    expect(saveSettings).not.toHaveBeenCalled();
    expect(editingSettings.gcHistoryPinMaxCount).toBe(32);

    count.type("0");
    expect(saveSettings).not.toHaveBeenCalled();
    count.change("0");
    await flushAsyncUi();
    expect(saveSettings).toHaveBeenCalledExactlyOnceWith(["gcHistoryPinMaxCount"]);
    expect(editingSettings.gcHistoryPinMaxCount).toBe(0);
});
