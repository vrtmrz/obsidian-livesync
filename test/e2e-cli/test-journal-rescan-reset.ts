import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
    CreateBucketCommand,
    DeleteObjectCommand,
    GetObjectCommand,
    ListObjectsV2Command,
    PutObjectCommand,
    S3Client,
} from "@aws-sdk/client-s3";
import { test } from "node:test";
import { runCli, runCliOrFail, sanitiseCatStdout } from "./helpers/cli.ts";
import { startIsolatedMinio, type IsolatedMinioFixture } from "./helpers/docker.ts";
import { applyRemoteSyncSettings, initSettingsFile } from "./helpers/settings.ts";
import { TempDir } from "./helpers/temp.ts";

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

type CliClient = {
    database: string;
    vault: string;
    settings: string;
    args: string[];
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

async function readJournalCheckpoint(database: string): Promise<JournalCheckpoint> {
    const scopeRoot = join(database, ".livesync", "runtime", "scopes");
    const files = await readdir(scopeRoot, { recursive: true });
    for (const relativePath of files.filter((file) => file.endsWith("keyvalue-db.json"))) {
        const stored: unknown = JSON.parse(await readFile(join(scopeRoot, relativePath), "utf8"));
        if (!isJsonObject(stored)) continue;
        const checkpointEntry = Object.entries(stored).find(([key]) => key.includes("bucketsync-checkpoint-"));
        if (!checkpointEntry || !isJsonObject(checkpointEntry[1])) continue;
        const checkpoint = checkpointEntry[1];
        return {
            lastLocalSeq: checkpoint["lastLocalSeq"],
            lastListingStartedAt: checkpoint["lastListingStartedAt"],
            journalEpoch: checkpoint["journalEpoch"],
            sentIDs: readSet(checkpoint["sentIDs"], "sentIDs"),
            sentFiles: readSet(checkpoint["sentFiles"], "sentFiles"),
            knownIDs: readSet(checkpoint["knownIDs"], "knownIDs"),
            receivedFiles: readSet(checkpoint["receivedFiles"], "receivedFiles"),
        };
    }
    throw new Error(`Journal checkpoint was not found under ${scopeRoot}`);
}

async function listJournalKeys(client: S3Client, bucket: string): Promise<string[]> {
    const result = await client.send(new ListObjectsV2Command({ Bucket: bucket }));
    assert.equal(result.IsTruncated, false, "The disposable RustFS bucket should fit in one listing page");
    return (result.Contents ?? [])
        .flatMap(({ Key }) => (Key && /^\d{13}-docs\.jsonl\.gz$/u.test(Key) ? [Key] : []))
        .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
}

function addedKeys(after: string[], before: string[]): string[] {
    const beforeSet = new Set(before);
    return after.filter((key) => !beforeSet.has(key));
}

async function rekeyJournal(client: S3Client, bucket: string, sourceKey: string, targetKey: string): Promise<void> {
    const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: sourceKey }));
    const body = response.Body;
    assert.ok(body, `Could not read Journal object ${sourceKey}`);
    const bytes = await body.transformToByteArray();
    assert.ok(bytes.length > 0, `Journal object ${sourceKey} was empty`);
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: targetKey, Body: bytes }));
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: sourceKey }));
}

test(
    "journal rescan and reset preserve directional history through isolated RustFS",
    { timeout: 180_000 },
    async () => {
        await using workDir = await TempDir.create("livesync-cli-journal-rescan-reset");
        const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
        const bucket = `livesync-journal-${suffix}`;
        const accessKey = process.env["accessKey"]?.trim() || "minioadmin";
        const secretKey = process.env["secretKey"]?.trim() || "minioadmin";
        let fixture: IsolatedMinioFixture | undefined;
        let s3: S3Client | undefined;

        try {
            const minio = await startIsolatedMinio(accessKey, secretKey);
            fixture = minio;
            const s3Client = new S3Client({
                endpoint: minio.endpoint,
                region: "us-east-1",
                forcePathStyle: true,
                credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
            });
            s3 = s3Client;
            await s3Client.send(new CreateBucketCommand({ Bucket: bucket }));

            const remoteOptions = {
                remoteType: "MINIO" as const,
                minioBucket: bucket,
                minioEndpoint: minio.endpoint,
                minioAccessKey: accessKey,
                minioSecretKey: secretKey,
                encrypt: false,
                enableCompression: false,
            };

            async function createClient(name: string): Promise<CliClient> {
                const root = workDir.join(name);
                const database = join(root, "database");
                const vault = join(root, "vault");
                const settings = join(root, "settings.json");
                await Promise.all([mkdir(database, { recursive: true }), mkdir(vault, { recursive: true })]);
                await initSettingsFile(settings);
                await applyRemoteSyncSettings(settings, remoteOptions);
                return { database, vault, settings, args: [database, "--settings", settings, "--vault", vault] };
            }

            const source = await createClient("source");
            const receiver = await createClient("receiver");
            const runSource = (...args: string[]) => runCliOrFail(...source.args, ...args);
            const runReceiver = (...args: string[]) => runCliOrFail(...receiver.args, ...args);
            const sourcePath = (name: string) => workDir.join(`${name}.source`);

            async function push(client: CliClient, name: string, remotePath: string, content: string): Promise<void> {
                const clientName = client.database.split(/[\\/]/u).at(-2) ?? "client";
                const input = sourcePath(`${clientName}-${name}`);
                await writeFile(input, content);
                await runCliOrFail(...client.args, "push", input, remotePath);
            }

            async function cat(client: CliClient, path: string): Promise<string> {
                return sanitiseCatStdout(await runCliOrFail(...client.args, "cat", path));
            }

            const baselinePath = "e2e/baseline.md";
            const remotePath = "e2e/remote-before-send.md";
            const missedPath = "e2e/missed-by-sender.md";
            const receiverLocalPath = "e2e/receiver-local.md";
            const baseline = "The initial CLI sync establishes the remote Journal history.\n";
            const remoteContent = "This remote change must be received before the rescan send.\n";
            const missedContent = "This local change is deliberately left unsent until rescan.\n";
            const receiverLocalContent = "This local change must wait for an ordinary sync.\n";

            await push(source, "baseline", baselinePath, baseline);
            await runSource("sync");
            await runReceiver("sync");
            assert.equal(
                await cat(receiver, baselinePath),
                baseline,
                "Ordinary sync should transfer the baseline file"
            );

            const beforeKnownOnlyRescan = await listJournalKeys(s3Client, bucket);
            await runSource("journal-rescan", "send");
            assert.deepEqual(
                await listJournalKeys(s3Client, bucket),
                beforeKnownOnlyRescan,
                "Rechecking known local revisions must not upload duplicate Journals"
            );

            await push(receiver, "remote-before-send", remotePath, remoteContent);
            const beforeReceiverSync = await listJournalKeys(s3Client, bucket);
            await runReceiver("sync");
            const beforeSourceRescan = await listJournalKeys(s3Client, bucket);
            const receiverJournalKeys = addedKeys(beforeSourceRescan, beforeReceiverSync);
            assert.ok(receiverJournalKeys.length > 0, "Ordinary sync should upload the receiver's remote change");
            await push(source, "missed-by-sender", missedPath, missedContent);

            const [journalToCorrupt] = receiverJournalKeys;
            assert.ok(journalToCorrupt);
            const journalResponse = await s3Client.send(
                new GetObjectCommand({ Bucket: bucket, Key: journalToCorrupt })
            );
            const journalBody = journalResponse.Body;
            assert.ok(journalBody, `Could not read Journal object ${journalToCorrupt}`);
            const originalJournal = await journalBody.transformToByteArray();
            assert.ok(originalJournal.length > 0, `Journal object ${journalToCorrupt} was empty`);
            const beforeFailedRescan = await readJournalCheckpoint(source.database);
            try {
                await s3Client.send(
                    new PutObjectCommand({
                        Bucket: bucket,
                        Key: journalToCorrupt,
                        Body: Uint8Array.of(0xff, 0xff, 0xff),
                    })
                );
                const failedRescan = await runCli(...source.args, "journal-rescan", "send");
                assert.notEqual(failedRescan.code, 0, "Rescan send should stop when normal receipt fails");
                assert.deepEqual(
                    await listJournalKeys(s3Client, bucket),
                    beforeSourceRescan,
                    "A failed receive must stop rescan send before it uploads local changes"
                );
                const afterFailedRescan = await readJournalCheckpoint(source.database);
                assert.equal(
                    afterFailedRescan.lastLocalSeq,
                    beforeFailedRescan.lastLocalSeq,
                    "A failed receive must not rewind the local send sequence"
                );
                assert.deepEqual(afterFailedRescan.sentFiles, beforeFailedRescan.sentFiles);
                assert.deepEqual(afterFailedRescan.sentIDs, beforeFailedRescan.sentIDs);
            } finally {
                await s3Client.send(
                    new PutObjectCommand({ Bucket: bucket, Key: journalToCorrupt, Body: originalJournal })
                );
            }

            await runSource("journal-rescan", "send");
            assert.equal(
                await cat(source, remotePath),
                remoteContent,
                "Rescan send should receive remote changes first"
            );
            const afterSourceRescan = await listJournalKeys(s3Client, bucket);
            const sourceJournalKeys = addedKeys(afterSourceRescan, beforeSourceRescan);
            assert.ok(sourceJournalKeys.length > 0, "Rescan send should upload the unknown local revision");
            await runSource("journal-rescan", "send");
            assert.deepEqual(
                await listJournalKeys(s3Client, bucket),
                afterSourceRescan,
                "Rechecking the newly sent revision must not upload a duplicate Journal"
            );

            const sourceCheckpoint = await readJournalCheckpoint(source.database);
            assert.ok(sourceCheckpoint.sentFiles.size > 0, "The source should retain sent Journal history");
            assert.ok(sourceCheckpoint.receivedFiles.size > 0, "The source should retain received Journal history");
            assert.ok(sourceCheckpoint.sentIDs.size > 0, "The source should retain sent revision identities");
            assert.ok(sourceCheckpoint.knownIDs.size > 0, "The source should retain known revision identities");
            const beforeSendResetKeys = await listJournalKeys(s3Client, bucket);
            await runSource("journal-reset", "send", "--force");
            assert.deepEqual(
                await listJournalKeys(s3Client, bucket),
                beforeSendResetKeys,
                "Send reset must not alter RustFS"
            );
            const afterSendReset = await readJournalCheckpoint(source.database);
            assert.equal(afterSendReset.lastLocalSeq, 0, "Send reset should rewind only the local send sequence");
            assert.deepEqual(afterSendReset.sentFiles, new Set(), "Send reset should clear sent Journal history");
            assert.deepEqual(afterSendReset.sentIDs, new Set(), "Send reset should clear sent revision identities");
            assert.deepEqual(
                afterSendReset.receivedFiles,
                sourceCheckpoint.receivedFiles,
                "Send reset should retain received Journal history"
            );
            assert.deepEqual(
                afterSendReset.knownIDs,
                sourceCheckpoint.knownIDs,
                "Send reset should retain known revision identities"
            );
            assert.equal(
                afterSendReset.lastListingStartedAt,
                sourceCheckpoint.lastListingStartedAt,
                "Send reset should retain the receive listing checkpoint"
            );
            assert.equal(afterSendReset.journalEpoch, sourceCheckpoint.journalEpoch);
            assert.equal(await cat(source, baselinePath), baseline, "Send reset must preserve the local database");
            assert.equal(
                await cat(source, remotePath),
                remoteContent,
                "Send reset must preserve received database data"
            );
            assert.equal(await cat(source, missedPath), missedContent, "Send reset must preserve sent database data");

            // Simulate a Journal arriving late with a key older than the normal receive window.
            // A full receive rescan must still find and apply it.
            const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
            const lateKeys: string[] = [];
            for (const [index, key] of sourceJournalKeys.entries()) {
                const lateKey = `${String(twoHoursAgo + index).padStart(13, "0")}-docs.jsonl.gz`;
                assert.ok(!afterSourceRescan.includes(lateKey), `Late Journal key ${lateKey} must be unique`);
                await rekeyJournal(s3Client, bucket, key, lateKey);
                lateKeys.push(lateKey);
            }
            const firstLateKey = lateKeys[0];
            assert.ok(firstLateKey, "Rescan send should have created a Journal to replay");
            const receiverBeforeLateRescan = await readJournalCheckpoint(receiver.database);
            assert.ok(
                typeof receiverBeforeLateRescan.lastListingStartedAt === "number",
                "The receiver should have a normal incremental-listing checkpoint"
            );
            const receivedTimestamps = [...receiverBeforeLateRescan.receivedFiles].map((key) =>
                Number(key.slice(0, 13))
            );
            assert.ok(receivedTimestamps.length > 0, "The receiver should already have received a Journal");
            const normalListingLowerBound =
                Math.min(Math.max(...receivedTimestamps), receiverBeforeLateRescan.lastListingStartedAt) -
                60 * 60 * 1000;
            assert.ok(
                Number(firstLateKey.slice(0, 13)) < normalListingLowerBound,
                "The late Journal should be older than the ordinary receive listing window"
            );
            const beforeLateReceive = await runCli(...receiver.args, "cat", missedPath);
            assert.notEqual(beforeLateReceive.code, 0, "The receiver has not processed the late Journal");
            await push(receiver, "receiver-local", receiverLocalPath, receiverLocalContent);
            const beforeReceiveRescan = await listJournalKeys(s3Client, bucket);
            await runReceiver("journal-rescan", "receive");
            assert.deepEqual(
                await listJournalKeys(s3Client, bucket),
                beforeReceiveRescan,
                "Receive rescan must not upload pending local changes"
            );
            assert.equal(
                await cat(receiver, missedPath),
                missedContent,
                "Receive rescan should apply the late Journal"
            );
            assert.equal(await cat(receiver, remotePath), remoteContent);
            assert.equal(await cat(receiver, receiverLocalPath), receiverLocalContent);
            const receiveCheckpoint = await readJournalCheckpoint(receiver.database);
            for (const key of lateKeys) {
                assert.ok(receiveCheckpoint.receivedFiles.has(key), `Receive rescan should checkpoint ${key}`);
            }
            assert.ok(receiveCheckpoint.sentFiles.size > 0, "The receiver has local send history to preserve");
            assert.ok(receiveCheckpoint.receivedFiles.size > 0, "The receiver should record received Journal history");

            const beforeReceiveResetKeys = await listJournalKeys(s3Client, bucket);
            await runReceiver("journal-reset", "receive", "--force");
            assert.deepEqual(
                await listJournalKeys(s3Client, bucket),
                beforeReceiveResetKeys,
                "Receive reset must not alter RustFS"
            );
            const afterReceiveReset = await readJournalCheckpoint(receiver.database);
            assert.deepEqual(
                afterReceiveReset.receivedFiles,
                new Set(),
                "Receive reset should clear received Journal history"
            );
            assert.deepEqual(
                afterReceiveReset.knownIDs,
                new Set(),
                "Receive reset should clear known revision identities"
            );
            assert.equal(
                afterReceiveReset.lastListingStartedAt,
                undefined,
                "Receive reset should clear the listing window"
            );
            assert.deepEqual(
                afterReceiveReset.sentFiles,
                receiveCheckpoint.sentFiles,
                "Receive reset should retain sent Journals"
            );
            assert.deepEqual(
                afterReceiveReset.sentIDs,
                receiveCheckpoint.sentIDs,
                "Receive reset should retain sent revisions"
            );
            assert.equal(afterReceiveReset.lastLocalSeq, receiveCheckpoint.lastLocalSeq);
            assert.equal(afterReceiveReset.journalEpoch, receiveCheckpoint.journalEpoch);
            assert.equal(
                await cat(receiver, missedPath),
                missedContent,
                "Receive reset must preserve the local database"
            );

            const beforeReceiveReplayKeys = await listJournalKeys(s3Client, bucket);
            await runReceiver("journal-rescan", "receive");
            assert.deepEqual(
                await listJournalKeys(s3Client, bucket),
                beforeReceiveReplayKeys,
                "Replaying received history must not upload the receiver's pending local change"
            );
            assert.equal(
                await cat(receiver, missedPath),
                missedContent,
                "Receive replay should preserve applied content"
            );

            await runReceiver("sync");
            const afterReceiverSync = await listJournalKeys(s3Client, bucket);
            assert.ok(
                afterReceiverSync.length > beforeReceiveReplayKeys.length,
                "Ordinary sync should send the pending receiver change after receive-only rescan"
            );

            const beforeBothReset = await readJournalCheckpoint(receiver.database);
            assert.ok(beforeBothReset.sentFiles.size > 0 && beforeBothReset.receivedFiles.size > 0);
            assert.ok(typeof beforeBothReset.journalEpoch === "string" && beforeBothReset.journalEpoch.length > 0);
            const beforeBothResetKeys = await listJournalKeys(s3Client, bucket);
            await runReceiver("journal-reset", "both", "--force");
            assert.deepEqual(
                await listJournalKeys(s3Client, bucket),
                beforeBothResetKeys,
                "Both reset must not alter RustFS"
            );
            const afterBothReset = await readJournalCheckpoint(receiver.database);
            assert.equal(afterBothReset.lastLocalSeq, 0);
            assert.equal(afterBothReset.lastListingStartedAt, undefined);
            assert.deepEqual(afterBothReset.sentFiles, new Set());
            assert.deepEqual(afterBothReset.sentIDs, new Set());
            assert.deepEqual(afterBothReset.receivedFiles, new Set());
            assert.deepEqual(afterBothReset.knownIDs, new Set());
            assert.notEqual(afterBothReset.journalEpoch, beforeBothReset.journalEpoch);
            assert.equal(
                await cat(receiver, baselinePath),
                baseline,
                "Both reset must preserve baseline database data"
            );
            assert.equal(
                await cat(receiver, remotePath),
                remoteContent,
                "Both reset must preserve received database data"
            );
            assert.equal(await cat(receiver, missedPath), missedContent, "Both reset must preserve rescanned data");
            assert.equal(
                await cat(receiver, receiverLocalPath),
                receiverLocalContent,
                "Both reset must preserve local edits"
            );
        } finally {
            s3?.destroy();
            await fixture?.stop();
        }
    }
);
