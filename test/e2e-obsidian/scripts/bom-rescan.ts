import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DoctorRegulation } from "@vrtmrz/livesync-commonlib/compat/common/configForDoc";
import { evalObsidianJson } from "../runner/cli.ts";
import { discoverObsidianCli, requireObsidianBinary } from "../runner/environment.ts";
import {
    createE2eObsidianDeviceLocalState,
    initialiseTemporaryDatabase,
    waitForLiveSyncCoreReady,
} from "../runner/liveSyncWorkflow.ts";
import { startObsidianLiveSyncSession, type ObsidianLiveSyncSession } from "../runner/session.ts";
import { withObsidianPage } from "../runner/ui.ts";
import { createTemporaryVault } from "../runner/vault.ts";

const fixtures = ["csv", "md"].flatMap((extension) =>
    [true, false].map((bom) => ({
        path: `${bom ? "bom" : "plain"}.${extension}`,
        text: (bom ? "\uFEFF" : "") + "name,value\n日本語,1\n",
    }))
);

// FileAccessObsidian selects its reader in the constructor. Set the platform
// before loading LiveSync, using Obsidian's own module in this disposable Vault.
async function installIosFixture(root: string): Promise<void> {
    const dir = join(root, ".obsidian/plugins/e2e-ios-reader");
    await mkdir(dir, { recursive: true });
    await writeFile(
        join(dir, "manifest.json"),
        JSON.stringify({
            id: "e2e-ios-reader",
            name: "E2E iOS reader",
            version: "1.0.0",
            minAppVersion: "1.0.0",
            description: "Simulate BOM removal on text reads.",
            author: "LiveSync",
            isDesktopOnly: false,
        })
    );
    await writeFile(
        join(dir, "main.js"),
        `
        const {Plugin, Platform} = require("obsidian");
        module.exports = class extends Plugin {
            onload() {
                Platform.isIosApp = true;
                const adapter = this.app.vault.adapter;
                const read = adapter.read.bind(adapter);
                adapter.read = async (...args) => (await read(...args)).replace(/^\\uFEFF/, "");
            }
        };
    `
    );
}

async function main(): Promise<void> {
    const binary = requireObsidianBinary();
    const { binary: cliBinary } = discoverObsidianCli();
    if (!cliBinary) throw new Error("Missing Obsidian CLI.");
    const vault = await createTemporaryVault("obsidian-livesync-bom-");
    let session: ObsidianLiveSyncSession | undefined;
    try {
        await installIosFixture(vault.path);
        session = await startObsidianLiveSyncSession({
            binary,
            cliBinary,
            vault,
            artifactRoot: process.env.E2E_OBSIDIAN_ARTIFACT_ROOT || process.cwd(),
            pluginData: {
                doctorProcessedVersion: DoctorRegulation.version,
                isConfigured: false,
                liveSync: false,
                syncOnStart: false,
                syncOnSave: false,
                periodicReplication: false,
                notifyThresholdOfRemoteStorageSize: -1,
                useEden: false,
            },
            localStorageEntries: createE2eObsidianDeviceLocalState(vault.name),
            lifecycle: {
                beforePluginStart: async ({ remoteDebuggingPort }) => {
                    await withObsidianPage(remoteDebuggingPort, async (page) => {
                        await page.evaluate(async () => {
                            const { app } = window as unknown as {
                                app: { plugins: { enablePlugin(id: string): Promise<void> } };
                            };
                            await app.plugins.enablePlugin("e2e-ios-reader");
                        });
                    });
                },
            },
        });
        await initialiseTemporaryDatabase(cliBinary, session.cliEnv, vault.name);
        await waitForLiveSyncCoreReady(cliBinary, session.cliEnv);
        const revisions = await evalObsidianJson<string[]>(
            cliBinary,
            `(async()=>{
            const core=app.plugins.plugins["obsidian-livesync"].core;
            if(core.services.API.getPlatform()!=="ios") throw new Error("iOS simulation did not load");
            const files=${JSON.stringify(fixtures)};
            for(const {path,text} of files){
                await app.vault.createBinary(path,new TextEncoder().encode(text).buffer);
                if(await app.vault.adapter.read(path)!==text.replace(/^\\uFEFF/,"")) throw new Error("Unexpected adapter read: "+path);
            }
            await core.services.fileProcessing.commitPendingFileEvents();
            async function snapshot(){
                return Promise.all(files.map(async ({path,text})=>{
                    const meta=await core.localDatabase.getDBEntryMeta(path,{conflicts:true},true);
                    if(!meta?._rev || meta._conflicts?.length) throw new Error("Missing or conflicting Metadata: "+path);
                    const entry=await core.localDatabase.getDBEntry(path,{rev:meta._rev},false,true,true);
                    const body=Array.isArray(entry.data)?entry.data.join(""):entry.data;
                    if(body!==text || meta.size!==new TextEncoder().encode(text).length)
                        throw new Error("Content or size changed: "+path+" ("+meta.size+" bytes)");
                    return meta._rev;
                }));
            }
            const before=await snapshot();
            const scan=await core.services.vault.scanVault(false,true,false,{strictContentCheck:true});
            if(scan!==true) throw new Error("Rescan failed: "+JSON.stringify(scan));
            const after=await snapshot();
            if(after.some((rev,i)=>rev!==before[i])) throw new Error("Rescan changed revisions");
            return JSON.stringify(after);
        })()`,
            session.cliEnv,
            60000
        );
        assert.equal(revisions.length, fixtures.length);
        for (const { path, text } of fixtures)
            assert.deepEqual(await readFile(join(vault.path, path)), Buffer.from(text));
        console.log(
            "Simulated iOS: CSV and Markdown with and without BOM retained bytes, sizes and revisions after rescan."
        );
    } finally {
        await session?.app.stop();
        await vault.dispose();
    }
}

main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
});
