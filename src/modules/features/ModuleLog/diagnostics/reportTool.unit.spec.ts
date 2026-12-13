import { describe, expect, it, vi } from "vitest";
import { MemoryValueStore } from "@vrtmrz/value-store";
import { DEFAULT_SETTINGS, type ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/settings";
import { REMOTE_P2P } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { ServiceContext } from "@vrtmrz/livesync-commonlib/context";
import type { NecessaryServicesInterfaces } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { LocalDatabaseIdentityComparison } from "@vrtmrz/livesync-commonlib/compat/pouchdb/localDatabaseIdentity";
import { createLiveSyncBrowserServiceHub } from "@/apps/browser/createLiveSyncBrowserServiceHub";
import { generateReport } from "./reportTool";

vi.mock("../../../../common/utils", () => ({ requestToCouchDBWithCredentials: vi.fn() }));
type ReportHost = NecessaryServicesInterfaces<"setting" | "vault" | "database", never>;

/** Wraps a real browser Hub, spying only on the three reads that generateReport consumes. */
function createReportHost(
    settings: ObsidianLiveSyncSettings,
    comparison: LocalDatabaseIdentityComparison = "Unavailable: closed"
) {
    const hub = createLiveSyncBrowserServiceHub<ServiceContext>({
        deviceValues: new MemoryValueStore(),
        getSystemVaultName: () => "report-vault",
    });
    vi.spyOn(hub.setting, "currentSettings").mockImplementation(() => settings);
    vi.spyOn(hub.vault, "isStorageInsensitive").mockImplementation(() => false);
    const readComparison = vi.spyOn(hub.database, "compareSavedIdentity").mockResolvedValue(comparison);
    const { setting, vault, database } = hub;
    const host: ReportHost = { services: { setting, vault, database }, serviceModules: {} };
    return { host, hub, readComparison };
}

describe("TURN credentials in diagnostic reports", () => {
    it("redacts the derived ID key and its encrypted local wrapper", async () => {
        const key = "f3205cc41d24116d8c2484993c9d9a2e667373af338ba02f2ee71199adb82f2e";
        const wrapper = "encrypted-id-key-test-wrapper";
        const settings = {
            ...DEFAULT_SETTINGS,
            idDerivationVersion: 1 as const,
            idDerivationKey: key,
            encryptedIdDerivationKey: wrapper,
        };
        const { host } = createReportHost(settings);
        const report = await generateReport(host);
        const text = JSON.stringify(report);
        expect(text).not.toContain(key);
        expect(text).not.toContain(wrapper);
    });

    it("redacts provider tokens in all profiles and runtime credentials", async () => {
        const token = "private+token/with=symbols";
        const provider = { P2P_managedType: "CF", P2P_managedId: "private-key", P2P_managedToken: token };
        const settings = {
            ...DEFAULT_SETTINGS,
            remoteType: REMOTE_P2P,
            ...provider,
            P2P_iceServers: [{ urls: "turn:example.test", username: "issued-user", credential: "issued-password" }],
            P2P_iceServersExpiresAt: 123456789,
            remoteConfigurations: {
                inactive: {
                    id: "inactive",
                    name: "Inactive TURN",
                    isEncrypted: false,
                    uri: `sls+p2p://room?managedType=CF&managedId=private-key&token=${encodeURIComponent(token)}`,
                },
            },
        };
        const { host } = createReportHost(settings);
        const report = await generateReport(host);
        const text = JSON.stringify(report);
        expect(text).not.toContain(token);
        expect(text).not.toContain(encodeURIComponent(token));
        expect(text).not.toContain("private-key");
        expect(report.pluginConfig.remoteConfigurations.inactive.uri).toBe("sls+p2p://");
        expect(settings.P2P_managedToken).toBe(token);
        expect(text).not.toMatch(/issued-user|issued-password|P2P_iceServers/);
    });

    it.each(["Full Matched", "DB Name Matched", "No Match", "Unavailable", "Unavailable: closed"] as const)(
        "redacts the identity and reports %s",
        async (comparison) => {
            const saved = "same-vault|same-id";
            const settings = { ...DEFAULT_SETTINGS, localDatabaseIdentity: saved };
            const { host } = createReportHost(settings, comparison);
            const report = await generateReport(host);
            expect(report.pluginConfig.localDatabaseIdentity).toBe(`𝑅𝐸𝐷𝐴𝐶𝑇𝐸𝐷(${saved.length} letters) (${comparison})`);
            const text = JSON.stringify(report);
            expect(text).not.toContain("same-vault");
            expect(text).not.toContain("same-id");
            expect(settings.localDatabaseIdentity).toBe(saved);
        }
    );

    it("uses the settings captured before a pending identity comparison completes", async () => {
        const saved = "original-vault|original-id";
        const settings = {
            ...DEFAULT_SETTINGS,
            liveSync: false,
            localDatabaseIdentity: saved,
            passphrase: "original-passphrase",
        };
        const { host, hub, readComparison } = createReportHost(settings, "Full Matched");
        const pending = generateReport(host);
        expect(readComparison).toHaveBeenCalledOnce();
        const later = "changed-vault-with-a-longer-name|changed-id-with-a-secret";
        expect(later.length).not.toBe(saved.length);
        // Mutate the live settings object in place, as a settings change during the
        // pending comparison would, so that merely capturing its reference cannot pass.
        settings.liveSync = true;
        settings.localDatabaseIdentity = later;
        settings.passphrase = "changed-passphrase-secret";
        expect(hub.setting.currentSettings().localDatabaseIdentity).toBe(later);
        const report = await pending;
        expect(report.pluginConfig.liveSync).toBe(false);
        expect(report.pluginConfig.localDatabaseIdentity).toBe(`𝑅𝐸𝐷𝐴𝐶𝑇𝐸𝐷(${saved.length} letters) (Full Matched)`);
        const text = JSON.stringify(report);
        expect(text).not.toContain("original-vault");
        expect(text).not.toContain("original-id");
        expect(text).not.toContain("changed-vault");
        expect(text).not.toContain("changed-id");
        expect(text).not.toContain("changed-passphrase-secret");
        expect(settings.localDatabaseIdentity).toBe(later);
        expect(settings.liveSync).toBe(true);
    });

    it("leaves the private local database identity absent when it is not set", async () => {
        const settings = { ...DEFAULT_SETTINGS };
        const { host } = createReportHost(settings);
        const report = await generateReport(host);
        expect(report.pluginConfig).not.toHaveProperty("localDatabaseIdentity");
        expect(JSON.stringify(report)).not.toContain("localDatabaseIdentity");
    });
});
