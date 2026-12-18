import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright";
import { DoctorRegulation } from "@vrtmrz/livesync-commonlib/compat/common/configForDoc";
import { evalObsidianJson } from "../runner/cli.ts";
import { discoverObsidianCli, requireObsidianBinary } from "../runner/environment.ts";
import {
    createE2eObsidianDeviceLocalState,
    initialiseTemporaryDatabase,
    waitForLiveSyncCoreReady,
    waitForLocalDatabaseEntry,
} from "../runner/liveSyncWorkflow.ts";
import { startObsidianLiveSyncSession, type ObsidianLiveSyncSession } from "../runner/session.ts";
import { mobileViewport, setObsidianMobileTestMode } from "../runner/mobileUi.ts";
import { withObsidianPage } from "../runner/ui.ts";
import { createTemporaryVault } from "../runner/vault.ts";

process.env.E2E_OBSIDIAN_CLI_TIMEOUT_MS ??= "60000";
process.env.E2E_OBSIDIAN_CORE_READY_TIMEOUT_MS ??= "60000";
process.env.E2E_OBSIDIAN_LOCAL_DB_TIMEOUT_MS ??= "30000";

const notePath = "E2E/document-history-soft-deleted.md";
function suggestedName(revision: string) {
    const [generation, hash] = revision.split("-");
    return `document-history-soft-deleted.rev-${generation}-${hash.slice(0, 6)}.md`;
}
const contentMarker = "Recoverable content from the soft-deleted revision";
const noteContent = [
    "# Document History recovery E2E",
    "",
    contentMarker,
    "",
    ...Array.from(
        { length: 96 },
        (_, index) => `Preserved content line ${String(index + 1).padStart(3, "0")}: ${"R".repeat(64)}`
    ),
    "",
].join("\n");

type SoftDeletionState = {
    id: string;
    revision: string;
    revisionCount: number;
    chunkReferences: number;
    availableChunks: number;
    contentReadable: boolean;
    storageExists: boolean;
};

type VaultRestoreState = {
    revision: string;
    revisionCount: number;
    deleted: boolean;
    storageExists: boolean;
    contentMatches: boolean;
};

function assertEqual(actual: unknown, expected: unknown, message: string): void {
    if (actual !== expected) {
        throw new Error(`${message}\nExpected: ${String(expected)}\nActual: ${String(actual)}`);
    }
}

function assertTrue(value: boolean, message: string): void {
    if (!value) {
        throw new Error(message);
    }
}

async function dismissWelcomeWizard(port: number): Promise<void> {
    await withObsidianPage(port, async (page) => {
        const cancel = page.getByText("No, please take me back");
        if (await cancel.isVisible({ timeout: 5000 }).catch(() => false)) {
            await cancel.click();
            await page.waitForTimeout(500);
        }
    });
}

async function createNote(cliBinary: string, env: NodeJS.ProcessEnv): Promise<void> {
    await evalObsidianJson<unknown>(
        cliBinary,
        [
            "(async()=>{",
            `const path=${JSON.stringify(notePath)};`,
            `const content=${JSON.stringify(noteContent)};`,
            "if(!(await app.vault.adapter.exists('E2E'))) await app.vault.createFolder('E2E');",
            "const existing=app.vault.getAbstractFileByPath(path);",
            "if(existing) await app.vault.delete(existing);",
            "const file=await app.vault.create(path,content);",
            "await app.workspace.getLeaf(false).openFile(file);",
            "return JSON.stringify({ok:true});",
            "})()",
        ].join(""),
        env
    );
    await waitForLocalDatabaseEntry(cliBinary, env, notePath);
}

async function createSoftDeletion(cliBinary: string, env: NodeJS.ProcessEnv): Promise<SoftDeletionState> {
    return await evalObsidianJson<SoftDeletionState>(
        cliBinary,
        [
            "(async()=>{",
            `const path=${JSON.stringify(notePath)};`,
            `const expectedContent=${JSON.stringify(noteContent)};`,
            "const timeoutMs=30000;",
            "const core=app.plugins.plugins['obsidian-livesync'].core;",
            "const file=app.vault.getAbstractFileByPath(path);",
            "if(!file) throw new Error(`Recovery fixture is missing from the Vault: ${path}`);",
            "const id=await core.services.path.path2id(path);",
            "await app.vault.delete(file);",
            "const deadline=Date.now()+timeoutMs;",
            "const sleep=(ms)=>new Promise((resolve)=>setTimeout(resolve,ms));",
            "while(Date.now()<deadline){",
            "  await core.services.fileProcessing.commitPendingFileEvents();",
            "  const raw=await core.localDatabase.getRaw(id,{revs_info:true}).catch(()=>false);",
            "  if(raw?.deleted&&!app.vault.getAbstractFileByPath(path)){",
            "    const loaded=await core.localDatabase.getDBEntry(path,{rev:raw._rev},false,true,true);",
            "    const loadedContent=loaded===false?'':Array.isArray(loaded.data)?loaded.data.join(''):loaded.data;",
            "    const children=Array.isArray(raw.children)?raw.children:[];",
            "    const chunkRows=children.length===0?{rows:[]}:await core.localDatabase.allDocsRaw({keys:children,include_docs:true});",
            "    const availableChunks=chunkRows.rows.filter((row)=>row.doc&&!row.value?.deleted).length;",
            "    return JSON.stringify({",
            "      id,",
            "      revision:raw._rev,",
            "      revisionCount:(raw._revs_info||[]).filter((entry)=>entry?.status==='available').length,",
            "      chunkReferences:children.length,",
            "      availableChunks,",
            "      contentReadable:loadedContent===expectedContent,",
            "      storageExists:!!app.vault.getAbstractFileByPath(path),",
            "    });",
            "  }",
            "  await sleep(250);",
            "}",
            "throw new Error(`Timed out waiting for a readable soft deletion: ${path}`);",
            "})()",
        ].join(""),
        env
    );
}

async function openHistoryPicker(cliBinary: string, env: NodeJS.ProcessEnv): Promise<void> {
    await evalObsidianJson<unknown>(
        cliBinary,
        [
            "(async()=>{",
            "document.querySelectorAll('.modal-close-button').forEach((button)=>button.click());",
            "await new Promise((resolve)=>setTimeout(resolve,300));",
            "await app.commands.executeCommandById('obsidian-livesync:livesync-filehistory');",
            "await new Promise((resolve)=>setTimeout(resolve,500));",
            "return JSON.stringify({opened:!!document.querySelector('.prompt-input')});",
            "})()",
        ].join(""),
        env
    );
}

async function waitForVaultRestore(cliBinary: string, env: NodeJS.ProcessEnv): Promise<VaultRestoreState> {
    return await evalObsidianJson<VaultRestoreState>(
        cliBinary,
        [
            "(async()=>{",
            `const path=${JSON.stringify(notePath)};`,
            `const expectedContent=${JSON.stringify(noteContent)};`,
            "const timeoutMs=30000;",
            "const core=app.plugins.plugins['obsidian-livesync'].core;",
            "const id=await core.services.path.path2id(path);",
            "const deadline=Date.now()+timeoutMs;",
            "const sleep=(ms)=>new Promise((resolve)=>setTimeout(resolve,ms));",
            "while(Date.now()<deadline){",
            "  await core.services.fileProcessing.commitPendingFileEvents();",
            "  const file=app.vault.getAbstractFileByPath(path);",
            "  const raw=await core.localDatabase.getRaw(id,{revs_info:true}).catch(()=>false);",
            "  const content=file?await app.vault.read(file):'';",
            "  if(file&&raw&&!raw.deleted&&!raw._deleted&&content===expectedContent){",
            "    return JSON.stringify({",
            "      revision:raw._rev,",
            "      revisionCount:(raw._revs_info||[]).filter((entry)=>entry?.status==='available').length,",
            "      deleted:false,",
            "      storageExists:true,",
            "      contentMatches:true,",
            "    });",
            "  }",
            "  await sleep(250);",
            "}",
            "const file=app.vault.getAbstractFileByPath(path);",
            "const raw=await core.localDatabase.getRaw(id,{revs_info:true}).catch(()=>false);",
            "const content=file?await app.vault.read(file):'';",
            "throw new Error(`Timed out waiting for History to create and reflect a non-deleted successor revision: ${JSON.stringify({storageExists:!!file,deleted:!!(raw&&((raw.deleted||raw._deleted))),contentMatches:content===expectedContent,revision:raw&&raw._rev})}`);",
            "})()",
        ].join(""),
        env
    );
}

async function openActiveFileHistory(cliBinary: string, env: NodeJS.ProcessEnv): Promise<void> {
    await evalObsidianJson<unknown>(
        cliBinary,
        [
            "(async()=>{",
            `const path=${JSON.stringify(notePath)};`,
            "document.querySelectorAll('.modal-close-button').forEach((button)=>button.click());",
            "const file=app.vault.getAbstractFileByPath(path);",
            "if(!file) throw new Error(`Restored file is missing before reopening history: ${path}`);",
            "await app.workspace.getLeaf(false).openFile(file);",
            "await new Promise((resolve)=>setTimeout(resolve,300));",
            "await app.commands.executeCommandById('obsidian-livesync:livesync-history');",
            "await new Promise((resolve)=>setTimeout(resolve,500));",
            "return JSON.stringify({opened:!!document.querySelector('.modal-container .modal-title')});",
            "})()",
        ].join(""),
        env
    );
}

async function checkHistoryFooter(page: Page) {
    const row = page.locator(".livesync-document-history .history-actions");
    const copy = row.getByRole("button", { name: "Copy to clipboard", exact: true });
    const more = row.getByRole("button", { name: "More actions for " + notePath });
    await copy.waitFor();
    assertEqual(await more.innerText(), "…", "History did not show the text menu button.");
    assertEqual(await row.getByRole("button").count(), 2, "History should have two footer buttons.");
    const [left, right, container] = await Promise.all([copy.boundingBox(), more.boundingBox(), row.boundingBox()]);
    if (!left || !right || !container) throw new Error("Missing History footer.");
    assertTrue(Math.abs(left.y - right.y) < 1 && left.x + left.width < right.x, "History buttons did not share a row.");
    assertEqual(right.width, 44, "The History menu button changed width.");
    assertTrue(left.width >= container.width - right.width - 12, "Copy did not fill the remaining space.");
}

async function openHistoryActions(page: Page) {
    await page.getByRole("button", { name: "More actions for " + notePath }).click();
    const items = page.locator(".menu-item:visible");
    await items.filter({ hasText: "Save revision copy" }).waitFor();
    assertEqual(await items.filter({ hasText: /discard|clipboard/i }).count(), 0, "Unexpected History menu item.");
    return items;
}

async function openCopyPrompt(page: Page, suggestion: string) {
    await page.locator(".menu-item:visible").filter({ hasText: "Save revision copy" }).click();
    const prompt = page.locator(".modal").filter({ hasText: "Save revision copy" });
    const input = prompt.locator('input[type="text"]');
    await input.waitFor();
    assertTrue(await page.locator(".livesync-document-history").isVisible(), "The filename prompt closed History.");
    await prompt.getByText("Filename (.md will be added)", { exact: true }).waitFor();
    assertEqual(
        (await input.inputValue()) + ".md",
        suggestion,
        "Only the name before the extension should be editable."
    );
    const proposed = prompt.getByText(suggestion, { exact: false });
    await proposed.waitFor();
    assertTrue(await proposed.evaluate((el) => el.scrollWidth <= el.clientWidth), "The suggested name was clipped.");
    return input;
}

/** Exercise a real divergent tree in the disposable Vault, including its retained deletion. */
async function exerciseConflictHistory(cli: string, session: ObsidianLiveSyncSession, screenshotDir: string) {
    const path = JSON.stringify(notePath);
    const evaluate = <T>(body: string) =>
        evalObsidianJson<T>(
            cli,
            `(async()=>{
        const core=app.plugins.plugins["obsidian-livesync"].core;
        const db=core.localDatabase, path=${path}, id=await core.services.path.path2id(path);
        ${body}
    })()`,
            session.cliEnv
        );
    const tree = await evaluate<{ winner: string; head: string; deletion: string; extra: string }>(`
        const current=await db.getRaw(id,{revs_info:true});
        const base=current._revs_info.at(-1).rev;
        const raw=await db.getRaw(id);
        const put=async(parent, delta) => (await db.putRaw({...raw,...delta,_rev:parent}, {force:true})).rev;
        const next=await put(raw._rev, {mtime:raw.mtime+1});
        const winner=await put(next, {mtime:raw.mtime+2});
        const body=new Blob(["History conflict content"],{type:"text/plain"});
        const child=await core.databaseFileAccess.storeWithBaseRevision({
            name:path.split("/").pop(), path, stat:{type:"file",size:body.size,ctime:raw.ctime,mtime:raw.mtime+3}, body
        },base,true);
        if(!child) throw new Error("Could not store conflict fixture");
        const branch=await db.getRaw(id,{rev:child});
        const deletion=(await db.putRaw({...branch,_rev:child,mtime:raw.mtime+4,deleted:true})).rev;
        const head=(await db.putRaw({...branch,_rev:deletion,deleted:false,mtime:raw.mtime+5})).rev;
        const extra=await put(base,{deleted:true,mtime:raw.mtime+6});
        return JSON.stringify({winner,head,deletion,extra});
    `);
    // Opening a conflicted note can also present the ordinary resolution dialogue.
    // Defer that independent workflow while interacting with History.
    const withHistoryPage = (run: (page: Page) => Promise<void>) =>
        withObsidianPage(session.remoteDebuggingPort, async (page) => {
            const defer = page.locator(".modal-container").last().getByRole("button", { name: "Not now", exact: true });
            await page.addLocatorHandler(defer, () => defer.click());
            await run(page);
        });
    await setObsidianMobileTestMode(session.remoteDebuggingPort, true, 15000);
    const suggestion = suggestedName(tree.head);
    const copyStem = "Edited revision copy.v2";
    const copyName = copyStem + ".md";
    await openActiveFileHistory(cli, session.cliEnv);
    await withHistoryPage(async (page) => {
        const modal = page.locator(".modal").filter({ has: page.getByRole("combobox", { name: "History branch" }) });
        const selector = modal.getByRole("combobox");
        await selector.waitFor();
        assertEqual(await selector.locator("option").count(), 3, "Expected the winner and two conflicts.");
        await selector.selectOption(tree.head);
        await modal.getByText("History conflict content", { exact: true }).waitFor();
        const content = modal.locator(".livesync-document-history");
        for (const width of [360, mobileViewport.width]) {
            await page.setViewportSize({ width, height: mobileViewport.height });
            assertTrue(
                await content.evaluate((el) => el.scrollWidth <= el.clientWidth),
                `History overflowed at ${width}px.`
            );
            await checkHistoryFooter(page);
        }
        await captureStep(page, screenshotDir, "05-selected-conflict-branch");
        await modal.locator('button[title="Older revision"]').click();
        await modal.getByText("(At this revision, the file has been deleted)", { exact: false }).waitFor();
        const items = await openHistoryActions(page);
        await items.filter({ hasText: "Restore retained content" }).waitFor();
        assertEqual(
            await items.filter({ hasText: /deletion|apply this revision/i }).count(),
            0,
            "Mobile History offered to apply a historical deletion."
        );
        await captureStep(page, screenshotDir, "07-mobile-historical-deletion");
        await page.keyboard.press("Escape");
        await modal.locator('button[title="Newer revision"]').click();
        await modal
            .getByText("(At this revision, the file has been deleted)", { exact: false })
            .waitFor({ state: "hidden" });
        const actions = await openHistoryActions(page);
        assertEqual(await actions.count(), 2, "Unexpected actions for a live revision.");
        await captureStep(page, screenshotDir, "06-mobile-revision-actions");
        const input = await openCopyPrompt(page, suggestion);
        await captureStep(page, screenshotDir, "06a-mobile-filename");
        await input.fill(copyStem);
        await input.press("Enter");
        await input.waitFor({ state: "hidden" });
        await modal.waitFor({ state: "hidden", timeout: 5000 });
    });
    await setObsidianMobileTestMode(session.remoteDebuggingPort, false, 15000);
    const copyPath = "E2E/" + copyName;
    const copyEntry = await waitForLocalDatabaseEntry(cli, session.cliEnv, copyPath);
    assertEqual(copyEntry.path, copyPath, "LiveSync did not index the revision copy at its own Vault path.");
    await openActiveFileHistory(cli, session.cliEnv);
    await withHistoryPage(async (page) => {
        const selector = page.getByRole("combobox", { name: "History branch" });
        const modal = page.locator(".modal").filter({ has: selector });
        await modal.getByText(contentMarker, { exact: false }).waitFor();
        const recovery = page.getByText("Choose ‘Copy to clipboard’, then paste the text into a new note.", {
            exact: false,
        });
        await openHistoryActions(page);
        const blank = await openCopyPrompt(page, suggestedName(tree.winner));
        await blank.fill("");
        await page.getByRole("button", { name: "OK", exact: true }).click();
        await blank.waitFor({ state: "hidden" });
        await modal.locator("button.history-copy:enabled").waitFor();
        assertEqual(await selector.inputValue(), tree.winner, "An empty name changed the selected revision.");
        assertEqual(await recovery.count(), 0, "An empty name showed a failure notice.");

        // The winner has different bytes. Saving it under the mobile copy's name must leave that copy intact.
        await openHistoryActions(page);
        const duplicate = await openCopyPrompt(page, suggestedName(tree.winner));
        await duplicate.fill(copyStem);
        await duplicate.press("Enter");
        await duplicate.waitFor({ state: "hidden" });
        await recovery.first().waitFor();
        assertTrue(await modal.isVisible(), "A failed save closed History.");
        await selector.selectOption(tree.head);
        await modal.getByText("History conflict content", { exact: true }).waitFor();
        await checkHistoryFooter(page);
        await captureStep(page, screenshotDir, "06b-desktop-revision");

        // Change the filter while the prompt is open. The final name must be checked on OK.
        await recovery.first().waitFor({ state: "hidden" });
        await openHistoryActions(page);
        const excluded = await openCopyPrompt(page, suggestion);
        await excluded.fill("Excluded copy");
        await evaluate<boolean>(`
            core.services.setting.currentSettings().syncIgnoreRegEx = "^E2E/Excluded copy[.]md$";
            return JSON.stringify(true);
        `);
        await page.getByRole("button", { name: "OK", exact: true }).click();
        await excluded.waitFor({ state: "hidden" });
        await recovery.first().waitFor();
        assertEqual(await selector.inputValue(), tree.head, "A rejected name changed the selected revision.");
        assertEqual(
            await evaluate<boolean>(`return JSON.stringify(await app.vault.adapter.exists("E2E/Excluded copy.md"));`),
            false,
            "History created a copy excluded by the sync settings."
        );
        await captureStep(page, screenshotDir, "06e-excluded-copy", true);
        await modal.getByRole("button", { name: "Copy to clipboard" }).click();
        await page.waitForFunction(async () => (await navigator.clipboard.readText()) === "History conflict content");
        const items = await openHistoryActions(page);
        assertEqual(
            await items.filter({ hasText: "Restore this content" }).count(),
            0,
            "Historical restore must be hidden for a live, non-deleted conflict."
        );
        await captureStep(page, screenshotDir, "06c-desktop-revision-actions");
        const input = await openCopyPrompt(page, suggestion);
        await captureStep(page, screenshotDir, "06d-desktop-filename");
        await input.press("Escape");
        await input.waitFor({ state: "hidden" });
        assertEqual(await selector.inputValue(), tree.head, "Escape changed the selected revision.");
        await openHistoryActions(page);
        const cancelled = await openCopyPrompt(page, suggestion);
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        await cancelled.waitFor({ state: "hidden" });
        assertEqual(await selector.inputValue(), tree.head, "Cancel changed the selected revision.");
        assertEqual(
            await evaluate<boolean>(
                `return JSON.stringify(await app.vault.adapter.exists("E2E/"+${JSON.stringify(suggestion)}));`
            ),
            false,
            "Dismissing the prompt created a copy."
        );
        await openHistoryActions(page);
        const defaultName = await openCopyPrompt(page, suggestion);
        await page.getByRole("button", { name: "OK", exact: true }).click();
        await defaultName.waitFor({ state: "hidden" });
        await modal.waitFor({ state: "hidden", timeout: 5000 });
        await openActiveFileHistory(cli, session.cliEnv);
        await selector.selectOption(tree.head);
        await modal.getByText("History conflict content", { exact: true }).waitFor();
        const reopened = await openHistoryActions(page);
        await reopened.filter({ hasText: "Apply this revision to Vault" }).click();
        await page.getByRole("button", { name: "Yes", exact: true }).click();
        await modal.waitFor({ state: "hidden" });
    });
    const applied = await evaluate<{ text: string; copy: string; provenance: boolean; winner: string }>(`
        const copy=await app.vault.adapter.read("E2E/"+${JSON.stringify(copyName)});
        const originalNameCopy=await app.vault.adapter.read("E2E/"+${JSON.stringify(suggestion)});
        if(copy!==originalNameCopy) throw new Error("Default and edited filenames produced different content");
        const record=await core.services.keyValueDB.openSimpleStore("file-reflection-provenance-v1").get(path);
        const provenance=record?.revision===${JSON.stringify(tree.head)};
        return JSON.stringify({text:await app.vault.adapter.read(path),copy,provenance,winner:(await db.getRaw(id))._rev});
    `);
    assertEqual(applied.copy, "History conflict content", "The revision copy was incorrect or overwritten.");
    assertEqual(applied.text, applied.copy, "Live selection and exported content diverged.");
    assertEqual(applied.provenance, true, "Live conflict provenance was not recorded.");
    assertEqual(applied.winner, tree.winner, "Applying a live conflict created an unexpected revision.");

    await openActiveFileHistory(cli, session.cliEnv);
    await withHistoryPage(async (page) => {
        await page.getByRole("combobox", { name: "History branch" }).selectOption(tree.extra);
        await page.getByText("(At this revision, the file has been deleted)", { exact: false }).waitFor();
        const items = await openHistoryActions(page);
        await items.filter({ hasText: "Apply logical deletion to Vault" }).click();
        await page.getByRole("button", { name: "Yes", exact: true }).click();
        await page.getByRole("combobox", { name: "History branch" }).waitFor({ state: "hidden" });
    });
    const liveDeletion = await evaluate<{ winner: string; conflicts: string[]; exists: boolean; recorded: boolean }>(`
        await core.services.fileProcessing.commitPendingFileEvents();
        const raw=await db.getRaw(id,{conflicts:true});
        const store=core.services.keyValueDB.openSimpleStore("file-reflection-provenance-v1");
        const result={winner:raw._rev,conflicts:raw._conflicts,exists:await app.vault.adapter.exists(path),recorded:!!await store.get(path)};
        if(!await core.fileHandler.dbToStorageWithSpecificRev(path,${JSON.stringify(tree.head)},true)) throw new Error("Could not reapply the live conflict for the next check");
        return JSON.stringify(result);
    `);
    assertEqual(liveDeletion.exists, false, "The selected live deletion left the file present.");
    assertEqual(liveDeletion.recorded, false, "The selected live deletion left stale provenance.");
    assertEqual(liveDeletion.winner, tree.winner, "Applying a live deletion changed the winner.");
    assertEqual(
        liveDeletion.conflicts.sort().join(","),
        [tree.head, tree.extra].sort().join(","),
        "Applying a live deletion changed its conflict branches."
    );

    await openActiveFileHistory(cli, session.cliEnv);
    await withHistoryPage(async (page) => {
        const selector = page.getByRole("combobox", { name: "History branch" });
        const modal = page.locator(".modal").filter({ has: selector });
        await selector.selectOption(tree.extra);
        // A dialogue left open must still receive the weakly registered database notification.
        const cdp = await page.context().newCDPSession(page);
        try {
            await cdp.send("HeapProfiler.collectGarbage");
        } finally {
            await cdp.detach();
        }
        const notice = modal.getByText(/New history data is available/);
        assertEqual(await notice.isVisible(), false, "History already displayed a change before the fixture write.");
        // A tombstoned sibling changes this document without changing its winner or visible conflicts.
        const after = await evaluate<{ winner: string; conflicts: string[] }>(`
            const current=await db.getRaw(id,{revs_info:true});
            await db.putRaw({_id:id,_rev:current._revs_info.at(-1).rev,_deleted:true},{force:true});
            const latest=await db.getRaw(id,{conflicts:true});
            return JSON.stringify({winner:latest._rev,conflicts:latest._conflicts});
        `);
        assertEqual(after.winner, tree.winner, "The fixture unexpectedly advanced the winner.");
        assertEqual(
            after.conflicts.sort().join(","),
            [tree.head, tree.extra].sort().join(","),
            "The fixture changed the visible conflicts."
        );
        await notice.waitFor();
        assertEqual(await selector.inputValue(), tree.extra, "The history change moved the selection.");
        const resolved = await evaluate<boolean>(
            `return JSON.stringify(await core.fileHandler.deleteRevisionFromDB(path,${JSON.stringify(tree.extra)}));`
        );
        assertEqual(resolved, true, "Fixture could not resolve the selected conflict.");
        assertEqual(await selector.inputValue(), tree.extra, "External conflict resolution changed the displayed version.");
        await page.keyboard.press("Escape");
        await modal.waitFor({ state: "hidden" });
    });
    await openActiveFileHistory(cli, session.cliEnv);
    await withHistoryPage(async (page) => {
        const selector = page.getByRole("combobox", { name: "History branch" });
        const modal = page.locator(".modal").filter({ has: selector });
        assertEqual(await selector.locator(`option[value="${tree.extra}"]`).count(), 0, "Discarded conflict still present.");
        await selector.selectOption(tree.head);
        await modal.getByText("History conflict content", { exact: true }).waitFor();
        await modal.locator('button[title="Older revision"]').click();
        await modal.getByText("(At this revision, the file has been deleted)", { exact: false }).waitFor();
        const items = await openHistoryActions(page);
        const restore = items.filter({ hasText: "Restore retained content" });
        await restore.waitFor();
        assertEqual(
            await restore.evaluate((item) => item.classList.contains("is-disabled")),
            false,
            "The historical deletion lost its retained content."
        );
        assertEqual(
            await items.filter({ hasText: /deletion|apply this revision/i }).count(),
            0,
            "History offered to apply a historical deletion."
        );
        await captureStep(page, screenshotDir, "08-historical-deletion");
        const pending = await openCopyPrompt(page, suggestedName(tree.deletion));
        await pending.fill("Cancelled copy");
        // Simulate the host closing History while the filename prompt owns focus.
        await modal.locator(".modal-close-button").evaluate((button: HTMLElement) => button.click());
        await pending.waitFor({ state: "hidden", timeout: 5000 });
        await modal.waitFor({ state: "hidden" });
    });
    const previewed = await evaluate<{ winner: string; text: string; provenance: string; conflicts: string[] }>(`
        if(await app.vault.adapter.exists("E2E/Cancelled copy.md")) throw new Error("Closing History saved a copy");
        await core.services.fileProcessing.commitPendingFileEvents();
        const doc=await db.getRaw(id,{conflicts:true});
        const store=core.services.keyValueDB.openSimpleStore("file-reflection-provenance-v1");
        return JSON.stringify({winner:doc._rev,text:await app.vault.adapter.read(path),
            provenance:(await store.get(path))?.revision,conflicts:doc._conflicts||[]});
    `);
    assertEqual(previewed.winner, tree.winner, "Previewing a deletion changed the winner.");
    assertEqual(previewed.text, applied.text, "Previewing a deletion changed the Vault file.");
    assertEqual(previewed.provenance, tree.head, "Previewing a deletion changed the Vault provenance.");
    assertEqual(previewed.conflicts.join(","), tree.head, "Previewing a deletion changed the remaining conflict.");
    // Resolve the final conflict externally while its contents are on screen.
    await openHistoryPicker(cli, session.cliEnv);
    await withHistoryPage(async (page) => {
        const prompt = page.locator(".prompt").last();
        await prompt.locator(".prompt-input").fill(notePath);
        await prompt.locator(".suggestion-item").filter({ hasText: notePath }).first().click();
        const selector = page.getByRole("combobox", { name: "History branch" });
        const modal = page.locator(".modal").filter({ has: selector });
        await selector.selectOption(tree.head);
        const preview = modal.getByText("History conflict content", { exact: true });
        await preview.waitFor();
        const resolved = await evaluate<boolean>(
            `return JSON.stringify(await core.fileHandler.deleteRevisionFromDB(path,${JSON.stringify(tree.head)}));`
        );
        assertEqual(resolved, true, "Fixture could not resolve the conflict.");
        await modal.getByText(/New history data is available/).waitFor();
        assertEqual(await preview.isVisible(), true, "Resolving the last conflict closed the preview.");
        assertEqual(await selector.inputValue(), tree.head, "The displayed revision changed.");
        const survivor = await evaluate<string>(`return JSON.stringify((await db.getRaw(id))._rev);`);
        assertEqual(survivor, tree.winner, "Resolving the conflict changed the surviving history.");
        await page.keyboard.press("Escape");
        await modal.waitFor({ state: "hidden" });
    });
    // Give both new branches a shared deletion with retained text. Neither leaf has
    // that text, and the Vault has no recorded editing ancestry.
    const branches = await evaluate<{ local: string; remote: string }>(`
        const retained=await db.getRaw(id,{rev:${JSON.stringify(tree.deletion)}});
        const parent=await db.putRaw({...retained,_rev:${JSON.stringify(tree.winner)}});
        const store=async text=>{
            const body=new Blob([text],{type:"text/plain"});
            return core.databaseFileAccess.storeWithBaseRevision({
                name:path.split("/").pop(),path,body,stat:{type:"file",size:body.size,ctime:retained.ctime,mtime:Date.now()}
            },parent.rev,true);
        };
        const local=await store("Local branch");
        const remote=await store("Remote branch");
        if(!local||!remote||!await core.fileHandler.dbToStorageWithSpecificRev(path,local,true)) throw new Error("Could not prepare untracked storage");
        await core.services.fileProcessing.commitPendingFileEvents();
        await core.services.keyValueDB.openSimpleStore("file-reflection-provenance-v1").delete(path);
        return JSON.stringify({local,remote});
    `);

    const restoreFromBranch = async (branch: string, retained: boolean) => {
        await openHistoryPicker(cli, session.cliEnv);
        await withHistoryPage(async (page) => {
            const prompt = page.locator(".prompt").last();
            await prompt.locator(".prompt-input").fill(notePath);
            await prompt.locator(".suggestion-item").filter({ hasText: notePath }).first().click();
            const selector = page.getByRole("combobox", { name: "History branch" });
            const modal = page.locator(".modal").filter({ has: selector });
            await selector.selectOption(branch);
            await modal.getByText(retained ? "Local branch" : "Remote branch", { exact: true }).waitFor();
            if (retained) {
                await modal.locator('button[title="Older revision"]').click();
            } else {
                await modal.locator('input[type="range"]').press("Home");
            }
            await modal.getByText(retained ? "History conflict content" : contentMarker, { exact: false }).waitFor();
            const items = await openHistoryActions(page);
            await items.filter({ hasText: retained ? "Restore retained content" : "Restore this content" }).click();
            await modal.waitFor({ state: "hidden", timeout: 10000 });
        });
    };
    await restoreFromBranch(branches.local, true);
    const independent = await waitForHistoryEdit(cli, session.cliEnv, "History conflict content");
    assertTrue(/^1-/u.test(independent.revision), "Unknown content did not establish independent provenance.");
    assertEqual(
        independent.leaves.join(","),
        [branches.local, branches.remote, independent.revision].sort().join(","),
        "The independent edit changed another branch."
    );

    // Browsing another branch changes the source of the bytes, not the Vault's editing ancestry.
    await restoreFromBranch(branches.remote, false);
    const restoredBranch = await waitForHistoryEdit(cli, session.cliEnv, noteContent);
    assertEqual(restoredBranch.parent, independent.revision, "The edit did not extend the Vault's recorded revision.");
    assertEqual(
        restoredBranch.leaves.join(","),
        [branches.local, branches.remote, restoredBranch.revision].sort().join(","),
        "The edit retired an unrelated branch."
    );
    return {
        tree,
        copyName,
        applied,
        liveDeletion,
        previewed,
        independent,
        restoredBranch,
        externalResolutionKeptPreview: true,
    };
}

/** Wait for the watcher to record the actual Vault bytes and their database revision. */
async function waitForHistoryEdit(cli: string, env: NodeJS.ProcessEnv, expected: string) {
    return evalObsidianJson<{ revision: string; parent?: string; leaves: string[] }>(
        cli,
        `(async()=>{
            const core=app.plugins.plugins["obsidian-livesync"].core, db=core.localDatabase;
            const path=${JSON.stringify(notePath)}, id=await core.services.path.path2id(path);
            const expected=${JSON.stringify(expected)};
            const records=core.services.keyValueDB.openSimpleStore("file-reflection-provenance-v1");
            const deadline=Date.now()+30000;
            do {
                await core.services.fileProcessing.commitPendingFileEvents();
                const record=await records.get(path);
                if(record && await app.vault.adapter.read(path)===expected){
                    const rev=record.revision;
                    const entry=await db.getDBEntry(path,{rev},false,false,true);
                    if(entry && !entry.deleted && entry.data.join("")===expected){
                        const doc=await db.getRaw(id,{rev,revs_info:true});
                        const latest=await db.getRaw(id,{conflicts:true});
                        const leaves=[latest._rev,...(latest._conflicts||[])].sort();
                        return JSON.stringify({revision:rev,parent:doc._revs_info[1]?.rev,leaves});
                    }
                }
                await new Promise(resolve=>setTimeout(resolve,100));
            } while(Date.now()<deadline);
            throw new Error("The Vault and its recorded revision did not reach the selected content");
        })()`,
        env
    );
}

async function captureStep(page: Page, screenshotDir: string, step: string, showNotices = false): Promise<string> {
    await mkdir(screenshotDir, { recursive: true });
    const path = join(screenshotDir, `${step}.png`);
    await page.screenshot({
        path,
        fullPage: true,
        animations: "disabled",
        // Keep startup notices out of the capture without dismissing them in the running Vault.
        style: showNotices ? undefined : ".notice-container { visibility: hidden !important; }",
    });
    console.log(`Screenshot: ${path}`);
    return path;
}

async function main(): Promise<void> {
    const binary = requireObsidianBinary();
    const cli = discoverObsidianCli();
    if (!cli.binary) throw new Error(`Could not find obsidian-cli. Checked paths: ${cli.checked.join(", ")}`);

    const vault = await createTemporaryVault();
    let session: ObsidianLiveSyncSession | undefined;
    const screenshotDir =
        process.env.E2E_OBSIDIAN_HISTORY_RESTORE_SCREENSHOT_DIR ??
        join(process.env.E2E_OBSIDIAN_DIAGNOSTICS_DIR ?? "/tmp/obsidian-livesync-e2e", "document-history-restore");
    const reportPath =
        process.env.E2E_OBSIDIAN_HISTORY_RESTORE_REPORT ?? join(screenshotDir, "document-history-restore.json");

    try {
        console.log(`Using Obsidian executable: ${binary}`);
        console.log(`Temporary vault: ${vault.path}`);

        session = await startObsidianLiveSyncSession({
            binary,
            cliBinary: cli.binary,
            vault,
            startupGraceMs: Number(process.env.E2E_OBSIDIAN_STARTUP_GRACE_MS ?? 1000),
            pluginData: {
                doctorProcessedVersion: DoctorRegulation.version,
                isConfigured: false,
                liveSync: false,
                remoteType: "",
                couchDB_URI: "",
                couchDB_DBNAME: "",
                couchDB_USER: "",
                couchDB_PASSWORD: "",
                remoteConfigurations: {},
                activeConfigurationId: "",
                notifyThresholdOfRemoteStorageSize: -1,
                periodicReplication: false,
                syncAfterMerge: false,
                syncOnEditorSave: false,
                syncOnFileOpen: false,
                syncOnSave: false,
                syncOnStart: false,
                deleteMetadataOfDeletedFiles: false,
            },
            localStorageEntries: createE2eObsidianDeviceLocalState(vault.name),
        });
        await initialiseTemporaryDatabase(cli.binary, session.cliEnv, vault.name);
        await waitForLiveSyncCoreReady(cli.binary, session.cliEnv);
        await dismissWelcomeWizard(session.remoteDebuggingPort);

        await createNote(cli.binary, session.cliEnv);
        const deletion = await createSoftDeletion(cli.binary, session.cliEnv);
        assertEqual(deletion.storageExists, false, "The deletion fixture still existed in the Vault.");
        assertTrue(deletion.chunkReferences > 0, "The deleted document did not retain chunk references.");
        assertEqual(
            deletion.availableChunks,
            deletion.chunkReferences,
            "Not all chunks referenced by the deleted document remained available."
        );
        assertEqual(
            deletion.contentReadable,
            true,
            "The soft-deleted revision could not be reconstructed from chunks."
        );

        await openHistoryPicker(cli.binary, session.cliEnv);

        const screenshots = await withObsidianPage(session.remoteDebuggingPort, async (page) => {
            const screenshotPaths: string[] = [];
            const prompt = page.locator(".prompt");
            await prompt.waitFor({ state: "visible", timeout: 10000 });
            const promptInput = prompt.locator(".prompt-input");
            assertEqual(
                await promptInput.getAttribute("placeholder"),
                "File to view History",
                "Unexpected history picker placeholder."
            );
            await promptInput.fill(notePath);
            const suggestion = prompt.locator(".suggestion-item").filter({ hasText: notePath }).first();
            await suggestion.waitFor({ state: "visible", timeout: 10000 });
            screenshotPaths.push(await captureStep(page, screenshotDir, "01-soft-deleted-file-picker"));

            await suggestion.click();
            const modal = page.locator(".modal-container").filter({ hasText: "Document History" });
            await modal.waitFor({ state: "visible", timeout: 10000 });
            await modal.getByText("(At this revision, the file has been deleted)", { exact: false }).waitFor({
                state: "visible",
                timeout: 10000,
            });
            await modal.getByText(contentMarker, { exact: false }).waitFor({ state: "visible", timeout: 10000 });
            await checkHistoryFooter(page);
            screenshotPaths.push(await captureStep(page, screenshotDir, "02-readable-deleted-revision"));
            const items = await openHistoryActions(page);
            await items.filter({ hasText: "Apply logical deletion to Vault" }).waitFor();
            screenshotPaths.push(await captureStep(page, screenshotDir, "02a-current-deletion-actions"));
            await items.filter({ hasText: "Restore retained content" }).click();
            await modal.waitFor({ state: "hidden", timeout: 10000 });
            return screenshotPaths;
        });

        const restored = await waitForVaultRestore(cli.binary, session.cliEnv);
        assertEqual(restored.storageExists, true, "Document History did not restore the Vault file.");
        assertEqual(restored.contentMatches, true, "The restored Vault file did not match the deleted revision.");
        assertEqual(restored.deleted, false, "Document History did not produce a non-deleted database revision.");
        assertTrue(
            restored.revision !== deletion.revision,
            "Document History did not create a successor database revision."
        );
        assertEqual(
            restored.revisionCount,
            deletion.revisionCount + 1,
            "Document History did not add exactly one non-deleted successor revision."
        );

        screenshots.push(
            await withObsidianPage(session.remoteDebuggingPort, async (page) => {
                await page
                    .getByText(contentMarker, { exact: false })
                    .first()
                    .waitFor({ state: "visible", timeout: 10000 });
                return await captureStep(page, screenshotDir, "03-non-deleted-successor-after-history-restore");
            })
        );

        await openActiveFileHistory(cli.binary, session.cliEnv);
        screenshots.push(
            await withObsidianPage(session.remoteDebuggingPort, async (page) => {
                const modal = page.locator(".modal-container").filter({ hasText: "Document History" });
                await modal.waitFor({ state: "visible", timeout: 10000 });
                await modal.getByText(contentMarker, { exact: false }).waitFor({ state: "visible", timeout: 10000 });
                assertEqual(
                    await modal.getByText("(At this revision, the file has been deleted)", { exact: false }).count(),
                    0,
                    "The non-deleted successor revision was still displayed as deleted."
                );
                assertEqual(
                    (await modal.locator(".history-rev-indicator").innerText()).trim(),
                    "Rev 3/3",
                    "Document History did not open at the new non-deleted successor revision."
                );
                const screenshot = await captureStep(page, screenshotDir, "04-restored-revision-in-history");
                await modal.locator(".modal-close-button").click();
                return screenshot;
            })
        );

        await evalObsidianJson(
            cli.binary,
            "JSON.stringify(app.commands.executeCommandById('obsidian-livesync:livesync-global-history'))",
            session.cliEnv
        );
        await withObsidianPage(session.remoteDebuggingPort, async (page) => {
            // The table clips the full revision link to a three-em preview.
            await page.locator(".globalhistory .rev").filter({ hasText: deletion.revision }).click({ timeout: 10000 });
            const modal = page.locator(".livesync-document-history");
            await modal.getByText("(At this revision, the file has been deleted)", { exact: false }).waitFor();
            assertEqual(
                (await modal.locator(".history-rev-indicator").innerText()).trim(),
                "Rev 2/3",
                "Vault history did not open the selected revision."
            );
            await openHistoryActions(page);
            const input = await openCopyPrompt(page, suggestedName(deletion.revision));
            await input.fill("Vault history copy");
            await input.press("Enter");
            await modal.waitFor({ state: "hidden", timeout: 5000 });
            assertTrue(await page.locator(".globalhistory").isVisible(), "Saving a copy closed Vault history.");
            screenshots.push(await captureStep(page, screenshotDir, "04a-vault-history-after-copy"));
        });

        const branchHistory = await exerciseConflictHistory(cli.binary, session, screenshotDir);
        await session.app.stop();
        session = undefined;
        session = await startObsidianLiveSyncSession({ binary, cliBinary: cli.binary, vault });
        await waitForLiveSyncCoreReady(cli.binary, session.cliEnv);
        const afterRestart = await waitForHistoryEdit(cli.binary, session.cliEnv, noteContent);
        assertEqual(
            JSON.stringify(afterRestart),
            JSON.stringify(branchHistory.restoredBranch),
            "Restart changed the restored file, ancestry or leaves."
        );

        await mkdir(screenshotDir, { recursive: true });
        await writeFile(
            reportPath,
            `${JSON.stringify({ notePath, deletion, restored, branchHistory, afterRestart, screenshots }, null, 2)}\n`,
            "utf-8"
        );
        console.log("Document History soft-deletion restoration E2E passed.");
        console.log(`Report: ${reportPath}`);
        console.log(`Screenshots: ${screenshotDir}`);
    } finally {
        if (session) await session.app.stop();
        await vault.dispose();
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exit(1);
});
