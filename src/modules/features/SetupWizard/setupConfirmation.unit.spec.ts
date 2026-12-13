import { expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "@vrtmrz/livesync-commonlib/settings";
import { disabledSetupSettings, needsSetupConfirmation, type PreparedWizardSettings } from "./setupConfirmation";

it("ignores policy-only changes when choosing whether to prompt and reports only enabled settings on save", () => {
    const current = { ...DEFAULT_SETTINGS, syncInternalFiles: true, usePluginSync: false };
    const prepared: PreparedWizardSettings = {
        accepted: { syncInternalFiles: false, usePluginSync: false },
        changes: [
            { key: "syncInternalFiles", action: "set", reason: "Safety" },
            { key: "usePluginSync", action: "set", reason: "Safety" },
        ],
        preview: { ...current, syncInternalFiles: false },
    };
    expect(needsSetupConfirmation(current, prepared, true)).toBe(false);
    expect(disabledSetupSettings(current, prepared)).toEqual(["syncInternalFiles"]);
    expect(disabledSetupSettings({ ...current, syncInternalFiles: false }, prepared)).toEqual([]);
});
