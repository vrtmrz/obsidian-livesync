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

    class Dropdown {
        readonly kind = "dropdown";
        readonly options = new Map<string, string>();
        value = "";
        disabled = false;
        handler?: (value: string) => void;

        addOption(value: string, label: string) {
            this.options.set(value, label);
            return this;
        }

        setValue(value: string) {
            this.value = value;
            return this;
        }

        setDisabled(disabled: boolean) {
            this.disabled = disabled;
            return this;
        }

        onChange(handler: (value: string) => void) {
            this.handler = handler;
            return this;
        }

        change(value: string) {
            this.value = value;
            this.handler?.(value);
        }
    }

    class Text {
        readonly kind = "text";
        value = "";
        disabled = false;
        readonly inputEl = {
            type: "text",
            min: "",
            step: "",
            valueAsNumber: Number.NaN,
            changeListeners: [] as (() => void)[],
            addEventListener: (event: string, handler: () => void) => {
                if (event === "change") this.inputEl.changeListeners.push(handler);
            },
        };

        setValue(value: string) {
            this.value = value;
            this.inputEl.valueAsNumber = Number(value);
            return this;
        }

        setDisabled(disabled: boolean) {
            this.disabled = disabled;
            return this;
        }

        change(value: number) {
            this.value = String(value);
            this.inputEl.valueAsNumber = value;
            this.inputEl.changeListeners.forEach((handler) => handler());
        }
    }

    class Setting {
        readonly row: SettingRow;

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

        addDropdown(callback: (component: Dropdown) => void) {
            const component = new Dropdown();
            this.row.control = component;
            callback(component);
            return this;
        }

        addText(callback: (component: Text) => void) {
            const component = new Text();
            this.row.control = component;
            callback(component);
            return this;
        }
    }

    return { Setting };
});

vi.mock("@/common/translation", () => ({ $msg: (message: string) => message }));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/logger", () => ({
    LOG_LEVEL_NOTICE: 3,
    Logger: (message: string) => settingsHarness.notices.push(message),
}));

import type { DeviceSyncPreparationView } from "@/serviceFeatures/coordinatedGC";
import { showCoordinatedGcDeviceSettings } from "./coordinatedGcDeviceSettings.ts";

type ToggleControl = { kind: "toggle"; value: boolean; disabled: boolean; change(value: boolean): void };
type DropdownControl = {
    kind: "dropdown";
    options: Map<string, string>;
    value: string;
    disabled: boolean;
    change(value: string): void;
};
type TextControl = {
    kind: "text";
    value: string;
    disabled: boolean;
    inputEl: { min: string; step: string };
    change(value: number): void;
};

function createPreparation() {
    return {
        getBackgroundPreparationEnabled: vi.fn(() => Promise.resolve(true)),
        setBackgroundPreparationEnabled: vi.fn((_enabled: boolean) => Promise.resolve()),
        getHistoryPinSettings: vi.fn(() => Promise.resolve({ intervalMinutes: 60 as const, maxPins: 24 })),
        setHistoryPinSettings: vi.fn((_settings: { intervalMinutes?: 10 | 60; maxPins?: number }) => Promise.resolve()),
        clearHistoryPins: vi.fn(() => Promise.resolve()),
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

describe("Coordinated GC device settings", () => {
    beforeEach(() => {
        settingsHarness.rows.length = 0;
        settingsHarness.notices.length = 0;
        vi.clearAllMocks();
    });

    it("loads local defaults and renders only the selected device settings", async () => {
        const preparation = createPreparation();
        showCoordinatedGcDeviceSettings({} as HTMLElement, preparation as unknown as DeviceSyncPreparationView, true);

        expect(settingsHarness.rows.map(({ name }) => name)).toEqual([
            "Prepare for garbage collection in the background",
            "History Pin interval",
            "Maximum history Pins on this device",
        ]);
        expect(preparation.setBackgroundPreparationEnabled).not.toHaveBeenCalled();
        expect(preparation.setHistoryPinSettings).not.toHaveBeenCalled();
        expect(preparation.clearHistoryPins).not.toHaveBeenCalled();

        await flushAsyncUi();

        expect(preparation.getBackgroundPreparationEnabled).toHaveBeenCalledOnce();
        expect(preparation.getHistoryPinSettings).toHaveBeenCalledOnce();
        expect((row("Prepare for garbage collection in the background").control as ToggleControl).value).toBe(true);
        expect((row("History Pin interval").control as DropdownControl).value).toBe("60");
        const maximum = row("Maximum history Pins on this device").control as TextControl;
        expect(maximum.value).toBe("24");
        expect(maximum.inputEl).toMatchObject({ min: "1", step: "1" });
        expect(settingsHarness.notices).toEqual([]);
    });

    it("keeps the background control unavailable when its local preference cannot be read", async () => {
        const preparation = createPreparation();
        preparation.getBackgroundPreparationEnabled.mockRejectedValueOnce(new Error("local read failed"));
        showCoordinatedGcDeviceSettings({} as HTMLElement, preparation as unknown as DeviceSyncPreparationView, true);

        await flushAsyncUi();

        expect(settingsHarness.notices).toEqual(["Could not read the background garbage collection preference."]);
        expect((row("Prepare for garbage collection in the background").control as ToggleControl).disabled).toBe(true);
        expect((row("History Pin interval").control as DropdownControl).disabled).toBe(false);
        expect((row("Maximum history Pins on this device").control as TextControl).disabled).toBe(false);
    });

    it("keeps Pin controls unavailable when their local settings cannot be read", async () => {
        const preparation = createPreparation();
        preparation.getHistoryPinSettings.mockRejectedValueOnce(new Error("local read failed"));
        showCoordinatedGcDeviceSettings({} as HTMLElement, preparation as unknown as DeviceSyncPreparationView, false);

        await flushAsyncUi();

        expect(settingsHarness.notices).toEqual(["Could not read this device's history Pin settings."]);
        expect((row("Prepare for garbage collection in the background").control as ToggleControl).disabled).toBe(false);
        expect((row("History Pin interval").control as DropdownControl).disabled).toBe(true);
    });

    it("restores a failed background update and disables the control while saving", async () => {
        const preparation = createPreparation();
        const pendingWrite = deferred<void>();
        preparation.setBackgroundPreparationEnabled.mockReturnValueOnce(pendingWrite.promise);
        showCoordinatedGcDeviceSettings({} as HTMLElement, preparation as unknown as DeviceSyncPreparationView, false);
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

    it("retains Pin limits, rejects invalid maximums, and restores a failed interval update", async () => {
        const preparation = createPreparation();
        const pendingWrite = deferred<void>();
        showCoordinatedGcDeviceSettings({} as HTMLElement, preparation as unknown as DeviceSyncPreparationView, true);
        await flushAsyncUi();

        const maximum = row("Maximum history Pins on this device").control as TextControl;
        maximum.change(0);
        await flushAsyncUi();
        expect(preparation.setHistoryPinSettings).not.toHaveBeenCalled();
        expect(maximum.value).toBe("24");

        maximum.change(40);
        expect(maximum.disabled).toBe(true);
        await flushAsyncUi();
        expect(preparation.setHistoryPinSettings).toHaveBeenCalledWith({ maxPins: 40 });
        expect(maximum.value).toBe("40");
        expect(maximum.disabled).toBe(false);

        preparation.setHistoryPinSettings.mockReturnValueOnce(pendingWrite.promise);
        const interval = row("History Pin interval").control as DropdownControl;
        interval.change("10");
        expect(interval.disabled).toBe(true);
        await flushAsyncUi();
        expect(preparation.setHistoryPinSettings).toHaveBeenCalledWith({ intervalMinutes: 10 });

        pendingWrite.reject(new Error("local write failed"));
        await flushAsyncUi();

        expect(interval.value).toBe("60");
        expect(interval.disabled).toBe(false);
        expect(settingsHarness.notices).toEqual(["Could not update this device's history Pins."]);
    });
});
