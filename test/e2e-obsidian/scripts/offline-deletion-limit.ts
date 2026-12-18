/**
 * Proves in real Obsidian that the start-up scan stops, instead of recording them, when many files were removed
 * while the application was stopped, and that a person can then record the deletions for one run.
 *
 * The Vault holds forty notes, so the limit is ten. Seventeen notes are removed from disk while Obsidian is
 * stopped. The following launches check, in order:
 *
 * 1. the start-up scan stops and the dialogue opens; pressing Enter at once, which activates the button that holds
 *    the keyboard focus, keeps Self-hosted LiveSync stopped: it is not ready, no Metadata is deleted, no note is
 *    written back, and the last-seen records stay;
 * 2. nothing is remembered: the next start stops and asks again, and a dismissed dialogue keeps the plug-in stopped;
 * 3. one more note is removed while the dialogue is open: choosing to record the deletions records nothing yet,
 *    because the scan which follows finds a missing note which the person was not shown, stops again, and the
 *    dialogue names all eighteen; choosing it again records the eighteen and nothing else, after which
 *    Self-hosted LiveSync is ready;
 * 4. five removed notes stay under the limit and are recorded at start-up without a dialogue.
 *
 * No remote service is required. Set E2E_OFFLINE_DELETION_LANGUAGE=ko to run the scenario with the Korean
 * catalogue, and E2E_OBSIDIAN_ARTIFACT_ROOT to the folder of the build under test.
 */
import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { evalObsidianJson } from "../runner/cli.ts";
import { discoverObsidianCli, requireObsidianBinary } from "../runner/environment.ts";
import {
    assertEqual,
    createE2eObsidianDeviceLocalState,
    waitForLiveSyncCoreReady,
} from "../runner/liveSyncWorkflow.ts";
import { startObsidianLiveSyncSession, type ObsidianLiveSyncSession } from "../runner/session.ts";
import { captureObsidianDialogue, waitForVisibleObsidianDialogue, withObsidianPage } from "../runner/ui.ts";
import { createTemporaryVault } from "../runner/vault.ts";

process.env.E2E_OBSIDIAN_CLI_TIMEOUT_MS ??= "30000";

// The plug-in files under test: the repository root by default, or another build to compare with.
const artifactRoot = process.env.E2E_OBSIDIAN_ARTIFACT_ROOT?.trim() || undefined;

const language = process.env.E2E_OFFLINE_DELETION_LANGUAGE ?? "";
const labels =
    language === "ko"
        ? {
              title: "이 보관함에서 없어진 파일이 많습니다",
              keep: "Self-hosted LiveSync를 멈춘 채로 두기",
              record: "이번만 삭제로 기록",
              count: (count: number) => `이 보관함에 없는 파일이 ${count}개입니다`,
              limit: (limit: number) => `삭제 한도(${limit}개)보다 많아서, 동기화를 시작하기 전에 멈췄습니다`,
              more: (count: number) => `…외 ${count}개`,
              all: (count: number) => `전체 경로 ${count}개`,
          }
        : {
              title: "Many files are missing from this Vault",
              keep: "Keep Self-hosted LiveSync stopped",
              record: "Record the deletions this once",
              count: (count: number) => `${count} files are in the local database but missing from this Vault`,
              limit: (limit: number) =>
                  `more than the ${limit} deletions which Self-hosted LiveSync records without confirmation, so it has stopped before starting synchronisation`,
              more: (count: number) => `…and ${count} more`,
              all: (count: number) => `All ${count} paths`,
          };

const noteCount = 40;
const overLimitCount = 17;
const meanwhileCount = 1;
const underLimitCount = 5;
const expectedLimit = 10;
const listedCount = 10;
const allPaths = Array.from({ length: noteCount }, (_, i) => `E2E/note-${String(i + 1).padStart(2, "0")}.md`);
const overLimitPaths = allPaths.slice(0, overLimitCount);
// Notes which are removed while the dialogue is open, as a cloud client which is still working would remove them.
const meanwhilePaths = allPaths.slice(overLimitCount, overLimitCount + meanwhileCount);
const underLimitPaths = allPaths.slice(
    overLimitCount + meanwhileCount,
    overLimitCount + meanwhileCount + underLimitCount
);
const untouchedPaths = allPaths.slice(overLimitCount + meanwhileCount + underLimitCount);
const contentOf = (path: string) => `# ${path}\n\nOffline deletion limit fixture.\n`;

type NoteState = {
    path: string;
    exists: boolean;
    hasMetadata: boolean;
    metadataDeleted: boolean;
    lastSeen: boolean;
};

function stateProbe(paths: readonly string[]): string {
    return [
        "(async()=>{",
        `const core=app.plugins.plugins['obsidian-livesync'].core;`,
        "const paths=" + JSON.stringify(paths) + ";",
        "const status=await core.kvDB.get('fileStatusMap')??{};",
        "const keys=Object.keys(status).map(key=>key.toLowerCase());",
        "const states=[];",
        "for(const path of paths){",
        "const meta=await core.localDatabase.getDBEntryMeta(path,{conflicts:true},true);",
        "states.push({path,exists:!!app.vault.getAbstractFileByPath(path),hasMetadata:!!meta,",
        "metadataDeleted:!!(meta&&meta.deleted),lastSeen:keys.includes(path.toLowerCase())});",
        "}",
        "return JSON.stringify(states);",
        "})()",
    ].join("");
}

async function readStates(cliBinary: string, env: NodeJS.ProcessEnv, paths: readonly string[]): Promise<NoteState[]> {
    return await evalObsidianJson<NoteState[]>(cliBinary, stateProbe(paths), env);
}

/** Poll until every selected note satisfies the predicate, then return the final states. */
async function waitForStates(
    cliBinary: string,
    env: NodeJS.ProcessEnv,
    paths: readonly string[],
    label: string,
    predicate: (state: NoteState) => boolean,
    timeoutMs = 30_000
): Promise<NoteState[]> {
    const deadline = Date.now() + timeoutMs;
    let states: NoteState[] = [];
    while (Date.now() < deadline) {
        states = await readStates(cliBinary, env, paths);
        if (states.every(predicate)) return states;
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const failing = states.filter((state) => !predicate(state));
    throw new Error(
        `${label}: ${failing.length} of ${paths.length} notes did not reach the expected state, for example ${JSON.stringify(failing[0])}`
    );
}

async function isReady(cliBinary: string, env: NodeJS.ProcessEnv): Promise<boolean> {
    const state = await evalObsidianJson<{ ready: boolean }>(
        cliBinary,
        `(async()=>JSON.stringify({ready:!!app.plugins.plugins['obsidian-livesync'].core.services.appLifecycle.isReady()}))()`,
        env
    );
    return state.ready;
}

/**
 * Initialise the empty database of the new test Vault, then load it as a configured Vault, so that the ordinary
 * local database identity check can run.
 */
async function initialiseTemporaryDatabase(
    cliBinary: string,
    env: NodeJS.ProcessEnv,
    vaultName: string
): Promise<void> {
    await evalObsidianJson<boolean>(
        cliBinary,
        [
            "(async()=>{",
            "const plugins=app.plugins;",
            "const core=plugins.plugins['obsidian-livesync'].core;",
            "const setting=core.services.setting;",
            `if(app.vault.getName()!==${JSON.stringify(vaultName)}||setting.currentSettings().isConfigured) throw new Error('Expected a new test Vault');`,
            "await core.rebuilder.resetLocalDatabase();",
            "if(!setting.currentSettings().localDatabaseIdentity) throw new Error('Missing test database identity');",
            "await setting.savePartialSettings({isConfigured:true});",
            "await plugins.disablePlugin('obsidian-livesync');",
            "await plugins.enablePlugin('obsidian-livesync');",
            "return JSON.stringify(true);",
            "})()",
        ].join(""),
        env
    );
}

async function removeFromDisk(vaultPath: string, paths: readonly string[]): Promise<void> {
    for (const path of paths) await rm(join(vaultPath, path));
}

/**
 * Wait for the dialogue about the stopped scan, check its content, and capture it.
 * @param missing - The paths which the dialogue is expected to count, in the order in which it lists them.
 */
async function captureDialogue(
    session: ObsidianLiveSyncSession,
    filename: string,
    missing: readonly string[]
): Promise<void> {
    let visible = "";
    let everything = "";
    const screenshot = await captureObsidianDialogue(session.remoteDebuggingPort, filename, async (page) => {
        const dialogue = await waitForVisibleObsidianDialogue(page, labels.title, 90_000);
        visible = await dialogue.innerText();
        // The list of all paths is folded, so it is in the document without being visible.
        everything = (await dialogue.textContent()) ?? "";
    });
    console.log(`Dialogue captured: ${screenshot}`);
    for (const [what, sentence] of [
        ["the number of files", labels.count(missing.length)],
        ["the limit, or that Self-hosted LiveSync has stopped", labels.limit(expectedLimit)],
        ["how many paths were left out", labels.more(missing.length - listedCount)],
        ["the folded list of all paths", labels.all(missing.length)],
        ["the choice to keep Self-hosted LiveSync stopped", labels.keep],
        ["the choice to record the deletions", labels.record],
    ]) {
        assertEqual(visible.includes(sentence), true, `The dialogue did not state ${what}: '${sentence}'.`);
    }
    const listedFirst = missing.slice(0, listedCount);
    assertEqual(
        listedFirst.every((path) => visible.includes(path)),
        true,
        "The dialogue did not show the first ten paths."
    );
    assertEqual(
        allPaths.filter((path) => everything.includes(path)).join(),
        [...missing].sort().join(),
        "The dialogue did not hold exactly the missing paths."
    );
}

/**
 * Answer the open dialogue.
 * @param answer - A button label to click, "dismiss" for Escape, or "enter" for the Enter key, which activates
 * whichever button holds the keyboard focus when the dialogue opens.
 */
async function answerDialogue(session: ObsidianLiveSyncSession, answer: string | "dismiss" | "enter"): Promise<void> {
    await withObsidianPage(session.remoteDebuggingPort, async (page) => {
        const dialogue = await waitForVisibleObsidianDialogue(page, labels.title, 30_000);
        if (answer === "dismiss") {
            await page.keyboard.press("Escape");
        } else if (answer === "enter") {
            await page.keyboard.press("Enter");
        } else {
            await dialogue.getByRole("button", { name: answer, exact: true }).click({ timeout: 10_000 });
        }
        await dialogue.waitFor({ state: "hidden", timeout: 10_000 });
    });
}

async function dialogueIsVisible(session: ObsidianLiveSyncSession): Promise<boolean> {
    return await withObsidianPage(session.remoteDebuggingPort, async (page) => {
        for (const candidate of page.context().pages()) {
            const dialogue = candidate.locator(".modal-container").filter({ hasText: labels.title }).last();
            if (await dialogue.isVisible().catch(() => false)) return true;
        }
        return false;
    });
}

async function main(): Promise<void> {
    const binary = requireObsidianBinary();
    const cli = discoverObsidianCli();
    if (!cli.binary) throw new Error("Could not find obsidian-cli. Checked: " + cli.checked.join(", "));
    const cliBinary = cli.binary;
    const vault = await createTemporaryVault("obsidian-livesync-offline-deletion-limit-");
    let session: ObsidianLiveSyncSession | undefined;
    const restart = async () => {
        session = await startObsidianLiveSyncSession({ binary, cliBinary, vault, artifactRoot });
        return session;
    };
    const stop = async () => {
        if (session) await session.app.stop();
        session = undefined;
    };
    /** Check that Self-hosted LiveSync stayed stopped and left every note as it was. */
    const expectStopped = async (label: string, missing: readonly string[]) => {
        const env = session!.cliEnv;
        // Give a start which should not happen the time to happen.
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        assertEqual(await isReady(cliBinary, env), false, `${label}: Self-hosted LiveSync became ready.`);
        const states = await readStates(cliBinary, env, allPaths);
        const gone = states.filter((state) => missing.includes(state.path));
        assertEqual(
            gone.every((state) => !state.exists && state.hasMetadata && !state.metadataDeleted && state.lastSeen),
            true,
            `${label}: a missing note was restored or recorded as deleted: ${JSON.stringify(gone.find((s) => s.exists || s.metadataDeleted || !s.lastSeen))}`
        );
        const others = states.filter((state) => !missing.includes(state.path));
        assertEqual(
            others.every((state) => state.exists && state.hasMetadata && !state.metadataDeleted),
            true,
            `${label}: a note which was not removed changed.`
        );
    };

    try {
        console.log(`Using Obsidian executable: ${binary}`);
        console.log(`Temporary vault: ${vault.path}`);
        const pluginRoot = resolve(artifactRoot ?? process.cwd());
        const pluginHash = createHash("sha256")
            .update(await readFile(resolve(pluginRoot, "main.js"), "latin1"), "latin1")
            .digest("hex");
        console.log(`Plug-in files: ${pluginRoot} (main.js ${pluginHash.slice(0, 12)})`);
        console.log(`Catalogue: ${language || "default"}`);

        session = await startObsidianLiveSyncSession({
            binary,
            cliBinary,
            vault,
            artifactRoot,
            pluginData: {
                doctorProcessedVersion: "1.0.0",
                // A configured Vault whose empty database has no saved identity is paused, so configure it below.
                isConfigured: false,
                liveSync: false,
                remoteType: "",
                couchDB_URI: "http://127.0.0.1:5984",
                couchDB_DBNAME: "offline-deletion-limit",
                notifyThresholdOfRemoteStorageSize: -1,
                periodicReplication: false,
                syncAfterMerge: false,
                syncOnEditorSave: false,
                syncOnFileOpen: false,
                syncOnSave: false,
                syncOnStart: false,
                // "def" keeps the default catalogue whatever language Obsidian itself uses.
                displayLanguage: language || "def",
            },
            localStorageEntries: createE2eObsidianDeviceLocalState(vault.name),
        });
        await initialiseTemporaryDatabase(cliBinary, session.cliEnv, vault.name);
        await waitForLiveSyncCoreReady(cliBinary, session.cliEnv);

        // Create the notes through Obsidian, so ordinary file handling stores them.
        await evalObsidianJson(
            cliBinary,
            [
                "(async()=>{",
                "const notes=" + JSON.stringify(allPaths.map((path) => [path, contentOf(path)])) + ";",
                "if(!app.vault.getAbstractFileByPath('E2E')) await app.vault.createFolder('E2E');",
                "for(const [path,content] of notes) await app.vault.create(path,content);",
                "return JSON.stringify(notes.length);",
                "})()",
            ].join(""),
            session.cliEnv
        );
        await waitForStates(cliBinary, session.cliEnv, allPaths, "Initial save", (s) => s.exists && s.hasMetadata);
        await stop();

        // A start-up scan which sees the files writes their last-seen records.
        await restart();
        await waitForLiveSyncCoreReady(cliBinary, session!.cliEnv);
        await waitForStates(cliBinary, session!.cliEnv, allPaths, "Last-seen records", (s) => s.lastSeen);
        await stop();

        // 1. Over the limit: the scan stops, the dialogue opens, and a key press at once keeps the plug-in stopped.
        await removeFromDisk(vault.path, overLimitPaths);
        await restart();
        await captureDialogue(session!, `offline-deletion-stop-${language || "en"}.png`, overLimitPaths);
        assertEqual(
            await isReady(cliBinary, session!.cliEnv),
            false,
            "Self-hosted LiveSync became ready while the dialogue was open."
        );
        // Enter activates the button which holds the keyboard focus when the dialogue opens. A stray key press
        // must not record the deletions, so that button has to be the one which keeps the plug-in stopped.
        await answerDialogue(session!, "enter");
        await expectStopped("After pressing Enter", overLimitPaths);
        console.log("1. Pressing Enter as the dialogue opened kept Self-hosted LiveSync stopped, and no note changed.");
        await stop();

        // 2. Nothing is remembered: the next start asks again. A dismissed dialogue keeps Self-hosted LiveSync stopped.
        await restart();
        await captureDialogue(session!, `offline-deletion-stop-${language || "en"}-again.png`, overLimitPaths);
        await answerDialogue(session!, "dismiss");
        await expectStopped("After dismissing", overLimitPaths);
        assertEqual(await dialogueIsVisible(session!), false, "The dialogue opened a second time in one start.");
        console.log("2. The next start asked again, and dismissing the dialogue kept Self-hosted LiveSync stopped.");
        await stop();

        // 3. One more note is removed while the dialogue is open. Choosing to record does not record it unseen.
        await restart();
        await captureDialogue(session!, `offline-deletion-stop-${language || "en"}-first.png`, overLimitPaths);
        await removeFromDisk(vault.path, meanwhilePaths);
        await waitForStates(cliBinary, session!.cliEnv, meanwhilePaths, "Notes removed meanwhile", (s) => !s.exists);
        await answerDialogue(session!, labels.record);
        // The scan which follows the answer finds a missing note which the person was not shown. It stops again,
        // and the dialogue names all eighteen.
        const nowMissing = [...overLimitPaths, ...meanwhilePaths];
        await captureDialogue(session!, `offline-deletion-stop-${language || "en"}-recount.png`, nowMissing);
        const unseen = await readStates(cliBinary, session!.cliEnv, nowMissing);
        assertEqual(
            unseen.every((state) => !state.metadataDeleted && state.lastSeen),
            true,
            "A deletion was recorded before the person had been shown every missing note."
        );
        await answerDialogue(session!, labels.record);
        await waitForLiveSyncCoreReady(cliBinary, session!.cliEnv);
        await waitForStates(
            cliBinary,
            session!.cliEnv,
            nowMissing,
            "Deletions which the person allowed",
            (s) => !s.exists && s.metadataDeleted && !s.lastSeen
        );
        await waitForStates(
            cliBinary,
            session!.cliEnv,
            [...underLimitPaths, ...untouchedPaths],
            "Notes which were not removed",
            (s) => s.exists && s.hasMetadata && !s.metadataDeleted
        );
        assertEqual(await dialogueIsVisible(session!), false, "The dialogue opened once more after the last answer.");
        console.log("3. A note removed while the dialogue was open was asked about before the eighteen were recorded.");
        await stop();

        // 4. Under the limit: recorded at start-up without a dialogue.
        await removeFromDisk(vault.path, underLimitPaths);
        await restart();
        await waitForLiveSyncCoreReady(cliBinary, session!.cliEnv);
        await waitForStates(
            cliBinary,
            session!.cliEnv,
            underLimitPaths,
            "Deletions under the limit",
            (s) => !s.exists && s.metadataDeleted
        );
        await waitForStates(
            cliBinary,
            session!.cliEnv,
            untouchedPaths,
            "Untouched notes",
            (s) => s.exists && s.hasMetadata && !s.metadataDeleted
        );
        assertEqual(await dialogueIsVisible(session!), false, "A dialogue opened although the limit was not passed.");
        console.log("4. Five deletions under the limit were recorded at start-up without a dialogue.");
        console.log("Offline deletion limit scenario passed.");
    } finally {
        await stop().catch((error: unknown) => console.warn(error instanceof Error ? error.message : error));
        await vault.dispose();
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exit(1);
});
