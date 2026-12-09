---
date: 2026-12-09
commonlib-version: "0.9.1"
self-hosted-livesync-version: "1.0.53"
status: accepted
---

# Coordinated Garbage Collection (CouchDB): Documents, Pins, and Outlook

## Scope and Authority

This technical reference documents the persisted document shapes, Pin lifecycle,
and design outlook for Coordinated Garbage Collection on CouchDB remotes. The
executable authority for schema validation, generation admission, and
collection execution is `@vrtmrz/livesync-commonlib`.

User-facing setup and operations are documented in
[Coordinated Garbage Collection](../settings.md#coordinated-garbage-collection-couchdb-only)
and [Troubleshooting](../troubleshooting.md#the-database-remains-large-after-files-are-deleted).

## Document Families

Coordinated Garbage Collection uses three document groups on the remote CouchDB
database and two private document groups in each enrolled device's local
PouchDB database.

| Location | Identifier | Replicated | Purpose |
| --- | --- | --- | --- |
| Remote | `/sys:gc:control-v1` | Yes | Authoritative generation counter, enrolled membership, and active collection lock |
| Remote | `_local/livesync-gc-pin-v1-summary-<identity>` | No | Required retained Metadata references for one enrolled physical database |
| Remote | `_local/livesync-gc-pin-v1-history-<identity>` | No | Best-effort, seven-day retained Metadata references superseded from a member's Summary Pin |
| Remote | `h:...` (tombstone) | Yes | Logical Chunk deletion carrying `gcGeneration` so lagging devices reject it until explicit Catch-up |
| Local | `_local/livesync-gc-applied-v1` | No | Durable remote binding, applied generation, confirmed push sequence, and active collection reservation |
| Local | `_local/livesync-gc-plan:<runId>:<page>` and `:head` | No | Durable paged candidate list and completion header owned by the collecting database |

`<identity>` in remote Pin identifiers is
`encodeURIComponent(JSON.stringify([deviceId, databaseId]))`.

## Concrete Document Examples

### Remote Control Document (`/sys:gc:control-v1`)

The `/sys:` namespace is reserved for replicated system documents and is
rejected by ordinary file-entry paths. The control document moves across three
states: `open`, `preparing`, and `deleting`.

#### `open` state

```json
{
  "_id": "/sys:gc:control-v1",
  "_rev": "2-9a1b2c3d4e5f",
  "state": "open",
  "completedGeneration": 1,
  "members": [
    {
      "deviceId": "node-desktop-01",
      "databaseId": "db-incarnation-aaa"
    },
    {
      "deviceId": "node-mobile-02",
      "databaseId": "db-incarnation-bbb"
    }
  ]
}
```

#### `preparing` state

While `state` is `preparing`, the owning member is scanning live Metadata,
reading retained references, and writing its local deletion plan before
deleting any Chunk.

```json
{
  "_id": "/sys:gc:control-v1",
  "_rev": "3-1f2e3d4c5b6a",
  "state": "preparing",
  "completedGeneration": 1,
  "members": [
    {
      "deviceId": "node-desktop-01",
      "databaseId": "db-incarnation-aaa"
    },
    {
      "deviceId": "node-mobile-02",
      "databaseId": "db-incarnation-bbb"
    }
  ],
  "owner": {
    "deviceId": "node-desktop-01",
    "databaseId": "db-incarnation-aaa"
  },
  "runId": "run-7c8d9e0f",
  "targetGeneration": 2
}
```

#### `deleting` state

Once the local plan header is durable and the remote database's `update_seq`
still matches `header.sequence`, the owner transitions the remote control
document to `deleting` with the fixed `pages` count so an interrupted run can
resume from its durable local plan without re-scanning.

```json
{
  "_id": "/sys:gc:control-v1",
  "_rev": "4-6a5b4c3d2e1f",
  "state": "deleting",
  "completedGeneration": 1,
  "members": [
    {
      "deviceId": "node-desktop-01",
      "databaseId": "db-incarnation-aaa"
    },
    {
      "deviceId": "node-mobile-02",
      "databaseId": "db-incarnation-bbb"
    }
  ],
  "owner": {
    "deviceId": "node-desktop-01",
    "databaseId": "db-incarnation-aaa"
  },
  "runId": "run-7c8d9e0f",
  "targetGeneration": 2,
  "pages": 2
}
```

### Remote Pin Documents (`_local/livesync-gc-pin-v1-*`)

Pin documents are stored as CouchDB `_local/` records so they do not replicate
into every device's local database. Because CouchDB's `_local/` documents bypass
ordinary replication encryption and Metadata IDs can contain file paths, Pin
payloads are encrypted with HKDF using the connection's passphrase and Security
Seed whenever E2EE is enabled.

#### Summary Pin (unencrypted remote)

```json
{
  "_id": "_local/livesync-gc-pin-v1-summary-%5B%22node-desktop-01%22%2C%22db-incarnation-aaa%22%5D",
  "_rev": "0-4",
  "remoteId": "[\"remote-uuid-1234\",1765000000000]",
  "refs": [
    { "id": "notes/project.md", "rev": "5-abc123" },
    { "id": "notes/conflict.md", "rev": "3-def456" }
  ]
}
```

#### History Pin (unencrypted remote)

```json
{
  "_id": "_local/livesync-gc-pin-v1-history-%5B%22node-desktop-01%22%2C%22db-incarnation-aaa%22%5D",
  "_rev": "0-2",
  "remoteId": "[\"remote-uuid-1234\",1765000000000]",
  "refs": [
    {
      "id": "notes/project.md",
      "rev": "4-987654",
      "expiresAt": 1765843200000
    }
  ]
}
```

#### Encrypted Pin (when E2EE is enabled)

When encryption is enabled, `refs` is omitted and replaced by `ciphertext`,
which encodes the JSON array shown above:

```json
{
  "_id": "_local/livesync-gc-pin-v1-summary-%5B%22node-desktop-01%22%2C%22db-incarnation-aaa%22%5D",
  "_rev": "0-4",
  "remoteId": "[\"remote-uuid-1234\",1765000000000]",
  "ciphertext": "<hkdf-encrypted-json-array>"
}
```

### Remote Chunk Tombstone

Each collected Chunk is deleted with `_deleted: true` and stamped with
`gcGeneration` equal to `targetGeneration`:

```json
{
  "_id": "h:0123456789abcdef",
  "_rev": "2-778899aabbcc",
  "_deleted": true,
  "gcGeneration": 2
}
```

### Local Position Document (`_local/livesync-gc-applied-v1`)

Each physical local database records its private remote binding (where
`remoteId` is `JSON.stringify([physicalDatabaseId, milestone.created])`),
applied generation, confirmed push sequence, and any in-progress Catch-up or
collection reservation. Although the schema allows both `applyingGeneration`
and `activeRun` to be typed on the same record, normal write paths do not
retain both simultaneously.

#### During Catch-up (`applyingGeneration`)

```json
{
  "_id": "_local/livesync-gc-applied-v1",
  "_rev": "0-8",
  "deviceId": "node-desktop-01",
  "databaseId": "db-incarnation-aaa",
  "remoteId": "[\"remote-uuid-1234\",1765000000000]",
  "lastAppliedGC": 1,
  "applyingGeneration": 2,
  "lastConfirmedPushSeq": 148
}
```

#### During an owned collection (`activeRun`)

```json
{
  "_id": "_local/livesync-gc-applied-v1",
  "_rev": "0-9",
  "deviceId": "node-desktop-01",
  "databaseId": "db-incarnation-aaa",
  "remoteId": "[\"remote-uuid-1234\",1765000000000]",
  "lastAppliedGC": 1,
  "lastConfirmedPushSeq": 148,
  "activeRun": {
    "remoteId": "[\"remote-uuid-1234\",1765000000000]",
    "runId": "run-7c8d9e0f"
  }
}
```

Optional fields (`applyingGeneration`, `lastConfirmedPushSeq`, and `activeRun`)
are present only while applicable. A database holding `activeRun` refuses
ordinary local database resets so an unfinished collection owned by that
incarnation can still be resumed.

### Local Deletion Plan Documents (`_local/livesync-gc-plan:<runId>:*`)

Candidate Chunks are written in bounded pages before the remote control
document enters `deleting`. When a page finishes deletion, its `candidates`
array is cleared to `[]` and `done: true` is recorded so a resumed run skips
already processed pages without re-creating the plan.

#### Unprocessed plan page (`_local/livesync-gc-plan:<runId>:0`)

```json
{
  "_id": "_local/livesync-gc-plan:run-7c8d9e0f:0",
  "_rev": "0-1",
  "candidates": [
    { "id": "h:0123456789abcdef", "rev": "1-112233445566" },
    { "id": "h:fedcba9876543210", "rev": "1-665544332211" }
  ]
}
```

#### Completed plan page (`_local/livesync-gc-plan:<runId>:0`)

```json
{
  "_id": "_local/livesync-gc-plan:run-7c8d9e0f:0",
  "_rev": "0-2",
  "candidates": [],
  "done": true
}
```

#### Plan header (`_local/livesync-gc-plan:<runId>:head`)

```json
{
  "_id": "_local/livesync-gc-plan:run-7c8d9e0f:head",
  "_rev": "0-1",
  "pages": 2,
  "sequence": 148
}
```

## Summary Pin and History Pin Behaviour

Enrolled devices publish Pins to CouchDB only while the remote control document
is in the `open` state, the local position's `remoteId` matches the connected
remote, its `databaseId` matches the physical local database, and its
`(deviceId, databaseId)` pair is enrolled in the control document's `members`
list.

| Aspect | Summary Pin | History Pin |
| --- | --- | --- |
| Contributor requirement | `required` | `best-effort` |
| Content | Current non-deleted Metadata winner and conflict leaf `{ id, rev }` pairs in the member's local database | `{ id, rev, expiresAt }` pairs which disappeared from that member's previous Summary Pin |
| Retention window | Until superseded by the next Summary Pin publication | Seven days (`7 * 24 * 60 * 60 * 1000` ms) from supersession |
| Missing or unreadable behaviour | Marks contribution `partial` and blocks collection from deleting Chunks (fail-closed) | Marks contribution `partial` without blocking collection; expired entries (`expiresAt <= now`) are ignored and pruned on update |
| Purpose | Protects Chunks still required by offline or lagging enrolled devices, including conflict branches | Gives recent superseded revisions a bounded seven-day grace period for Document History inspection and conflict diagnosis |

When a member publishes a new Summary Pin, it attempts to append any
`{ id, rev }` pair present in its previous Summary Pin and absent from the new
scan to its History Pin with an expiry seven days in the future. If nothing was
superseded, it still attempts to prune already expired entries from its History
Pin. Because History Pin maintenance is best-effort, a failure during History
Pin update or pruning is logged without failing the Summary Pin publication.

## Future Outlook

### Time-Bucket Thinning for History Pins

At present, `selectRetainedHistory` in Commonlib's `pinStore.ts` retains the
latest unexpired entry for every superseded `{ id, rev }` pair within the
seven-day retention window. Under rapid, repeated edits to the same document,
a member's History Pin can accumulate many closely spaced revisions.

A planned refinement is time-bucket thinning inside `selectRetainedHistory`
(for example, retaining at most one representative revision per document per
ten-minute window once revisions age beyond immediate edits, while keeping the
latest superseded revision). Because thinning can be applied purely at
History Pin publication time using the existing `{ id, rev, expiresAt }`
entries, it requires no change to the remote Pin document format or the
collector's admission contract.
