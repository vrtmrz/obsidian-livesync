import { describe, expect, it } from "vitest";
import { createNewVaultSettings } from "@vrtmrz/livesync-commonlib/settings";
import { createCoreSettingsAfterFullReset } from "./settingsReset.ts";

describe("full settings reset", () => {
    it("resets the persisted settings to the recommended new-Vault values", () => {
        const settings = createCoreSettingsAfterFullReset();
        expect(settings).toEqual({
            ...createNewVaultSettings(),
            isConfigured: false,
        });
    });
});
