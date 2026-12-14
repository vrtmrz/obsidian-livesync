import assert from "node:assert/strict";
import type { Page } from "playwright";
import { waitForVisibleObsidianDialogue, withObsidianPage } from "./ui.ts";

type BucketForm = { bucketPrefix: string };
type SetupHost = {
    settings: BucketForm;
    modules: { dialogManager: unknown; onBucketManualSetup(mode: string, settings: BucketForm): Promise<boolean> }[];
};

/** Capture the accepted draft before the wizard could change the active Vault connection. */
function openBucketForm(page: Page, initialPrefix: string) {
    return page.evaluate(async (bucketPrefix) => {
        const host = globalThis as typeof globalThis & {
            app: { plugins: { plugins: Record<string, { core: SetupHost }> } };
        };
        const core = host.app.plugins.plugins["obsidian-livesync"].core;
        const manager = core.modules.find((module) => typeof module.onBucketManualSetup === "function");
        if (!manager) throw new Error("The Object Storage setup wizard is unavailable.");
        let accepted: string | undefined;
        const wizard = {
            dialogManager: manager.dialogManager,
            async confirmManualStorageSetup(_current: BucketForm, draft: BucketForm) {
                accepted = draft.bucketPrefix;
                return true;
            },
        };
        await manager.onBucketManualSetup.call(wizard, "unknown", { ...core.settings, bucketPrefix });
        return accepted;
    }, initialPrefix);
}

export async function checkBucketPrefixDecisions(port: number, prefix: string): Promise<void> {
    await withObsidianPage(port, async (page) => {
        const input = page.locator('input[name="s3-folder-prefix"]');
        const form = page.locator(".modal-container").filter({ has: input });
        const draft = prefix + "nested";
        const choose = async (name: string) => {
            const prompt = await waitForVisibleObsidianDialogue(page, "Check Object Storage folder prefix");
            await prompt.getByText(name, { exact: true }).click({ timeout: 5000 });
            await prompt.waitFor({ state: "hidden", timeout: 5000 });
        };
        const proceed = () => form.getByRole("button", { name: "Continue anyway" }).click({ timeout: 5000 });
        const [tested] = await Promise.all([
            openBucketForm(page, prefix),
            (async () => {
                await input.fill(draft, { timeout: 10000 });
                await form.getByRole("button", { name: "Test Settings and Continue" }).click({ timeout: 5000 });
                await choose("Cancel");
                assert.equal(await input.inputValue(), draft);
                await form.getByRole("button", { name: "Test Settings and Continue" }).click({ timeout: 5000 });
                await choose("Add trailing slash and continue");
                await form.waitFor({ state: "hidden", timeout: 15000 });
            })(),
        ]);
        assert.equal(tested, draft + "/");
        const [kept] = await Promise.all([
            openBucketForm(page, prefix),
            (async () => {
                await input.fill(draft, { timeout: 10000 });
                await proceed();
                await choose("Keep as typed and continue");
                await form.waitFor({ state: "hidden", timeout: 5000 });
            })(),
        ]);
        assert.equal(kept, draft);
        const [unchanged] = await Promise.all([
            openBucketForm(page, draft),
            proceed().then(() => form.waitFor({ state: "hidden", timeout: 5000 })),
        ]);
        assert.equal(unchanged, draft);
        console.log(
            "Verified prefix cancellation, tested correction, explicit acceptance, and unchanged legacy settings."
        );
    });
}
