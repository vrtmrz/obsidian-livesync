import { evalObsidianJson } from "../runner/cli.ts";
import type { Page } from "playwright";

export const conflictDialogPath = "conflict-dialog-policy.md";
export const baseContent = "Conflict dialogue policy\n\nShared base.\n";
export const uiTimeoutMs = Number(process.env.E2E_OBSIDIAN_CONFLICT_DIALOG_TIMEOUT_MS ?? 10000);

const path = conflictDialogPath;

export function conflictDialogue(page: Page, targetPath?: string) {
    const dialogues = page.locator(".modal-container").filter({
        has: page.locator(".modal-title").filter({ hasText: "Conflicting changes" }),
    });
    return targetPath === undefined ? dialogues : dialogues.filter({ hasText: targetPath });
}

export type StoredRevisionPath = { path: string; rev: string };

export type ConflictFixture = {
    currentRev: string;
    currentParentRev?: string;
    conflicts: string[];
};

export async function createAndOpenBaseFile(cliBinary: string, env: NodeJS.ProcessEnv, targetPath = path): Promise<void> {
    await evalObsidianJson<unknown>(
        cliBinary,
        [
            "(async()=>{",
            `const path=${JSON.stringify(targetPath)};`,
            `const content=${JSON.stringify(baseContent)};`,
            "let file=app.vault.getAbstractFileByPath(path);",
            "if(!file) file=await app.vault.create(path,content);",
            "await app.workspace.getLeaf(false).openFile(file);",
            "return JSON.stringify({ok:true});",
            "})()",
        ].join(""),
        env
    );
}

export async function createManualConflict(
    cliBinary: string,
    env: NodeJS.ProcessEnv,
    baseRev: string,
    versions: readonly (string | { path: string; content: string })[],
    targetPath = path
): Promise<ConflictFixture> {
    return await evalObsidianJson<ConflictFixture>(
        cliBinary,
        [
            "(async()=>{",
            `const path=${JSON.stringify(targetPath)};`,
            `const baseRev=${JSON.stringify(baseRev)};`,
            `const versions=${JSON.stringify(versions)};`,
            "const core=app.plugins.plugins['obsidian-livesync'].core;",
            "const id=await core.services.path.path2id(path);",
            "for(const [index,version] of versions.entries()){",
            "  const {path:storedPath,content}=typeof version==='string'?{path,content:version}:version;",
            "  if(await core.services.path.path2id(storedPath)!==id) throw new Error(`Different document ID for ${storedPath}`);",
            "  const blob=new Blob([content],{type:'text/plain'});",
            "  const now=Date.now()+index;",
            "  const result=await core.localDatabase.putDBEntry({",
            "    _id:id,path:storedPath,data:blob,ctime:now,mtime:now,",
            "    size:(await blob.arrayBuffer()).byteLength,children:[],",
            "    datatype:'plain',type:'plain',eden:{},",
            "  },false,baseRev);",
            "  if(!result?.ok) throw new Error(`Could not create conflict branch: ${path}`);",
            "}",
            "const meta=await core.localDatabase.getDBEntryMeta(path,{conflicts:true},true);",
            "if(!meta?._rev||!meta._conflicts?.length){",
            "  throw new Error(`Conflict fixture did not produce multiple live leaves: ${path}`);",
            "}",
            "return JSON.stringify({currentRev:meta._rev,conflicts:meta._conflicts});",
            "})()",
        ].join(""),
        env
    );
}

export async function readConflictFixture(
    cliBinary: string,
    env: NodeJS.ProcessEnv,
    targetPath = path
): Promise<ConflictFixture> {
    return await evalObsidianJson<ConflictFixture>(
        cliBinary,
        [
            "(async()=>{",
            `const path=${JSON.stringify(targetPath)};`,
            "const core=app.plugins.plugins['obsidian-livesync'].core;",
            "const meta=await core.localDatabase.getDBEntryMeta(path,{conflicts:true,revs:true},true);",
            "if(!meta?._rev){",
            "  throw new Error(`Could not read the conflict fixture: ${path}`);",
            "}",
            "const revisions=meta._revisions;",
            "const currentParentRev=revisions?.ids?.length>1",
            "  ? `${revisions.start-1}-${revisions.ids[1]}`",
            "  : undefined;",
            "return JSON.stringify({currentRev:meta._rev,currentParentRev,conflicts:meta._conflicts??[]});",
            "})()",
        ].join(""),
        env
    );
}

export async function waitForConflictCount(
    cliBinary: string,
    env: NodeJS.ProcessEnv,
    expectedConflictCount: number,
    targetPath = path
): Promise<ConflictFixture> {
    const deadline = Date.now() + uiTimeoutMs;
    let fixture = await readConflictFixture(cliBinary, env, targetPath);
    while (fixture.conflicts.length !== expectedConflictCount && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        fixture = await readConflictFixture(cliBinary, env, targetPath);
    }
    if (fixture.conflicts.length !== expectedConflictCount) {
        throw new Error(
            `Expected ${expectedConflictCount + 1} live version(s), but found ${fixture.conflicts.length + 1}: ${JSON.stringify(fixture)}`
        );
    }
    return fixture;
}

export async function waitForConflictChecks(cliBinary: string, env: NodeJS.ProcessEnv): Promise<void> {
    await evalObsidianJson<unknown>(
        cliBinary,
        [
            "(async()=>{",
            "const core=app.plugins.plugins['obsidian-livesync'].core;",
            "await core.services.conflict.ensureAllProcessed();",
            "return JSON.stringify({ok:true});",
            "})()",
        ].join(""),
        env
    );
}


export async function readStoredRevisionPaths(
    cliBinary: string,
    env: NodeJS.ProcessEnv,
    targetPath: string,
    revisions: string[]
): Promise<StoredRevisionPath[]> {
    return await evalObsidianJson(
        cliBinary,
        [
            "(async()=>{",
            `const path=${JSON.stringify(targetPath)};`,
            `const revisions=${JSON.stringify(revisions)};`,
            "const core=app.plugins.plugins['obsidian-livesync'].core;",
            "const id=await core.services.path.path2id(path);",
            "return JSON.stringify(await Promise.all(revisions.map(async (rev)=>({rev,path:(await core.localDatabase.getRaw(id,{rev})).path}))));",
            "})()",
        ].join(""),
        env
    );
}
