import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { createSqliteFileValueStore } from "@vrtmrz/value-store/node-sqlite";

type JsonObject = Record<string, unknown>;

type JournalCheckpoint = {
    lastLocalSeq: unknown;
    lastListingStartedAt: unknown;
    journalEpoch: unknown;
    sentIDs: Set<string>;
    sentFiles: Set<string>;
    knownIDs: Set<string>;
    receivedFiles: Set<string>;
};

function isJsonObject(value: unknown): value is JsonObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readSet(value: unknown, field: string): Set<string> {
    assert.ok(isJsonObject(value), `Journal checkpoint field ${field} must be a typed Set`);
    assert.equal(value["__nodeKvType"], "Set", `Journal checkpoint field ${field} must be a typed Set`);
    const values = value["values"];
    assert.ok(Array.isArray(values), `Journal checkpoint field ${field} must contain Set values`);
    assert.ok(
        values.every((entry) => typeof entry === "string"),
        `Journal checkpoint field ${field} must contain strings`
    );
    return new Set(values as string[]);
}

/** Inspect the persisted checkpoint after the CLI has exited, without opening a legacy JSON backup. */
export async function readJournalCheckpoint(database: string): Promise<JournalCheckpoint> {
    const scopeRoot = join(database, ".livesync", "runtime", "scopes");
    const files = await readdir(scopeRoot, { recursive: true });
    for (const relativePath of files) {
        if (basename(relativePath) !== "keyvalue-db.sqlite") continue;
        const store = createSqliteFileValueStore({
            filePath: join(scopeRoot, relativePath),
            prefix: "",
            namespace: "keyvalue-db",
        });
        try {
            const key = (await store.listKeys()).find((candidate) => candidate.includes("bucketsync-checkpoint-"));
            const encoded = key === undefined ? null : await store.getValue(key);
            if (encoded === null) continue;
            const checkpoint: unknown = JSON.parse(encoded);
            assert.ok(isJsonObject(checkpoint), "Expected a Journal checkpoint object");
            return {
                lastLocalSeq: checkpoint["lastLocalSeq"],
                lastListingStartedAt: checkpoint["lastListingStartedAt"],
                journalEpoch: checkpoint["journalEpoch"],
                sentIDs: readSet(checkpoint["sentIDs"], "sentIDs"),
                sentFiles: readSet(checkpoint["sentFiles"], "sentFiles"),
                knownIDs: readSet(checkpoint["knownIDs"], "knownIDs"),
                receivedFiles: readSet(checkpoint["receivedFiles"], "receivedFiles"),
            };
        } finally {
            await store.dispose();
        }
    }
    throw new Error(`Journal checkpoint was not found under ${scopeRoot}`);
}
