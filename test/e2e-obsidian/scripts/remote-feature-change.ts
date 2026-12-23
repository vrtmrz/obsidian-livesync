import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { VERSIONING_DOCID } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { evalObsidianJson } from "../runner/cli.ts";
import {
    assertCouchDbReachable,
    createCouchDbDatabase,
    deleteCouchDbDatabase,
    fetchCouchDbDocument,
    loadCouchDbConfig,
    makeUniqueDatabaseName,
    putCouchDbDocument,
    waitForCouchDbDocs,
} from "../runner/couchdb.ts";
import { discoverObsidianCli, requireObsidianBinary } from "../runner/environment.ts";
import {
    assertE2eCompatibilityMarker,
    configureCouchDb,
    createE2eCouchDbPluginData,
    createE2eObsidianDeviceLocalState,
    initialiseTemporaryDatabase,
    prepareRemote,
    pushLocalChanges,
    waitForLiveSyncCoreReady,
    waitForLocalDatabaseEntry,
} from "../runner/liveSyncWorkflow.ts";
import { startObsidianLiveSyncSession, type ObsidianLiveSyncSession } from "../runner/session.ts";
import { createTemporaryVault } from "../runner/vault.ts";

const acceptedPath = "E2E/remote-feature/accepted.md";
const acceptedContent = "Accepted before the remote feature changed.\n";
const unknownFeature = "future-format-v7";

type FeatureState = {
    version: number | null;
    features: string[];
    hasActiveReplicator: boolean;
    syncStatus: string | null;
    continuousTaskActive: boolean;
    liveSync: boolean;
};

async function readFeatureState(cliBinary: string, env: NodeJS.ProcessEnv): Promise<FeatureState> {
    return await evalObsidianJson<FeatureState>(
        cliBinary,
        [
            "(async()=>{",
            "const core=app.plugins.plugins['obsidian-livesync'].core;",
            `const id=${JSON.stringify(VERSIONING_DOCID)};`,
            "const info=await core.localDatabase.getRaw(id).catch(()=>null);",
            "const replicator=core.services.replicator.getActiveReplicator();",
            "return JSON.stringify({",
            "version:typeof info?.version==='number'?info.version:null,",
            "features:Array.isArray(info?.used_features)?info.used_features:[],",
            "hasActiveReplicator:!!replicator,",
            "syncStatus:replicator?.syncStatus??null,",
            "continuousTaskActive:!!replicator?.continuousTask,",
            "liveSync:core.settings.liveSync,",
            "});",
            "})()",
        ].join(""),
        env
    );
}

async function waitForState(
    cliBinary: string,
    env: NodeJS.ProcessEnv,
    predicate: (state: FeatureState) => boolean,
    description: string
): Promise<FeatureState> {
    const deadline = Date.now() + 20_000;
    let state = await readFeatureState(cliBinary, env);
    while (!predicate(state) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        state = await readFeatureState(cliBinary, env);
    }
    if (!predicate(state)) throw new Error(`Timed out waiting for ${description}: ${JSON.stringify(state)}`);
    return state;
}

async function main(): Promise<void> {
    const binary = requireObsidianBinary();
    const cli = discoverObsidianCli();
    if (!cli.binary) throw new Error(`Could not find obsidian-cli. Checked paths: ${cli.checked.join(", ")}`);
    const couchDb = await loadCouchDbConfig();
    const dbName = makeUniqueDatabaseName(couchDb.dbPrefix, "remote-feature-change");
    const vault = await createTemporaryVault();
    let session: ObsidianLiveSyncSession | undefined;

    try {
        await assertCouchDbReachable(couchDb);
        await createCouchDbDatabase(couchDb, dbName);
        const couchDbSettings = {
            uri: couchDb.uri,
            username: couchDb.username,
            password: couchDb.password,
            dbName,
        };
        const settings = {
            encrypt: false,
            usePathObfuscation: false,
            encryptInternalMetadata: false,
            liveSync: false,
        };
        session = await startObsidianLiveSyncSession({
            binary,
            cliBinary: cli.binary,
            vault,
            startupGraceMs: Number(process.env.E2E_OBSIDIAN_STARTUP_GRACE_MS ?? 1000),
            artifactRoot: process.env.E2E_OBSIDIAN_ARTIFACT_ROOT,
            pluginData: createE2eCouchDbPluginData(couchDbSettings, { ...settings, isConfigured: false }),
            localStorageEntries: createE2eObsidianDeviceLocalState(vault.name),
        });
        await initialiseTemporaryDatabase(cli.binary, session.cliEnv, vault.name);
        await waitForLiveSyncCoreReady(cli.binary, session.cliEnv);
        await assertE2eCompatibilityMarker(cli.binary, session.cliEnv);
        await configureCouchDb(cli.binary, session.cliEnv, couchDbSettings, settings);
        await prepareRemote(cli.binary, session.cliEnv);

        const fullPath = join(vault.path, acceptedPath);
        await mkdir(dirname(fullPath), { recursive: true });
        await writeFile(fullPath, acceptedContent, "utf-8");
        await waitForLocalDatabaseEntry(cli.binary, session.cliEnv, acceptedPath);
        await pushLocalChanges(cli.binary, session.cliEnv);

        const initialVersion = await fetchCouchDbDocument(couchDb, dbName, VERSIONING_DOCID);
        if (initialVersion.version !== 12 || "used_features" in initialVersion) {
            throw new Error(
                `An inactive feature unexpectedly changed the remote contract: ${JSON.stringify(initialVersion)}`
            );
        }

        // #1401: request a manual sync between catch-up and the live connection.
        // Keep the real provider and CouchDB transfer on both sides of this boundary.
        const start = await evalObsidianJson<{ status: string; manual?: { status: string; reason?: string } }>(
            cli.binary,
            `(async()=>{
                const core=app.plugins.plugins['obsidian-livesync'].core;
                await core.services.setting.applyExternalSettings({liveSync:true},true);
                await core.services.control.applySettings();
                const replicator=core.services.replicator.getActiveReplicator();
                const open=replicator.openReplicationConnection;
                let manual;
                const entered=Promise.withResolvers();
                replicator.openReplicationConnection=async function(...args){
                    if(args[1] && !manual){
                        if(this.controller) throw new Error("Live transfer already started");
                        manual=core.services.replication.replicateUserInitiated();
                        entered.resolve(manual);
                        await manual;
                    }
                    return open.apply(this,args);
                };
                let timer;
                try {
                    const timeout=new Promise((_,reject)=>{
                        timer=setTimeout(()=>reject(new Error("Manual sync did not settle during live connection setup")),15000);
                    });
                    const start=core.services.replication.startContinuous({trigger:'daemon',interaction:{kind:'forbidden'}});
                    const [result,outcome]=await Promise.race([Promise.all([start,entered.promise]),timeout]);
                    return JSON.stringify({status:result.status,manual:outcome});
                } finally {
                    clearTimeout(timer);
                    replicator.openReplicationConnection=open;
                }
            })()`,
            session.cliEnv,
            25000
        );
        if (
            start.status !== "completed" ||
            start.manual?.status !== "blocked" ||
            start.manual.reason !== "replication-in-progress"
        )
            throw new Error(`Unexpected continuous and manual sync results: ${JSON.stringify(start)}`);
        await waitForState(
            cli.binary,
            session.cliEnv,
            (state) => state.hasActiveReplicator && state.continuousTaskActive && state.syncStatus === "PAUSED",
            "a caught-up continuous Replicator"
        );

        const livePath = "E2E/remote-feature/after-manual-sync.md";
        await writeFile(join(vault.path, livePath), "Still synchronising after the manual request.\n");
        const liveEntry = await waitForLocalDatabaseEntry(cli.binary, session.cliEnv, livePath);
        await waitForCouchDbDocs(couchDb, dbName, (docs) =>
            docs.some((doc) => doc._id === liveEntry.id && doc._rev === liveEntry.rev)
        );
        console.log("Manual sync was blocked during live setup and continuous replication uploaded the next edit.");

        await putCouchDbDocument(couchDb, dbName, {
            ...initialVersion,
            version: 13,
            used_features: [unknownFeature],
        });
        const observed = await waitForState(
            cli.binary,
            session.cliEnv,
            (state) => state.version === 13 && state.features.includes(unknownFeature) && !state.hasActiveReplicator,
            "the live feature change and Replicator retirement"
        );

        const replicated = await evalObsidianJson<boolean>(
            cli.binary,
            "(async()=>JSON.stringify(!!(await app.plugins.plugins['obsidian-livesync'].core.services.replication.replicate(true))))()",
            session.cliEnv
        );
        if (replicated) throw new Error("An unknown remote feature was admitted for another replication.");
        const acceptedAfterStop = await readFile(fullPath, "utf-8");
        if (acceptedAfterStop !== acceptedContent)
            throw new Error("Previously accepted Vault content changed on stop.");

        await session.app.stop();
        session = undefined;
        session = await startObsidianLiveSyncSession({
            binary,
            cliBinary: cli.binary,
            vault,
            artifactRoot: process.env.E2E_OBSIDIAN_ARTIFACT_ROOT,
        });
        await waitForLiveSyncCoreReady(cli.binary, session.cliEnv);
        const afterRestart = await waitForState(
            cli.binary,
            session.cliEnv,
            (state) => state.version === 13 && state.features.includes(unknownFeature),
            "the remote feature requirement after restart"
        );
        const replicatedAfterRestart = await evalObsidianJson<boolean>(
            cli.binary,
            "(async()=>JSON.stringify(!!(await app.plugins.plugins['obsidian-livesync'].core.services.replication.replicate(true))))()",
            session.cliEnv
        );
        const continuousAfterRestart = await evalObsidianJson<{ requestStatus: string; connected: boolean }>(
            cli.binary,
            [
                "(async()=>{",
                "const core=app.plugins.plugins['obsidian-livesync'].core;",
                "const replicator=core.services.replicator.getActiveReplicator();",
                "const original=replicator.openContinuousReplication;",
                "let completion;",
                "replicator.openContinuousReplication=function(...args){completion=original.apply(this,args);return completion;};",
                "try{",
                "const result=await core.services.replication.startContinuous({trigger:'daemon',interaction:{kind:'forbidden'}});",
                "if(!completion) throw new Error('The continuous provider did not attempt its remote check');",
                "return JSON.stringify({requestStatus:result.status,connected:await completion});",
                "}finally{replicator.openContinuousReplication=original;}",
                "})()",
            ].join(""),
            session.cliEnv
        );
        if (replicatedAfterRestart || continuousAfterRestart.connected !== false)
            throw new Error(
                `Replication resumed after restart despite an unknown remote feature: ${JSON.stringify({ afterRestart, replicatedAfterRestart, continuousAfterRestart })}`
            );
        if ((await readFile(fullPath, "utf-8")) !== acceptedContent)
            throw new Error("Previously accepted Vault content changed after restart.");
        console.log(
            `Active feature change retired the Replicator; the remote declaration refused synchronisation after restart: ${JSON.stringify({ observed, afterRestart })}`
        );
    } finally {
        await session?.app.stop();
        await vault.dispose();
        if (process.env.E2E_OBSIDIAN_KEEP_COUCHDB !== "true") {
            await deleteCouchDbDatabase(couchDb, dbName).catch((error: unknown) => {
                console.warn(error instanceof Error ? error.message : error);
            });
        }
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exit(1);
});
