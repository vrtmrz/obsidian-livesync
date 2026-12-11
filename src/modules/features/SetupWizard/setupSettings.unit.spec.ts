import { describe, expect, it, vi } from "vitest";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { importsSetupCredentials, normaliseSetupImport } from "./setupSettings";

describe("setupSettings credentials", () => {
    it("does not treat selection IDs alone as credentials", () => {
        expect(
            importsSetupCredentials({
                activeConfigurationId: "main",
                P2P_ActiveRemoteConfigurationId: "p2p",
            })
        ).toBe(false);
    });

    it("detects an actual credential field", () => {
        expect(importsSetupCredentials({ couchDB_PASSWORD: "secret" })).toBe(true);
        expect(importsSetupCredentials({ P2P_managedToken: "token" })).toBe(true);
    });
});

describe("setupSettings legacy identity", () => {
    it("keeps explicit legacy identity values including false, 0, and empty string", async () => {
        const adjustSettings = vi.fn((settings: ObsidianLiveSyncSettings) => Promise.resolve(settings));
        const result = await normaliseSetupImport(
            {
                pathNormalizationVersion: 1,
                idDerivationVersion: 0,
                idDerivationKey: "",
                encryptInternalMetadata: false,
                acceptUnencryptedContent: false,
            },
            {},
            adjustSettings
        );
        expect(result).toMatchObject({
            pathNormalizationVersion: 1,
            idDerivationVersion: 0,
            idDerivationKey: "",
            encryptInternalMetadata: false,
            acceptUnencryptedContent: false,
        });
        expect(adjustSettings).not.toHaveBeenCalled();
    });
});
