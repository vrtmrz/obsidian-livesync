import { DoctorRegulation } from "@vrtmrz/livesync-commonlib/compat/common/configForDoc";
import { createHash } from "node:crypto";
import { evalObsidianJson } from "../runner/cli.ts";
import { discoverObsidianCli, requireObsidianBinary } from "../runner/environment.ts";
import {
    assertEqual,
    createE2eObsidianDeviceLocalState,
    initialiseTemporaryDatabase,
    waitForLiveSyncCoreReady,
    waitForLocalDatabaseEntry,
} from "../runner/liveSyncWorkflow.ts";
import { startObsidianLiveSyncSession, type ObsidianLiveSyncSession } from "../runner/session.ts";
import { createTemporaryVault } from "../runner/vault.ts";

const paths = ["stale-known.md", "stale-unknown.md"];
const recoveredPath = "stale-recovered.md";
const legacyPath = "stale-legacy.md";
const movedFrom = "external-before.md";
const movedTo = "external-after.md";
const editedContent = "Edited after moving the note.\n";
const oldContent = "# Note\nKeep\n\nTail\n\nFooter\n";
const newContent = oldContent.replace(
    "Footer\n",
    Array.from({ length: 50 }, (_, index) => `Remote addition ${index}\n`).join("") + "Footer\n"
);

type Branch = { rev: string; content: string; history: string[] };
type FileState = {
    path: string;
    content: string;
    rev: string;
    branches: Branch[];
    provenance: string | null;
    contentHash: string | null;
    contentSize: number | null;
};

async function readState(cliBinary: string, env: NodeJS.ProcessEnv): Promise<FileState[]> {
    return await evalObsidianJson<FileState[]>(
        cliBinary,
        `(async()=>{
            const core=app.plugins.plugins['obsidian-livesync'].core;
            const store=core.services.keyValueDB.openSimpleStore('file-reflection-provenance-v1');
            const states=[];
            for(const path of ${JSON.stringify([...paths, recoveredPath, legacyPath])}){
                const meta=await core.localDatabase.getDBEntryMeta(path,{conflicts:true},true);
                const branches=[];
                for(const rev of [meta._rev,...(meta._conflicts??[])]){
                    const entry=await core.localDatabase.getDBEntry(path,{rev,revs:true},false,true,true);
                    const raw=await core.localDatabase.getRaw(meta._id,{rev,revs:true});
                    branches.push({rev,content:Array.isArray(entry.data)?entry.data.join(''):entry.data,
                        history:raw._revisions.ids.map((id,i)=>(raw._revisions.start-i)+'-'+id)});
                }
                const file=app.vault.getAbstractFileByPath(path);
                states.push({path,content:await app.vault.read(file),rev:meta._rev,branches,
                    provenance:(await store.get(path))?.revision??null,
                    contentHash:(await store.get(path))?.contentHash??null,contentSize:(await store.get(path))?.contentSize??null});
            }
            return JSON.stringify(states);
        })()`,
        env
    );
}

/** Move through the filesystem while the original note is in the real read lock. */
async function moveDuringRead(cli: string, env: NodeJS.ProcessEnv, root: string): Promise<void> {
    const observed = await evalObsidianJson<string>(
        cli,
        `(async()=>{
            const core=app.plugins.plugins['obsidian-livesync'].core;
            const manager=core.serviceModules.storageAccess.vaultManager;
            const source=${JSON.stringify(movedFrom)}, target=${JSON.stringify(movedTo)};
            const fullPath=path=>require('path').join(${JSON.stringify(root)},path);
            const fs=require('fs').promises;
            const current=core.services.setting.currentSettings();
            const previous={batchSave:current.batchSave,batchSaveMinimumDelay:current.batchSaveMinimumDelay,
                batchSaveMaximumDelay:current.batchSaveMaximumDelay};
            await core.services.fileProcessing.commitPendingFileEvents();
            const displayed=await core.localDatabase.getDBEntryMeta(source,{},true);
            const store=core.services.keyValueDB.openSimpleStore('file-reflection-provenance-v1');
            if(!displayed || (await store.get(source))?.revision!==displayed._rev)
                throw new Error('The original file has no confirmed revision.');
            let notification='';
            const refs=[
                app.vault.on('delete',file=>{ if(file.path===source) notification='delete'; }),
                app.vault.on('rename',(_file,oldPath)=>{ if(oldPath===source) notification='rename'; })
            ];
            try {
                Object.assign(current,{batchSave:true,batchSaveMinimumDelay:5,batchSaveMaximumDelay:60});
                if(!manager.shouldBatchSave) throw new Error('Batch Save is disabled.');
                await manager.storageAccess.processReadFile(source,async()=>{
                    await fs.readFile(fullPath(source));
                    await fs.rename(fullPath(source),fullPath(target));
                    await fs.writeFile(fullPath(target),${JSON.stringify(editedContent)});
                    const deadline=Date.now()+10000;
                    while(!notification||app.vault.getAbstractFileByPath(source)||!app.vault.getAbstractFileByPath(target)){
                        if(Date.now()>deadline) throw new Error('Obsidian did not observe the external move.');
                        await new Promise(resolve=>setTimeout(resolve,25));
                    }
                });
                await manager.waitForIdle();
            } finally {
                for(const ref of refs) app.vault.offref(ref);
                Object.assign(current,previous);
            }
            return JSON.stringify(notification);
        })()`,
        env
    );
    console.log(`Obsidian reported ${observed} during the read of the externally moved note.`);
}

/** Check both the visible Vault and its database before and after the same profile restarts. */
async function verifyExternalMove(cli: string, env: NodeJS.ProcessEnv): Promise<void> {
    const state = await evalObsidianJson<{ absent: boolean; deleted: boolean; file: string; database: string }>(
        cli,
        `(async()=>{
            const core=app.plugins.plugins['obsidian-livesync'].core;
            const source=${JSON.stringify(movedFrom)}, target=${JSON.stringify(movedTo)};
            const old=await core.localDatabase.getDBEntryMeta(source,{},true);
            const moved=await core.localDatabase.getDBEntry(target,{},false,true,true);
            return JSON.stringify({absent:!await app.vault.adapter.exists(source),
                deleted:!!(old?.deleted||old?._deleted),file:await app.vault.adapter.read(target),
                database:Array.isArray(moved.data)?moved.data.join(''):moved.data});
        })()`,
        env
    );
    assertEqual(state.absent, true, "The original note reappeared in the Vault.");
    assertEqual(state.deleted, true, "The original note has no database deletion.");
    assertEqual(state.file, editedContent, "The moved note lost its edit.");
    assertEqual(state.database, editedContent, "The database did not retain the moved note's edit.");
}

async function main(): Promise<void> {
    const binary = requireObsidianBinary();
    const cli = discoverObsidianCli();
    if (!cli.binary) throw new Error(`Could not find obsidian-cli. Checked: ${cli.checked.join(", ")}`);
    const cliBinary = cli.binary;
    const vault = await createTemporaryVault("obsidian-livesync-stale-file-");
    let session: ObsidianLiveSyncSession | undefined;
    try {
        session = await startObsidianLiveSyncSession({
            binary,
            cliBinary,
            vault,
            pluginData: {
                doctorProcessedVersion: DoctorRegulation.version,
                isConfigured: false,
                liveSync: false,
                remoteType: "",
                couchDB_URI: "http://127.0.0.1:5984",
                couchDB_DBNAME: "stale-file-restart",
                notifyThresholdOfRemoteStorageSize: -1,
                periodicReplication: false,
                syncAfterMerge: false,
                syncOnEditorSave: false,
                syncOnFileOpen: false,
                syncOnSave: false,
                syncOnStart: false,
                disableMarkdownAutoMerge: false,
                resolveConflictsByNewerFile: false,
                checkConflictOnlyOnOpen: true,
                showMergeDialogOnlyOnActive: true,
            },
            localStorageEntries: createE2eObsidianDeviceLocalState(vault.name),
        });
        await initialiseTemporaryDatabase(cliBinary, session.cliEnv, vault.name);
        await waitForLiveSyncCoreReady(cliBinary, session.cliEnv);
        await evalObsidianJson(
            cliBinary,
            `(async()=>{
            for(const path of ${JSON.stringify([...paths, recoveredPath, legacyPath, movedFrom])}) await app.vault.create(path,${JSON.stringify(oldContent)});
            return JSON.stringify(true);
        })()`,
            session.cliEnv
        );
        for (const path of [...paths, recoveredPath, legacyPath, movedFrom])
            await waitForLocalDatabaseEntry(cliBinary, session.cliEnv, path);
        await moveDuringRead(cliBinary, session.cliEnv, vault.path);
        await verifyExternalMove(cliBinary, session.cliEnv);

        // Drain real Vault events before creating a persisted pending-event fixture.
        // The DB advances without reflecting it in the Vault, as on an offline device.
        const fixture = await evalObsidianJson<{
            current: string[];
            original: string[];
            recovered: string;
            legacy: string;
        }>(
            cliBinary,
            `(async()=>{
            const core=app.plugins.plugins['obsidian-livesync'].core;
            const store=core.services.keyValueDB.openSimpleStore('file-reflection-provenance-v1');
            await core.services.fileProcessing.commitPendingFileEvents();
            const snapshot=[], current=[], original=[];
            for(const [index,path] of ${JSON.stringify(paths)}.entries()){
                const meta=await core.localDatabase.getDBEntryMeta(path,{},true);
                const file=await core.storageAccess.getFileStub(path);
                const data=new Blob([${JSON.stringify(newContent)}],{type:'text/plain'});
                const result=await core.localDatabase.putDBEntry({...meta,data,mtime:file.stat.mtime+60000,
                    size:data.size,children:[]},false,meta._rev);
                if(!result?.ok) throw new Error('Could not advance '+path);
                let currentRev=result.rev;
                if(index===0){
                    const record=await store.get(path);
                    if(record?.revision!==meta._rev || !record.contentHash) throw new Error('Initial save did not record content evidence');
                    // Advance beyond the local retention limit without reflecting the incoming bytes.
                    let raw=await core.localDatabase.getRaw(meta._id,{rev:currentRev});
                    for(let update=0;update<100;update++){
                        const next=await core.localDatabase.putRaw({...raw,mtime:raw.mtime+1});
                        currentRev=next.rev; raw={...raw,_rev:currentRev,mtime:raw.mtime+1};
                    }
                    let pruned=false;
                    try { await core.localDatabase.getRaw(meta._id,{rev:meta._rev}); }
                    catch(error) { if(error.status!==404) throw error; pruned=true; }
                    if(!pruned) throw new Error('The recorded revision was not pruned');
                } else await store.delete(path);
                current.push(currentRev); original.push(meta._rev);
                snapshot.push({type:'CHANGED',key:'CHANGED-'+path,args:{file}});
            }
            const recovered=${JSON.stringify(recoveredPath)};
            const recoveredMeta=await core.localDatabase.getDBEntryMeta(recovered,{},true);
            await store.delete(recovered);
            const legacy=${JSON.stringify(legacyPath)};
            const legacyMeta=await core.localDatabase.getDBEntryMeta(legacy,{},true);
            await store.set(legacy,{revision:legacyMeta._rev});
            await core.kvDB.set('storage-event-manager-snapshot',snapshot);
            return JSON.stringify({current,original,recovered:recoveredMeta._rev,legacy:legacyMeta._rev});
        })()`,
            session.cliEnv
        );
        await session.app.stop();
        session = undefined;

        session = await startObsidianLiveSyncSession({ binary, cliBinary, vault });
        await waitForLiveSyncCoreReady(cliBinary, session.cliEnv);
        await verifyExternalMove(cliBinary, session.cliEnv);
        const [known, unknown, recovered, legacy] = await readState(cliBinary, session.cliEnv);
        assertEqual(known.rev, fixture.current[0], "An unchanged stale file created a revision during restart.");
        assertEqual(known.branches.length, 1, "An unchanged stale file created a conflict.");
        assertEqual(known.content, newContent, "The newer DB content was not reflected after suppressing the save.");
        assertEqual(known.provenance, fixture.current[0], "The reflected revision was not recorded.");
        assertEqual(unknown.branches.length, 2, "Unknown local content was not preserved as a conflict.");
        assertEqual(unknown.content, oldContent, "Unknown local content was overwritten.");
        const independent = unknown.branches.find((branch) => branch.content === oldContent);
        if (!independent) throw new Error("The old local content is missing from the current branches.");
        assertEqual(independent.history.length, 1, "Unknown content was attached to an inferred ancestor.");
        if (independent.rev === fixture.original[1]) throw new Error("The historical root was reused.");
        if (!unknown.branches.some((branch) => branch.content === newContent)) {
            throw new Error("The remote additions were lost.");
        }
        assertEqual(recovered.rev, fixture.recovered, "Unchanged recovery added a database revision.");
        assertEqual(recovered.branches.length, 1, "Unchanged recovery created a conflict.");
        assertEqual(recovered.content, oldContent, "Unchanged recovery modified the Vault file.");
        assertEqual(recovered.provenance, fixture.recovered, "Start-up did not recover missing file provenance.");

        const oldHash = `sha256:${createHash("sha256").update(oldContent).digest("hex")}`;
        const newHash = `sha256:${createHash("sha256").update(newContent).digest("hex")}`;
        assertEqual(known.contentHash, newHash, "Reflection did not record the incoming bytes.");
        assertEqual(recovered.contentHash, oldHash, "Recovered provenance lacks verified content evidence.");
        assertEqual(legacy.rev, fixture.legacy, "Legacy upgrade created a database revision.");
        assertEqual(legacy.content, oldContent, "Legacy upgrade changed storage.");
        assertEqual(legacy.contentHash, oldHash, "Legacy provenance was not upgraded after exact verification.");
        assertEqual(legacy.contentSize, Buffer.byteLength(oldContent), "Legacy provenance has the wrong byte length.");

        const legacySnapshotTimeoutMs = Number(process.env.E2E_OBSIDIAN_LOCAL_DB_TIMEOUT_MS ?? 15000);
        const legacySnapshotConsumed = await evalObsidianJson<boolean>(
            cliBinary,
            `(async()=>{
                const core=app.plugins.plugins['obsidian-livesync'].core;
                const key='storage-event-manager-snapshot';
                const deadline=Date.now()+${legacySnapshotTimeoutMs};
                while(Date.now()<deadline){
                    if((await core.kvDB.get(key))===undefined) return JSON.stringify(true);
                    await new Promise(resolve=>setTimeout(resolve,25));
                }
                return JSON.stringify(false);
            })()`,
            session.cliEnv
        );
        assertEqual(
            legacySnapshotConsumed,
            true,
            "The legacy storage-event snapshot was not consumed after restart recovery."
        );

        const receivedRevision = await evalObsidianJson<string>(
            cliBinary,
            `(async()=>{
                const core=app.plugins.plugins['obsidian-livesync'].core;
                const path=${JSON.stringify(recoveredPath)};
                const meta=await core.localDatabase.getDBEntryMeta(path,{},true);
                const file=await core.storageAccess.getFileStub(path);
                const data=new Blob([${JSON.stringify(newContent)}],{type:'text/plain'});
                const result=await core.localDatabase.putDBEntry({...meta,data,mtime:file.stat.mtime+60000,
                    size:data.size,children:[]},false,meta._rev);
                if(!result?.ok) throw new Error('Could not advance '+path);
                if(!await core.fileHandler.dbToStorage(path,path,false)) throw new Error('Could not reflect '+path);
                return JSON.stringify(result.rev);
            })()`,
            session.cliEnv
        );
        const [, , received] = await readState(cliBinary, session.cliEnv);
        assertEqual(received.rev, receivedRevision, "Incoming revision was not retained.");
        assertEqual(received.branches.length, 1, "Incoming revision created a conflict after recovery.");
        assertEqual(received.content, newContent, "Incoming revision was not reflected after recovery.");
        assertEqual(received.provenance, receivedRevision, "Incoming reflection did not record its revision.");

        await evalObsidianJson(
            cliBinary,
            `(async()=>{
            const core=app.plugins.plugins['obsidian-livesync'].core;
            const path=${JSON.stringify(paths[1])};
            await core.services.keyValueDB.openSimpleStore('file-reflection-provenance-v1').delete(path);
            if(!await core.fileHandler.storeFileToDB(path)) throw new Error('Repeated save failed');
            await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath(${JSON.stringify(paths[0])}));
            await core.services.conflict.resolve(path);
            return JSON.stringify(true);
        })()`,
            session.cliEnv
        );
        const [, repeated] = await readState(cliBinary, session.cliEnv);
        assertEqual(
            repeated.branches
                .map((branch) => branch.rev)
                .sort()
                .join(","),
            unknown.branches
                .map((branch) => branch.rev)
                .sort()
                .join(","),
            "Losing provenance and reprocessing added or auto-merged a branch."
        );
        await evalObsidianJson(
            cliBinary,
            `(async()=>{
                const core=app.plugins.plugins['obsidian-livesync'].core;
                core.settings.resolveConflictsByNewerFile=true;
                await core.services.conflict.resolve(${JSON.stringify(paths[1])});
                return JSON.stringify(true);
            })()`,
            session.cliEnv
        );
        const [, resolved] = await readState(cliBinary, session.cliEnv);
        assertEqual(resolved.branches.length, 1, "The explicit newer-file option did not resolve the conflict.");
        assertEqual(resolved.content, newContent, "The newer-file option did not reflect the newer DB version.");
        console.log(
            "Stale-file restart: pruned revision recognised from persisted content evidence; legacy provenance upgraded; missing unchanged provenance recovered; later update reflected; unknown content preserved; explicit newer-file resolution retained."
        );
    } finally {
        if (session) await session.app.stop();
        await vault.dispose();
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exitCode = 1;
});
