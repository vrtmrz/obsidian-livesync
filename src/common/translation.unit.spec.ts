import { afterEach, describe, expect, it, vi } from "vitest";

import { englishMessageTranslator } from "@vrtmrz/livesync-commonlib/context";
import { $msg, setLang, translateLiveSyncMessage } from "@/common/translation";
import { SUPPORTED_I18N_LANGS } from "@/common/rosetta";
import * as provisional from "@/common/messages/LiveSyncProvisionalMessages";

describe("LiveSync-owned translation catalogue", () => {
    afterEach(() => setLang("def"));

    it("selects a translated language without delegating catalogue ownership to Commonlib", () => {
        setLang("es");

        expect(translateLiveSyncMessage("moduleCheckRemoteSize.optionIncreaseLimit", { newMax: "800" })).toBe(
            "aumentar a 800MB"
        );
        expect(SUPPORTED_I18N_LANGS).toContain("es");
    });

    it("retains typed placeholder substitution", () => {
        expect($msg("moduleCheckRemoteSize.optionIncreaseLimit", { newMax: "800" }, "def")).toBe("Increase to 800 MB");
    });

    it("uses the Simplified Chinese provisional map after switching from English", () => {
        expect($msg("File identity", {}, "def")).toBe("File identity");
        setLang("zh");
        expect($msg("File identity")).toBe("文件标识");
        expect($msg("Batch database updates in LiveSync mode")).toBe("在 LiveSync 模式下批量更新数据库");
        expect($msg("More actions for ${DEVICE}", { DEVICE: "phone $&" })).toBe("phone $& 的更多操作");
        expect($msg("More actions for ${DEVICE}", { DEVICE: "phone" }, "ja")).toBe("phone のその他の操作");
        setLang("def");
        expect($msg("File identity")).toBe("File identity");
    });

    it("falls back to English when a provisional Simplified Chinese translation is missing", () => {
        const translations = vi.spyOn(provisional, "liveSyncProvisionalChineseMessages", "get").mockReturnValue({});
        try {
            setLang("zh");
            expect($msg("More actions for ${DEVICE}", { DEVICE: "phone" })).toBe("More actions for phone");
        } finally {
            translations.mockRestore();
        }
    });

    it("selects Traditional Chinese and preserves the English fallback for provisional messages", () => {
        setLang("zh-tw");

        expect($msg("Display Language")).toBe("顯示語言");
        expect(translateLiveSyncMessage("Active Remote Type")).toBe("目前使用的遠端類型");
        expect($msg("This file has unresolved conflicts.")).toBe("This file has unresolved conflicts.");
    });

    it("keeps the active-file path compatibility warning concise", () => {
        const oversizedComponent = `${"界".repeat(86)} (258 bytes)`;

        expect(
            $msg(
                "moduleLog.pathComponentTooLong",
                {
                    maxBytes: "255",
                    components: oversizedComponent,
                },
                "def"
            )
        ).toBe(
            "This path contains a file or folder name longer than 255 UTF-8 bytes. It may not work on some Android and Linux file systems."
        );
    });

    it("uses Commonlib's canonical English when the application catalogue has no translation", () => {
        setLang("es");

        expect(translateLiveSyncMessage("Active Remote Type")).toBe(englishMessageTranslator("Active Remote Type"));
    });

    it("directs a compatibility pause to the dedicated review workflow", () => {
        expect(translateLiveSyncMessage("Replicator.Message.VersionUpFlash")).toBe(
            "Remote synchronisation is paused for compatibility review. Run the 'Review why synchronisation is paused' command for details and available actions."
        );
    });

    it("uses LiveSync-owned provisional English without extending Commonlib's message contract", () => {
        expect($msg("This file has unresolved conflicts.")).toBe("This file has unresolved conflicts.");
        expect($msg("More actions for ${DEVICE}", { DEVICE: "phone" })).toBe("More actions for phone");
        expect($msg("Connection settings")).toBe("Connection settings");
        expect($msg("Saved connections")).toBe("Saved connections");
        expect(
            $msg("This file has ${COUNT} unresolved versions. They will be reviewed one pair at a time.", {
                COUNT: "3",
            })
        ).toBe("This file has 3 unresolved versions. They will be reviewed one pair at a time.");
        expect(translateLiveSyncMessage("This file has unresolved conflicts.")).toBe(
            "This file has unresolved conflicts."
        );
    });

    it("keeps the additional-device P2P Fetch explanation in the LiveSync-owned provisional catalogue", () => {
        expect(provisional.liveSyncProvisionalEnglishMessages).toMatchObject({
            "Setup Complete: Preparing to Fetch from Another Device":
                "Setup Complete: Preparing to Fetch from Another Device",
            "The P2P connection has been configured successfully. The initial synchronisation data must now be fetched from an online source device.":
                "The P2P connection has been configured successfully. The initial synchronisation data must now be fetched from an online source device.",
            "After restarting, select an online source device for the initial Fetch. The local LiveSync database on this device will be rebuilt from that source. Unsynchronised files in this Vault may conflict with the fetched data.":
                "After restarting, select an online source device for the initial Fetch. The local LiveSync database on this device will be rebuilt from that source. Unsynchronised files in this Vault may conflict with the fetched data.",
            "Restart this device, then choose the source device when P2P Rebuild opens.":
                "Restart this device, then choose the source device when P2P Rebuild opens.",
            "Restart and Select Source Device": "Restart and Select Source Device",
            "P2P Status pane": "P2P Status pane",
        });
    });
});
