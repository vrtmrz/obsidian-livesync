import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import type { FilePath } from "@vrtmrz/livesync-commonlib/storage";
import type { App, FileSystemAdapter } from "obsidian";
import type { Locator, Page } from "playwright";
import type ObsidianLiveSyncPlugin from "../../../src/main.ts";
import { evalObsidianJson } from "../runner/cli.ts";
import { discoverObsidianCli, requireObsidianBinary } from "../runner/environment.ts";
import { assertEqual } from "../runner/liveSyncWorkflow.ts";
import { startObsidianLiveSyncSession, type ObsidianLiveSyncSession } from "../runner/session.ts";
import {
    acknowledgeDisabledOptionalFeatures,
    captureAndStartInitialisation,
    captureGuideDialogue,
    confirmFastFetch,
    confirmRebuild,
    enterSetupURI,
    finishInitialisation,
    generateSetupURIFromDevice,
    modalByTitle,
    resumeCompatibilityReviewIfShown,
    type SetupArtifact,
    type SetupCaptureNames,
} from "../runner/setupUri.ts";
import {
    captureObsidianElement,
    captureObsidianPage,
    obsidianRemoteDebuggingPort,
    withObsidianPage,
} from "../runner/ui.ts";
import { createTemporaryVault, type TemporaryVault } from "../runner/vault.ts";

process.env.E2E_OBSIDIAN_CLI_TIMEOUT_MS ??= "90000";

const execFileAsync = promisify(execFile);
const captures: SetupCaptureNames = { scenario: "p2p-setup-uri", guide: "p2p-setup" };
const uiTimeoutMs = Number(process.env.E2E_OBSIDIAN_P2P_WORKFLOW_TIMEOUT_MS ?? 60000);
const noteFromFirst = "E2E/p2p/from-first.md";
const noteFromSecond = "E2E/p2p/from-second.md";
const firstContent = "# P2P from the first device\n\nThis note was fetched directly from the first device.\n";
const secondContent = "# P2P from the second device\n\nThis note completed the return journey.\n";

type RunnerContext = {
    binary: string;
    cliBinary: string;
    activeSessions: Set<ObsidianLiveSyncSession>;
};

type ObsidianWindow = typeof window & { app: App & { plugins: { plugins: Record<string, ObsidianLiveSyncPlugin> } } };

function sessionEnvironment(port: number): NodeJS.ProcessEnv {
    return { ...process.env, E2E_OBSIDIAN_REMOTE_DEBUGGING_PORT: String(port) };
}

function sessionPorts(): readonly [number, number] {
    const first = obsidianRemoteDebuggingPort(process.env);
    const second = Number(process.env.E2E_OBSIDIAN_SECONDARY_REMOTE_DEBUGGING_PORT ?? first + 1);
    if (!Number.isInteger(second) || second < 1 || second > 65535 || second === first) {
        throw new Error(`Invalid secondary Obsidian remote debugging port: ${second}`);
    }
    return [first, second];
}

async function runDeno(script: string, environment: NodeJS.ProcessEnv): Promise<string> {
    const { stdout } = await execFileAsync(
        "deno",
        [
            "run",
            "--minimum-dependency-age=0",
            "--config=utils/flyio/deno.jsonc",
            "--frozen",
            "--lock=utils/flyio/deno.lock",
            "--allow-env",
            script,
        ],
        { cwd: process.cwd(), env: environment, maxBuffer: 4 * 1024 * 1024 }
    );
    return stdout;
}

async function generateBootstrapSetupURI(relay: string): Promise<SetupArtifact> {
    const setupPassphrase = randomBytes(24).toString("base64url");
    const output = await runDeno("utils/setup/generate_setup_uri.ts", {
        ...process.env,
        remote_type: "p2p",
        p2p_relays: relay,
        p2p_room_id: `real-obsidian-${randomBytes(12).toString("hex")}`,
        p2p_passphrase: randomBytes(24).toString("base64url"),
        p2p_app_id: "self-hosted-livesync-real-obsidian-e2e",
        p2p_auto_start: "false",
        p2p_auto_broadcast: "false",
        passphrase: randomBytes(24).toString("base64url"),
        uri_passphrase: setupPassphrase,
    });
    const setupURI = output.split(/\r?\n/u).find((line) => line.startsWith("obsidian://setuplivesync?settings="));
    if (!setupURI) throw new Error("The public Setup URI generator did not emit a P2P Setup URI.");
    return { setupURI, setupPassphrase };
}

async function waitForRelay(relay: string): Promise<void> {
    const endpoint = new URL(relay);
    const port = Number(endpoint.port || (endpoint.protocol === "wss:" ? 443 : 80));
    const host = endpoint.hostname === "localhost" ? "127.0.0.1" : endpoint.hostname;
    const deadline = Date.now() + Number(process.env.E2E_P2P_RELAY_READY_TIMEOUT_MS ?? 30000);
    let lastError: unknown;
    while (Date.now() < deadline) {
        try {
            await new Promise<void>((resolve, reject) => {
                const socket = connect({ host, port });
                socket.setTimeout(1000);
                socket.once("connect", () => {
                    socket.destroy();
                    resolve();
                });
                socket.once("timeout", () => {
                    socket.destroy();
                    reject(new Error("connection timed out"));
                });
                socket.once("error", reject);
            });
            await new Promise((resolve) => setTimeout(resolve, 1500));
            return;
        } catch (error) {
            lastError = error;
            await new Promise((resolve) => setTimeout(resolve, 250));
        }
    }
    throw new Error(
        `P2P relay is not ready at ${relay}: ${lastError instanceof Error ? lastError.message : lastError}`
    );
}

async function startSession(
    context: RunnerContext,
    vault: TemporaryVault,
    port: number
): Promise<ObsidianLiveSyncSession> {
    const session = await startObsidianLiveSyncSession({
        binary: context.binary,
        cliBinary: context.cliBinary,
        vault,
        startupGraceMs: Number(process.env.E2E_OBSIDIAN_STARTUP_GRACE_MS ?? 1000),
        env: sessionEnvironment(port),
    });
    context.activeSessions.add(session);
    return session;
}

async function stopSessions(context: RunnerContext): Promise<void> {
    for (const session of [...context.activeSessions]) {
        await session.app.stop();
        context.activeSessions.delete(session);
    }
}

async function waitForNoteInDatabase(page: Page, path: string, timeout: number): Promise<void> {
    await page.waitForFunction(
        async (notePath) => {
            const { core } = (window as ObsidianWindow).app.plugins.plugins["obsidian-livesync"];
            await core.services.fileProcessing.commitPendingFileEvents();
            const entry = await core.localDatabase
                .getDBEntry(notePath as FilePath, undefined, false, true)
                .catch(() => false as const);
            return Boolean(entry && "children" in entry && entry.children.length > 0);
        },
        path,
        { polling: 250, timeout }
    );
}

async function writeNote(port: number, vaultPath: string, path: string, content: string): Promise<void> {
    // Obsidian CLI can select the other Vault when two isolated sessions are open.
    await withObsidianPage(port, async (page) => {
        await page.evaluate(
            async ({ vaultPath, path, content }) => {
                const { vault } = (window as ObsidianWindow).app;
                if ((vault.adapter as FileSystemAdapter).getBasePath() !== vaultPath) {
                    throw new Error("The Obsidian renderer opened a different Vault.");
                }
                const folder = path.split("/").slice(0, -1).join("/");
                if (folder && !(await vault.adapter.exists(folder))) {
                    await vault.createFolder(folder);
                }
                const existing = vault.getFileByPath(path);
                if (existing) {
                    await vault.modify(existing, content);
                } else {
                    await vault.create(path, content);
                }
            },
            { vaultPath, path, content }
        );
        await waitForNoteInDatabase(page, path, Number(process.env.E2E_OBSIDIAN_LOCAL_DB_TIMEOUT_MS ?? 15000));
    });
}

async function waitForPathContent(vault: TemporaryVault, path: string, expected: string): Promise<void> {
    const deadline = Date.now() + Number(process.env.E2E_OBSIDIAN_FILE_TIMEOUT_MS ?? 60000);
    let lastContent = "";
    while (Date.now() < deadline) {
        try {
            lastContent = await readFile(join(vault.path, path), "utf8");
            if (lastContent === expected) return;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`Timed out waiting for ${path}. Last content:\n${lastContent}`);
}

async function readReflectionDiagnostics(
    cliBinary: string,
    environment: NodeJS.ProcessEnv,
    path: string
): Promise<unknown> {
    return await evalObsidianJson<unknown>(
        cliBinary,
        [
            "(async()=>{",
            `const path=${JSON.stringify(path)};`,
            "const core=app.plugins.plugins['obsidian-livesync'].core;",
            "const settings=core.services.setting.currentSettings();",
            "const entry=await core.localDatabase.getDBEntry(path,undefined,false,true).catch(()=>false);",
            "const chunks=entry&&Array.isArray(entry.children)?await Promise.all(entry.children.map(async(id)=>{",
            "const chunk=await core.localDatabase.getDBEntry(id,undefined,false,true).catch(()=>false);",
            "return {id,found:!!chunk};",
            "})):[];",
            "return JSON.stringify({",
            "suspendFileWatching:settings.suspendFileWatching,",
            "suspendParseReplicationResult:settings.suspendParseReplicationResult,",
            "configured:settings.isConfigured,",
            "entry:entry?{id:entry._id,path:entry.path,children:entry.children||[]}:false,",
            "chunks,",
            "databaseQueueCount:core.services.replication.databaseQueueCount?.value,",
            "storageApplyingCount:core.services.replication.storageApplyingCount?.value,",
            "replicationResultCount:core.services.replication.replicationResultCount?.value,",
            "});",
            "})()",
        ].join(""),
        environment
    );
}

async function executeCommand(port: number, commandId: string): Promise<void> {
    const opened = await withObsidianPage(port, async (page) => {
        return await page.evaluate(
            (id) =>
                (
                    globalThis as typeof globalThis & {
                        app?: { commands?: { executeCommandById(commandId: string): boolean } };
                    }
                ).app?.commands?.executeCommandById(id) === true,
            commandId
        );
    });
    if (!opened) throw new Error(`Obsidian command was not available: ${commandId}`);
}

async function openP2PStatus(port: number, filename: string): Promise<string> {
    await executeCommand(port, "obsidian-livesync:open-p2p-server-status");
    await withObsidianPage(port, async (page) => {
        const heading = page.getByRole("heading", { name: "Signalling Status" }).last();
        await heading.waitFor({ state: "visible", timeout: uiTimeoutMs });
        const pane = heading.locator(
            "xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' workspace-leaf-content ')][1]"
        );
        const open = pane.getByRole("button", { name: "Open connection" });
        if (await open.isVisible()) {
            const blockingDialogues = await page.locator(".modal-container:visible").evaluateAll((elements) =>
                elements.map((element) => ({
                    title: element.querySelector(".modal-title")?.textContent?.trim() ?? "",
                    text: element.textContent?.trim().replace(/\s+/gu, " ").slice(0, 240) ?? "",
                }))
            );
            if (blockingDialogues.length > 0) {
                throw new Error(
                    `P2P connection control is blocked by a dialogue: ${JSON.stringify(blockingDialogues)}`
                );
            }
            await open.click({ timeout: uiTimeoutMs });
        }
        await pane.locator(".status-value.connected").waitFor({ state: "visible", timeout: uiTimeoutMs });
    });
    return await captureObsidianElement(port, filename, (page) => {
        const heading = page.getByRole("heading", { name: "Signalling Status" }).last();
        return heading.locator(
            "xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' workspace-leaf-content ')][1]"
        );
    });
}

async function reconnectP2PStatus(port: number): Promise<void> {
    await executeCommand(port, "obsidian-livesync:open-p2p-server-status");
    await withObsidianPage(port, async (page) => {
        const heading = page.getByRole("heading", { name: "Signalling Status" }).last();
        await heading.waitFor({ state: "visible", timeout: uiTimeoutMs });
        const pane = heading.locator(
            "xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' workspace-leaf-content ')][1]"
        );
        const disconnect = pane.getByRole("button", { name: "Disconnect", exact: true });
        if (await disconnect.isVisible()) {
            await disconnect.click({ timeout: uiTimeoutMs });
        }
        const open = pane.getByRole("button", { name: "Open connection", exact: true });
        await open.waitFor({ state: "visible", timeout: uiTimeoutMs });
        await open.click({ timeout: uiTimeoutMs });
        await pane.locator(".status-value.connected").waitFor({ state: "visible", timeout: uiTimeoutMs });
    });
}

async function acceptConnectionRequests(
    ports: readonly number[],
    stop: () => boolean,
    screenshots: string[]
): Promise<void> {
    const captured = new Set<number>();
    while (!stop()) {
        for (const port of ports) {
            const visible = await withObsidianPage(port, async (page) => {
                return await modalByTitle(page, "P2P Connection Request").isVisible();
            }).catch(() => false);
            if (!visible) continue;
            if (!captured.has(port)) {
                const requestNumber =
                    screenshots.filter((filename) => filename.includes("guide-p2p-setup-connection-request-")).length +
                    1;
                screenshots.push(
                    await captureGuideDialogue(
                        port,
                        `guide-p2p-setup-connection-request-${requestNumber}.png`,
                        "P2P Connection Request"
                    )
                );
                captured.add(port);
            }
            await withObsidianPage(port, async (page) => {
                await modalByTitle(page, "P2P Connection Request")
                    .getByRole("button", { name: "Accept", exact: true })
                    .click({ timeout: uiTimeoutMs });
            });
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
}

async function fetchFromFirstPeer(
    sessionA: ObsidianLiveSyncSession,
    portA: number,
    portB: number,
    screenshots: string[],
    selectionScreenshot = "guide-p2p-setup-select-first-device.png"
): Promise<void> {
    try {
        await withObsidianPage(portB, async (page) => {
            const modal = modalByTitle(page, "P2P Rebuild");
            await modal.waitFor({ state: "visible", timeout: uiTimeoutMs });
            await modal.locator(".peer-item").first().waitFor({ state: "visible", timeout: uiTimeoutMs });
        });
    } catch (error) {
        const firstDeviceAlive = sessionA.app.process.exitCode === null && sessionA.app.process.signalCode === null;
        const firstDeviceUi = await withObsidianPage(portA, async (page) => {
            return await page.locator("body").innerText();
        }).catch(() => undefined);
        const secondDeviceDialogue = await withObsidianPage(portB, async (page) => {
            return await modalByTitle(page, "P2P Rebuild").innerText();
        }).catch(() => undefined);
        throw new Error(
            [
                error instanceof Error ? error.message : String(error),
                `First Obsidian process alive: ${firstDeviceAlive}`,
                `First Obsidian CDP reachable: ${firstDeviceUi !== undefined}`,
                firstDeviceUi === undefined ? undefined : `First device UI: ${firstDeviceUi.slice(0, 1_500)}`,
                secondDeviceDialogue === undefined
                    ? undefined
                    : `Second-device P2P Rebuild dialogue: ${secondDeviceDialogue.slice(0, 1_500)}`,
                sessionA.app.output().stderr
                    ? `First Obsidian stderr: ${sessionA.app.output().stderr.slice(-2_000)}`
                    : undefined,
            ]
                .filter(Boolean)
                .join("\n")
        );
    }
    screenshots.push(await captureGuideDialogue(portB, selectionScreenshot, "P2P Rebuild"));
    if (selectionScreenshot === "guide-p2p-setup-select-first-device.png") {
        screenshots.push(
            await captureObsidianElement(portB, "guide-p2p-setup-available-source.png", (page) =>
                modalByTitle(page, "P2P Rebuild").locator(".peers-section")
            )
        );
    }

    let finished = false;
    const acceptor = acceptConnectionRequests([portA, portB], () => finished, screenshots);
    try {
        await withObsidianPage(portB, async (page) => {
            const modal = modalByTitle(page, "P2P Rebuild");
            await modal
                .locator(".peer-item")
                .first()
                .getByRole("button", { name: "Sync", exact: true })
                .click({ timeout: uiTimeoutMs });
            await modal.waitFor({ state: "hidden", timeout: uiTimeoutMs });
        });
    } finally {
        finished = true;
        await acceptor;
    }

    await withObsidianPage(portB, async (page) => {
        const modal = modalByTitle(page, "P2P Rebuild");
        if (await modal.isVisible()) {
            await modal.getByRole("button", { name: "Skip and close" }).click({ timeout: uiTimeoutMs });
        }
    });
}

async function verifyInterruptedFetchRestart(
    context: RunnerContext,
    sessionA: ObsidianLiveSyncSession,
    sessionB: ObsidianLiveSyncSession,
    vaultA: TemporaryVault,
    vaultB: TemporaryVault,
    screenshots: string[]
): Promise<void> {
    const portA = sessionA.remoteDebuggingPort;
    const portB = sessionB.remoteDebuggingPort;
    const remotePath = "E2E/p2p/fetched-after-restart.md";
    const remoteContent = "# P2P recovery source\n\nFetch these exact bytes after confirming the saved choices.\n";
    const localPath = "E2E/p2p/local-only-during-recovery.md";
    const localContent = "# Local recovery note\n\nKeep these exact bytes while restarting the P2P Fetch.\n";

    await writeNote(portA, vaultA.path, remotePath, remoteContent);

    await withObsidianPage(portB, async (page) => {
        const before = await page.evaluate(async (path) => {
            const app = (globalThis as any).app;
            const core = app.plugins.plugins["obsidian-livesync"].core;
            return {
                inVault: await app.vault.adapter.exists(path),
                inDatabase: !!(await core.localDatabase.getDBEntry(path, undefined, false, true)),
            };
        }, remotePath);
        assertEqual(before.inVault, false, "The recovery source note already existed in the receiving Vault.");
        assertEqual(before.inDatabase, false, "The recovery source note arrived before the scheduled P2P Fetch.");
        await page.evaluate(async () => {
            const core = (globalThis as any).app.plugins.plugins["obsidian-livesync"].core;
            if (!(await core.rebuilder.scheduleFetch())) throw new Error("Could not schedule the P2P Fetch.");
        });
    });

    await withObsidianPage(portB, async (page) => {
        await modalByTitle(page, "Data retrieval scheduled").waitFor({ state: "visible", timeout: uiTimeoutMs });
        await page.evaluate(() => {
            const core = (globalThis as any).app.plugins.plugins["obsidian-livesync"].core;
            const fetch = core.rebuilder.$fetchLocalDBFast.bind(core.rebuilder);
            // Keep the actual P2P transport and interrupt before the subsequent Vault scan.
            core.rebuilder.$fetchLocalDBFast = async (...args: unknown[]) => {
                await fetch(...args);
                (globalThis as any).__p2pFetchInterrupted = true;
                throw new Error("E2E: interrupted after P2P receive and before Vault reflection");
            };
        });
    });
    screenshots.push(...(await confirmFastFetch(portB, { scenario: "p2p-fetch-restart", guide: "p2p-fetch-restart" })));
    await fetchFromFirstPeer(sessionA, portA, portB, screenshots, "p2p-fetch-interrupted-select-source.png");

    const pending = await withObsidianPage(portB, async (page) => {
        await page.waitForFunction(
            () => {
                const core = (globalThis as any).app.plugins.plugins["obsidian-livesync"].core;
                const settings = core.services.setting.currentSettings();
                return (
                    (globalThis as any).__p2pFetchInterrupted === true &&
                    settings.suspendFileWatching &&
                    settings.suspendParseReplicationResult
                );
            },
            undefined,
            { timeout: uiTimeoutMs }
        );
        return await page.evaluate(
            async ({ remotePath, localPath, localContent }) => {
                const app = (globalThis as any).app;
                const core = app.plugins.plugins["obsidian-livesync"].core;
                const remoteEntry = await core.localDatabase.getDBEntry(remotePath, undefined, false, true);
                const remoteInVault = await app.vault.adapter.exists(remotePath);
                await app.vault.create(localPath, localContent);
                return {
                    received: !!remoteEntry,
                    remoteInVault,
                    markdown: await app.vault.adapter.read("flag_fetch.md"),
                    room: core.services.setting.currentSettings().P2P_roomID,
                };
            },
            { remotePath, localPath, localContent }
        );
    });
    assertEqual(pending.received, true, "The interruption occurred before the real P2P receive completed.");
    assertEqual(pending.remoteInVault, false, "The interrupted P2P Fetch reflected the source note too early.");
    const block = /```json\s*\n([\s\S]*?)\n```/.exec(pending.markdown);
    if (!block) throw new Error("The interrupted P2P Fetch did not retain its choices in the flag.");
    const selection = JSON.parse(block[1]);
    assertEqual(selection.stage1, "Overwrite all with remote files", "The P2P overwrite choice was not retained.");
    assertEqual(
        selection.stage2,
        "Keep local files even if not on remote",
        "The P2P preservation choice was not retained."
    );
    console.log("P2P workflow: received the recovery note, interrupted before reflection, and retained the choices.");

    await withObsidianPage(portB, async (page) => {
        await page.evaluate(() =>
            (globalThis as any).app.plugins.plugins["obsidian-livesync"].core.services.appLifecycle.performRestart()
        );
    });
    await withObsidianPage(portB, async (page) => {
        const modal = modalByTitle(page, "Resume scheduled fetch?");
        await modal.waitFor({ state: "visible", timeout: uiTimeoutMs });
        const message = await modal.innerText();
        for (const expected of ["Current remote:", "P2P", pending.room, selection.stage1, selection.stage2]) {
            if (!message.includes(expected))
                throw new Error("The P2P resume dialogue omitted the remote or saved choices.");
        }
        const beforeConfirmation = await page.evaluate(async (remotePath) => {
            const app = (globalThis as any).app;
            const core = app.plugins.plugins["obsidian-livesync"].core;
            const settings = core.services.setting.currentSettings();
            return {
                reloaded: (globalThis as any).__p2pFetchInterrupted === undefined,
                remoteInVault: await app.vault.adapter.exists(remotePath),
                markdown: await app.vault.adapter.read("flag_fetch.md"),
                suspendFileWatching: settings.suspendFileWatching,
                suspendParseReplicationResult: settings.suspendParseReplicationResult,
            };
        }, remotePath);
        assertEqual(beforeConfirmation.reloaded, true, "Obsidian did not reload before the recovery confirmation.");
        assertEqual(beforeConfirmation.remoteInVault, false, "The source note was reflected before confirmation.");
        assertEqual(beforeConfirmation.markdown, pending.markdown, "Restart changed the retained P2P choices.");
        assertEqual(beforeConfirmation.suspendFileWatching, true, "File watching resumed before confirmation.");
        assertEqual(
            beforeConfirmation.suspendParseReplicationResult,
            true,
            "Database reflection resumed before confirmation."
        );
    });
    screenshots.push(await captureGuideDialogue(portB, "p2p-fetch-resume-confirmation.png", "Resume scheduled fetch?"));
    await withObsidianPage(portB, async (page) => {
        await modalByTitle(page, "Resume scheduled fetch?")
            .getByRole("button", { name: "Continue with these choices", exact: true })
            .click({ timeout: uiTimeoutMs });
    });
    await fetchFromFirstPeer(sessionA, portA, portB, screenshots, "p2p-fetch-resumed-select-source.png");
    await finishInitialisation(portB, context.cliBinary, sessionB.cliEnv);
    await waitForPathContent(vaultB, remotePath, remoteContent);
    await waitForPathContent(vaultB, localPath, localContent);
    await waitForPathContent(vaultA, remotePath, remoteContent);
    const completed = await withObsidianPage(
        portB,
        async (page) =>
            await page.evaluate(async () => {
                const app = (globalThis as any).app;
                const settings = app.plugins.plugins["obsidian-livesync"].core.services.setting.currentSettings();
                return {
                    flags: await Promise.all(
                        ["flag_fetch.md", "redflag3.md"].map((path) => app.vault.adapter.exists(path))
                    ),
                    suspendFileWatching: settings.suspendFileWatching,
                    suspendParseReplicationResult: settings.suspendParseReplicationResult,
                };
            })
    );
    assertEqual(completed.flags.some(Boolean), false, "The resumed P2P Fetch retained a fetch flag.");
    assertEqual(completed.suspendFileWatching, false, "File watching remained suspended after P2P recovery.");
    assertEqual(
        completed.suspendParseReplicationResult,
        false,
        "Database reflection remained suspended after P2P recovery."
    );
    const sourceHasLocalNote = await withObsidianPage(
        portA,
        async (page) =>
            await page.evaluate(async (path) => (globalThis as any).app.vault.adapter.exists(path), localPath)
    );
    assertEqual(sourceHasLocalNote, false, "The recovery note was not local-only during the Fetch.");
    console.log(
        "P2P_FETCH_RESTART " +
            JSON.stringify({
                realReceiveBeforeInterruption: true,
                promptedAfterReload: true,
                remoteContentPreserved: true,
                localOnlyContentPreserved: true,
                flagsRemoved: true,
                reflectionResumed: true,
            })
    );
}

async function replicateFromStatusPane(port: number): Promise<void> {
    await withObsidianPage(port, async (page) => {
        const heading = page.getByRole("heading", { name: "Detected Peers" }).last();
        await heading.waitFor({ state: "visible", timeout: uiTimeoutMs });
        const pane = heading.locator(
            "xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' workspace-leaf-content ')][1]"
        );
        await pane.getByRole("button", { name: "Refresh", exact: true }).click({ timeout: uiTimeoutMs });
        const replicate = pane.getByRole("button", { name: "Replicate now" }).first();
        await replicate.waitFor({ state: "visible", timeout: uiTimeoutMs });
        await replicate.click({ timeout: uiTimeoutMs });
    });
}

async function waitForDetectedPeer(port: number): Promise<void> {
    await withObsidianPage(port, async (page) => {
        const heading = page.getByRole("heading", { name: "Detected Peers" }).last();
        await heading.waitFor({ state: "visible", timeout: uiTimeoutMs });
        const pane = heading.locator(
            "xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' workspace-leaf-content ')][1]"
        );
        await pane.getByRole("button", { name: "Refresh", exact: true }).click({ timeout: uiTimeoutMs });
        await pane.getByRole("button", { name: "Replicate now" }).first().waitFor({
            state: "visible",
            timeout: uiTimeoutMs,
        });
    });
}

async function capturePeerActionsMenu(port: number): Promise<string> {
    await withObsidianPage(port, async (page) => {
        const detectedPeers = page.getByRole("heading", { name: "Detected Peers" }).last();
        await detectedPeers.waitFor({ state: "visible", timeout: uiTimeoutMs });
        const pane = detectedPeers.locator(
            "xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' workspace-leaf-content ')][1]"
        );
        await assertP2PDiagnosticSummary(pane);
        await assertPeerActionButtonsFit(pane);

        const moreActions = page.getByRole("button", { name: /^More actions for /u }).first();
        await moreActions.waitFor({ state: "visible", timeout: uiTimeoutMs });
        await moreActions.click({ timeout: uiTimeoutMs });
        const menu = page.locator(".menu:visible").last();
        await menu.waitFor({ state: "visible", timeout: uiTimeoutMs });
        for (const label of [
            "Synchronise when this device connects",
            "Follow whenever this device connects",
            "Include in the P2P synchronisation command",
        ]) {
            await menu.getByText(label, { exact: true }).waitFor({ state: "visible", timeout: uiTimeoutMs });
        }
        const layout = await menu.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return {
                insideViewport:
                    rect.left >= 0 &&
                    rect.top >= 0 &&
                    rect.right <= document.documentElement.clientWidth &&
                    rect.bottom <= document.documentElement.clientHeight,
                hasHorizontalOverflow: element.scrollWidth > element.clientWidth,
            };
        });
        if (!layout.insideViewport || layout.hasHorizontalOverflow) {
            throw new Error(`P2P peer actions menu did not fit the viewport: ${JSON.stringify(layout)}`);
        }
    });
    const screenshot = await captureObsidianElement(
        port,
        "guide-p2p-setup-peer-actions-menu.png",
        (page) => page.locator(".menu:visible").last()
    );
    await withObsidianPage(port, async (page) => {
        await page.keyboard.press("Escape");
        await page.locator(".menu:visible").waitFor({ state: "hidden", timeout: uiTimeoutMs });
    });
    return screenshot;
}

async function assertP2PDiagnosticSummary(pane: Locator): Promise<void> {
    const stats = pane.getByRole("heading", { name: "Stats", exact: true });
    await stats.waitFor({ state: "visible", timeout: uiTimeoutMs });
    const diagnosticDetails = pane.locator("details.diag-details");
    await diagnosticDetails.waitFor({ state: "visible", timeout: uiTimeoutMs });
    if (await diagnosticDetails.evaluate((element) => (element as HTMLDetailsElement).open)) {
        throw new Error("The P2P diagnostic summary was open before the user expanded it.");
    }
    const diagnosticSummary = diagnosticDetails.locator("summary");
    await diagnosticSummary.click({ timeout: uiTimeoutMs });
    const diagnosticRows = diagnosticDetails.locator(".diag-summary > div");
    await diagnosticRows.first().waitFor({ state: "visible", timeout: uiTimeoutMs });
    const rowText = await diagnosticRows.allInnerTexts();
    for (const label of ["Relay:", "Peer:", "Sync:"]) {
        if (!rowText.some((text) => text.trim().startsWith(label))) {
            throw new Error(`The expanded P2P diagnostics did not show the ${label} observation.`);
        }
    }
    const openLog = diagnosticDetails.getByRole("button", { name: "Open log", exact: true });
    await openLog.waitFor({ state: "visible", timeout: uiTimeoutMs });
    if (!(await stats.isVisible())) {
        throw new Error("The P2P Stats section was hidden while diagnostic observations were expanded.");
    }
    await diagnosticSummary.click({ timeout: uiTimeoutMs });
    await diagnosticRows.first().waitFor({ state: "hidden", timeout: uiTimeoutMs });
    if (await diagnosticDetails.evaluate((element) => (element as HTMLDetailsElement).open)) {
        throw new Error("The P2P diagnostic summary did not collapse after it was toggled again.");
    }
    if (!(await stats.isVisible())) {
        throw new Error("The P2P Stats section was hidden after collapsing diagnostic observations.");
    }
}

async function assertPeerActionButtonsFit(pane: Locator): Promise<void> {
    const peerItem = pane.locator(".peers-section .peer-item").first();
    await peerItem.waitFor({ state: "visible", timeout: uiTimeoutMs });
    await peerItem.scrollIntoViewIfNeeded();
    const actionButtons = await peerItem.evaluate((element) => {
        const item = element.getBoundingClientRect();
        const viewport = {
            width: document.documentElement.clientWidth,
            height: document.documentElement.clientHeight,
        };
        return {
            hasHorizontalOverflow: element.scrollWidth > element.clientWidth,
            buttons: Array.from(element.querySelectorAll("button"))
                .filter((button) => button.getClientRects().length > 0)
                .map((button) => {
                    const rect = button.getBoundingClientRect();
                    return {
                        label: button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
                        width: rect.width,
                        height: rect.height,
                        insidePeer:
                            rect.left >= item.left &&
                            rect.top >= item.top &&
                            rect.right <= item.right &&
                            rect.bottom <= item.bottom,
                        insideViewport:
                            rect.left >= 0 &&
                            rect.top >= 0 &&
                            rect.right <= viewport.width &&
                            rect.bottom <= viewport.height,
                    };
                }),
        };
    });
    if (
        actionButtons.buttons.length === 0 ||
        actionButtons.hasHorizontalOverflow ||
        actionButtons.buttons.some(
            (button) =>
                button.width < 44 ||
                button.height < 44 ||
                !button.insidePeer ||
                !button.insideViewport
        )
    ) {
        throw new Error(
            `P2P peer action buttons were too small or did not fit their peer item and viewport: ${JSON.stringify(actionButtons)}`
        );
    }
}

async function assertPeerDocumentProgress(page: Page, directions: readonly ("↑" | "↓")[]): Promise<void> {
    const detectedPeers = page.getByRole("heading", { name: "Detected Peers" }).last();
    await detectedPeers.waitFor({ state: "visible", timeout: uiTimeoutMs });
    const pane = detectedPeers.locator(
        "xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' workspace-leaf-content ')][1]"
    );
    const progress = pane.locator(".peers-section .peer-item .peer-progress").first();
    await progress.waitFor({ state: "visible", timeout: uiTimeoutMs });
    const deadline = Date.now() + uiTimeoutMs;
    let message = "";
    while (Date.now() < deadline) {
        message = (await progress.innerText()).replace(/\s+/gu, " ").trim();
        const documentProgress = message.replace(/⏩[↑↓]\s+\d+/gu, "");
        if (
            directions.every((direction) =>
                new RegExp(`${direction}\\s+\\d+(?:\\s|$)`, "u").test(documentProgress)
            )
        ) {
            return;
        }
        await page.waitForTimeout(100);
    }
    throw new Error(
        `Completed P2P transfer progress did not show document counters for ${directions.join(" and ")}: ${message}`
    );
}

async function captureNote(port: number, path: string, text: string, filename: string): Promise<string> {
    await withObsidianPage(port, async (page) => {
        await page.evaluate((notePath) => {
            const obsidian = globalThis as typeof globalThis & {
                app?: {
                    workspace?: { openLinkText(path: string, sourcePath: string, newLeaf: boolean): Promise<void> };
                };
            };
            return obsidian.app?.workspace?.openLinkText(notePath, "", false);
        }, path);
    });
    await captureObsidianPage(port, `${filename}.full.png`, async (page) => {
        await page.getByText(text, { exact: false }).first().waitFor({ state: "visible", timeout: uiTimeoutMs });
    });
    return await captureObsidianElement(port, filename, (page) => page.locator(".workspace-leaf.mod-active").first());
}

async function main(): Promise<void> {
    const binary = requireObsidianBinary();
    const cli = discoverObsidianCli();
    if (!cli.binary) throw new Error(`Could not find obsidian-cli. Checked paths: ${cli.checked.join(", ")}`);

    const relay = process.env.E2E_P2P_RELAY_URL ?? `ws://127.0.0.1:${process.env.E2E_P2P_RELAY_PORT ?? "4010"}/`;
    await waitForRelay(relay);
    const bootstrapArtifact = await generateBootstrapSetupURI(relay);
    const vaultA = await createTemporaryVault();
    const vaultB = await createTemporaryVault();
    const [portA, portB] = sessionPorts();
    const context: RunnerContext = { binary, cliBinary: cli.binary, activeSessions: new Set() };
    const screenshots: string[] = [];

    try {
        console.log(`Temporary P2P relay: ${relay}`);
        console.log(`Temporary P2P devices: ${vaultA.name}, ${vaultB.name}`);

        const sessionA = await startSession(context, vaultA, portA);
        screenshots.push(await enterSetupURI(portA, "new", bootstrapArtifact, captures));
        screenshots.push(await captureAndStartInitialisation(portA, "new", captures));
        screenshots.push(await confirmRebuild(portA, captures));
        screenshots.push(await acknowledgeDisabledOptionalFeatures(portA, captures));
        const firstState = await finishInitialisation(portA, context.cliBinary, sessionA.cliEnv);
        await resumeCompatibilityReviewIfShown(portA);
        assertEqual(firstState.p2pEnabled, true, "The first device did not enable P2P.");
        assertEqual(firstState.p2pRelays, relay, "The first device did not activate the P2P relay.");
        await writeNote(portA, vaultA.path, noteFromFirst, firstContent);

        const generated = await generateSetupURIFromDevice(portA, randomBytes(24).toString("base64url"), captures);
        if (generated.artifact.setupURI === bootstrapArtifact.setupURI) {
            throw new Error("The first device returned the bootstrap Setup URI instead of generating a new one.");
        }
        screenshots.push(...generated.screenshots);
        screenshots.push(await openP2PStatus(portA, "guide-p2p-setup-first-device-connected.png"));

        const sessionB = await startSession(context, vaultB, portB);
        screenshots.push(await enterSetupURI(portB, "existing", generated.artifact, captures));
        screenshots.push(await captureAndStartInitialisation(portB, "existing", captures));
        screenshots.push(...(await confirmFastFetch(portB, captures)));
        await fetchFromFirstPeer(sessionA, portA, portB, screenshots);
        await withObsidianPage(portB, (page) => waitForNoteInDatabase(page, noteFromFirst, uiTimeoutMs));
        const secondState = await finishInitialisation(portB, context.cliBinary, sessionB.cliEnv);
        await resumeCompatibilityReviewIfShown(portB);
        assertEqual(secondState.p2pEnabled, true, "The second device did not enable P2P.");
        assertEqual(secondState.p2pRelays, relay, "The second device did not import the P2P relay.");
        assertEqual(secondState.p2pRoomId, firstState.p2pRoomId, "The two devices did not join the same P2P room.");
        try {
            await waitForPathContent(vaultB, noteFromFirst, firstContent);
        } catch (error) {
            const diagnostics = await readReflectionDiagnostics(context.cliBinary, sessionB.cliEnv, noteFromFirst);
            throw new Error(
                `${error instanceof Error ? error.message : String(error)}\nReflection diagnostics: ${JSON.stringify(diagnostics)}`
            );
        }
        screenshots.push(
            await captureNote(portB, noteFromFirst, "P2P from the first device", "guide-p2p-setup-first-to-second.png")
        );
        console.log("P2P workflow: initial Fetch from the first device completed.");

        await verifyInterruptedFetchRestart(context, sessionA, sessionB, vaultA, vaultB, screenshots);

        await writeNote(portB, vaultB.path, noteFromSecond, secondContent);
        await reconnectP2PStatus(portA);
        await reconnectP2PStatus(portB);
        await waitForDetectedPeer(portA);
        screenshots.push(await openP2PStatus(portA, "guide-p2p-setup-devices-connected.png"));
        screenshots.push(await capturePeerActionsMenu(portA));
        console.log("P2P workflow: peer actions menu verified; starting the return journey.");
        let returnJourneyFinished = false;
        const returnJourneyAcceptor = acceptConnectionRequests(
            [portA, portB],
            () => returnJourneyFinished,
            screenshots
        );
        try {
            await replicateFromStatusPane(portA);
            console.log("P2P workflow: return replication requested; waiting for the second device's note.");
            await waitForPathContent(vaultA, noteFromSecond, secondContent);
            console.log("P2P workflow: return note reached the first device.");
            await withObsidianPage(portA, async (page) => {
                await assertPeerDocumentProgress(page, ["↑", "↓"]);
            });
        } finally {
            returnJourneyFinished = true;
            await returnJourneyAcceptor;
            console.log("P2P workflow: return connection approval loop stopped.");
        }
        screenshots.push(
            await captureNote(
                portA,
                noteFromSecond,
                "P2P from the second device",
                "guide-p2p-setup-second-to-first.png"
            )
        );

        console.log(`P2P Setup URI and two-device roundtrip succeeded. Screenshots: ${screenshots.join(", ")}`);
    } finally {
        console.log("P2P workflow: stopping tracked Obsidian sessions.");
        await stopSessions(context).catch((error: unknown) => {
            console.warn(error instanceof Error ? error.message : error);
        });
        console.log("P2P workflow: disposing temporary Vaults.");
        await vaultA.dispose();
        await vaultB.dispose();
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exit(1);
});
