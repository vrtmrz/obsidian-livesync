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
    const copyName = "document-history-soft-deleted.rev-" + tree.head + ".md";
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
        }
        // Dismiss startup notices as a user can before reading the preview.
        await page.locator(".notice").evaluateAll((notices) => {
            for (const notice of notices) (notice as HTMLElement).click();
        });
        await page.locator(".notice:visible").first().waitFor({ state: "hidden" });
        await captureStep(page, screenshotDir, "05-selected-conflict-branch");
        const more = modal.getByRole("button", { name: "More actions for " + notePath });
        assertEqual(await more.innerText(), "…", "Mobile History did not show the text menu button.");
        await more.click();
        const save = page.locator(".menu-item").filter({ hasText: "Save revision copy" });
        await save.waitFor();
        assertEqual(
            await page.locator(".menu-item").filter({ hasText: /discard/i }).count(),
            0,
            "Mobile History offered branch discard."
        );
        await captureStep(page, screenshotDir, "06-mobile-revision-actions");
        await save.click();
        await modal.getByRole("button", { name: "More actions for " + notePath }).waitFor();
        await modal.locator(".modal-close-button").click();
    });
    await setObsidianMobileTestMode(session.remoteDebuggingPort, false, 15000);
    const copyPath = "E2E/" + copyName;
    const copyEntry = await waitForLocalDatabaseEntry(cli, session.cliEnv, copyPath);
    assertEqual(copyEntry.path, copyPath, "LiveSync did not index the revision copy at its own Vault path.");
    await openActiveFileHistory(cli, session.cliEnv);
    await withHistoryPage(async (page) => {
        const selector = page.getByRole("combobox", { name: "History branch" });
        const modal = page.locator(".modal").filter({ has: selector });
        await selector.selectOption(tree.head);
        await modal.getByText("History conflict content", { exact: true }).waitFor();
        assertEqual(
            await modal.getByRole("button", { name: "Restore content on the current winner" }).count(),
            0,
            "Historical restore must be hidden for a live, non-deleted conflict."
        );
        await modal.getByRole("button", { name: "Apply this revision to Vault" }).click();
        await page.getByRole("button", { name: "Yes", exact: true }).click();
        await modal.waitFor({ state: "hidden" });
    });
    const applied = await evaluate<{ text: string; copy: string; provenance: boolean; winner: string }>(`
        const copy=await app.vault.adapter.read("E2E/"+${JSON.stringify(copyName)});
        const record=await core.services.keyValueDB.openSimpleStore("file-reflection-provenance-v1").get(path);
        const provenance=record?.revision===${JSON.stringify(tree.head)};
        return JSON.stringify({text:await app.vault.adapter.read(path),copy,provenance,winner:(await db.getRaw(id))._rev});
    `);
    assertEqual(applied.copy, "History conflict content", "Exported the wrong revision.");
    assertEqual(applied.text, applied.copy, "Live selection and exported content diverged.");
    assertEqual(applied.provenance, true, "Live conflict provenance was not recorded.");
    assertEqual(applied.winner, tree.winner, "Applying a live conflict created an unexpected revision.");

    await openActiveFileHistory(cli, session.cliEnv);
    await withHistoryPage(async (page) => {
        await page.getByRole("combobox", { name: "History branch" }).selectOption(tree.extra);
        await page.getByRole("button", { name: "Apply logical deletion to Vault" }).click();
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
        assertEqual(await modal.getByRole("button", { name: /discard/i }).count(), 0, "History offered branch discard.");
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
        await modal.getByText("History conflict content", { exact: false }).waitFor();
        const deletion = modal.getByRole("button", { name: "Restore deletion on the current winner" });
        await deletion.click();
        await page.getByRole("button", { name: "Yes", exact: true }).click();
        await modal.waitFor({ state: "hidden" });
    });
    const final = await evaluate<{
        parent: string;
        retained: string;
        deleted: boolean;
        exists: boolean;
        provenance: boolean;
        conflicts: string[];
    }>(`
        await core.services.fileProcessing.commitPendingFileEvents();
        const doc=await db.getRaw(id,{revs_info:true,conflicts:true});
        const store=core.services.keyValueDB.openSimpleStore("file-reflection-provenance-v1");
        const retained=(await db.getDBEntry(path,{rev:doc._rev},false,false,true)).data.join("");
        return JSON.stringify({parent:doc._revs_info[1].rev,retained,deleted:doc.deleted,exists:await app.vault.adapter.exists(path),
            provenance:!!await store.get(path),conflicts:doc._conflicts||[]});
    `);
    assertEqual(final.parent, tree.winner, "Historical deletion used the wrong parent.");
    assertEqual(final.retained, "History conflict content", "Restored deletion retained different content.");
    assertEqual(final.deleted, true, "Historical deletion did not produce a logical deletion.");
    assertEqual(final.exists, false, "Historical deletion left the Vault file present.");
    assertEqual(final.provenance, false, "Deleted Vault file retained provenance.");
    assertEqual(final.conflicts.join(","), tree.head, "Unexpected changes to the other branches.");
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
        const survivor = await evaluate<{ parent: string }>(`
            const winner=await db.getRaw(id,{revs_info:true});
            return JSON.stringify({parent:winner._revs_info[1].rev});
        `);
        assertEqual(survivor.parent, final.parent, "Resolving the conflict changed the surviving history.");
        await page.keyboard.press("Escape");
        await modal.waitFor({ state: "hidden" });
    });
    return { tree, copyName, applied, liveDeletion, final, externalResolutionKeptPreview: true };
}

async function captureStep(page: Page, screenshotDir: string, step: string): Promise<string> {
    await mkdir(screenshotDir, { recursive: true });
    const path = join(screenshotDir, `${step}.png`);
    await page.screenshot({ path, fullPage: true, animations: "disabled" });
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
            const restoreButton = modal.getByRole("button", {
                name: "Restore retained content as a new revision",
                exact: true,
            });
            await restoreButton.waitFor({ state: "visible", timeout: 10000 });
            screenshotPaths.push(await captureStep(page, screenshotDir, "02-readable-deleted-revision"));

            await restoreButton.click();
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
            await page.keyboard.press("Escape");
        });

        const branchHistory = await exerciseConflictHistory(cli.binary, session, screenshotDir);

        await mkdir(screenshotDir, { recursive: true });
        await writeFile(
            reportPath,
            `${JSON.stringify({ notePath, deletion, restored, branchHistory, screenshots }, null, 2)}\n`,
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
