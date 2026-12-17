# Document History Revision Restoration

## Status

Implemented for ordinary Vault files, including branch selection and restoration of logical deletion.

## Problem and scope

This document uses the independent revision properties defined under
[Revision](../glossary.md#revision) and the general state model in
[Conflict resolution and revision provenance](../specs_conflict_resolution.md).

Before the current restoration implementation, Document History could
reconstruct an available historical revision from its Chunks and write that
content to the Vault through **Back to this revision**. That action wrote
directly through the storage adapter. It did not create a new Metadata revision,
clear a logical deletion through a successor, or record which database revision
produced the restored Vault file.

That left a logically deleted Metadata document at `deleted: true` after the
file had returned to the Vault. A later ordinary Vault save could create a
non-deleted successor, but restoration needed to succeed without depending on
an unrelated later file event.

Document History opens on the current PouchDB winner. When a document has
unresolved conflicts, the branch selector also offers each current conflict
leaf. Selecting a branch or a revision only changes what the dialogue displays.

Applying a current leaf reflects that exact revision to the Vault. Restoring a
past revision creates a child of the winner observed at restoration time.
The selected revision supplies the content or logical deletion. Other conflict
leaves remain available. A readable logical deletion also offers recovery of
its retained content as a new, non-deleted revision.

## Evidence

A real-Obsidian exercise before the current restoration implementation created
a Markdown document, removed it through the Vault API, and waited for LiveSync
to store a logical-deletion successor. The Metadata retained all referenced
Chunks, and Document History could reconstruct the deleted content.

Selecting the historical **Back to this revision** action restored the file and its exact bytes to the
Vault. The local database nevertheless retained the same deleted current
revision after file processing had settled. An additional ordinary Vault save
then created a new non-deleted successor. This historical reproduction showed
that content reconstruction worked while the database-aware restoration step
was missing.

## Revision-tree decision

The selected historical revision is the content source. It is not necessarily
a current leaf and is not used as the parent of the new write.

At the time of the restoration operation, LiveSync reads the current PouchDB
winner. The new revision is written as a child of that exact winner revision
and contains the selected historical content with no logical-deletion marker.

For an unconflicted logical deletion:

```text
A -- D (logically deleted winner) -- R (non-deleted restored successor)
```

For an existing conflict:

```text
A -- W (winner) -- R (restored successor)
 \
  C (existing conflict remains current)
```

Advancing the winner branch is the ordinary meaning of reverting its content.
The previous winner remains in revision history, while every other conflict
leaf remains available for conflict resolution. Restoration does not
manufacture an additional independent branch merely to retain the previous
winner as another current conflict.

Use the Inspector to discard a conflict branch. While History is open, any
database change to that document adds a notice to the file information. The
selected revision and its preview stay on screen, including when the last
conflict disappears. Reopening History shows the updated branches.

## Persistence and reflection order

Restoration performs these steps in order:

1. read and reconstruct the exact selected historical revision;
2. read the current winner and use its exact revision as the write base;
3. create Chunks and conditionally write a new non-deleted Metadata revision
   containing the selected content below that exact winner;
4. obtain the exact created revision from the database write;
5. reflect that exact revision to the Vault; and
6. record the reflected revision as the device-local file provenance.

The database write precedes Vault reflection. If the database write fails, the
Vault remains unchanged. If the new revision is stored but Vault reflection
fails, the restored revision remains in database history and the operation
reports that persistence completed without successful reflection. It does not
remove the new revision in an attempted rollback. Concurrent database activity
may subsequently change whether that stored revision is a current leaf or the
winner.

The new Metadata keeps the current document's creation time, records the
restoration as a new modification, and derives its size and type from the
reconstructed bytes. Reusing the historical modification time would make an
explicit present-day restoration appear older than concurrent changes and
would interact poorly with modification-time policies.

### Restoration state transition

The selected historical revision `H` supplies content, the winner `W` supplies
the conditional write base, and `R` is the non-deleted restored revision. These
are operation roles; winner, Vault-matching, and displayed remain independent
properties.

| Stage                        | Content source | Winner                                       | Vault relationship                                                   |
| ---------------------------- | -------------- | -------------------------------------------- | -------------------------------------------------------------------- |
| Before restoration           | `H`            | current winner `W`                           | unchanged                                                            |
| After the conditional write  | `H`            | `R` immediately after writing                | Vault state and displayed provenance remain unchanged                |
| After exact Vault reflection | `H`            | normally `R`; concurrent activity may differ | `R` is Vault-matching and displayed                                  |
| After a reflection failure   | `H`            | depends on subsequent database activity      | `R` is stored. Inspect the file to determine the Vault state.        |

## Conflicts and concurrent changes

Existing conflict leaves are never deleted by restoration. When conflicts
remain after the new revision is written, LiveSync keeps the ordinary conflict
indicator and conflict-resolution workflow available. The interface explains
that historical restoration advances the current winner and preserves the other versions.

Document History does not perform a separate comparison with the winner which
was current when the dialogue opened. The conditional exact-base write uses an
ordinary PouchDB new edit. If that base is no longer a writable current leaf,
PouchDB rejects the write and the dialogue reports that the revision tree
changed and the operation should be retried. If the base remains current while
another conflict leaf appears, the write may succeed and both leaves remain
available.

Commonlib's existing `storeWithBaseRevision` operation cannot provide this
condition. Its force-write behaviour intentionally uses `new_edits: false` so
that conflict-preservation workflows can create a branch from a supplied
ancestor. The restoration path therefore uses a separate
`storeWithLiveBaseRevision` operation. That operation writes below the supplied
current leaf with ordinary PouchDB revision checking and never falls back to
the force path.

The action must not silently fall back to an unbased write after an exact-base
failure.

## History presentation boundary

The active-file command, file picker, Inspector and Vault history open the same
dialogue. Vault history also supplies the selected revision. The dialogue
receives operations bound to the document ID and file path. Copy uses the Vault
writer supplied by the plug-in. The file handler owns Vault reflection, its
storage protections, and device-local provenance updates. History closes when
the handler has processed the request. A failed reflection after a new revision
was stored reports that revision so the user can inspect it.

The branch selector appears only for unresolved conflicts. The slider, search
and diff navigation use the available ancestry of the selected leaf. Diff
highlighting compares consecutive available revisions of that branch. A
compacted revision cannot provide a body. Switching branches invalidates any
outstanding preview and search results.

| Selected state | Explicit action | Database and local result |
| --- | --- | --- |
| Current leaf with content | Apply to Vault | Request reflection of the exact leaf. |
| Current logical deletion | Apply deletion | Confirm the target and request reflection of the selected deletion. |
| Historical content | Restore content | Create a non-deleted child of the current winner and request reflection of that revision. |
| Historical deletion | Restore deletion | Confirm the target, create a logical deletion below the current winner, and request reflection of the new revision. |
| Readable content retained by a deletion | Restore retained content | Create a non-deleted successor of the winner containing the retained bytes. |

History checks the Vault path before and after asking for confirmation. If a
folder occupies that path, it shows the folder name and keeps History open.
The check happens before writing a deletion revision or reflecting a leaf.

The Settings Inspector and the command palette offer conversion of live
initial-format file revisions. History operates on current-format revisions.

**Copy to clipboard** copies the complete text of the selected revision even
when only differences are displayed. **Save revision copy** writes the reconstructed
bytes directly to the same Vault folder. For example, revision `2-abc` of
`notes/draft.md` is saved as `notes/draft.rev-2-abc.md`. The copy follows
ordinary Vault synchronisation under its own identity. On narrow screens,
the **…** button beside the branch selector opens the revision actions.

## Ownership

LiveSync owns:

- selection and reconstruction of the historical revision;
- the Document History user interaction and result messages;
- orchestration of the exact-base write and exact-revision reflection; and
- presentation of any remaining conflict state.

Commonlib owns:

- Chunk creation and Metadata persistence;
- `storeWithLiveBaseRevision`, which writes content as a normal child of an
  exact current leaf and returns the created revision;
- rejecting an unavailable or stale base revision;
- reflecting an exact current leaf revision to storage; and
- recording device-local file-reflection provenance.

The implementation retains `storeWithBaseRevision` for the conflict workflows
which deliberately create branches. The new conditional operation is narrower
and is not a replacement for that existing behaviour.

## Non-goals

This change does not:

- identify the origin of malformed or doubled Metadata paths;
- turn Document History into a complete revision-tree viewer;
- automatically merge existing conflict leaves;
- restore unavailable content whose Chunks cannot be reconstructed;
- mutate an old revision or clear its deletion marker in place;
- rebuild a local or remote database; or
- change automatic conflict-resolution policy.

## Verification

The Obsidian History restoration exercise also uses a winner and two competing
branches in an isolated Vault. It checks exact-revision application and
provenance, the revision-based export filename and bytes, external resolution of a conflict
leaf, and the new winner child, absent file, and cleared provenance after a
historical deletion.

Focused tests cover:

- restoring readable content as a non-deleted child of a deleted winner;
- returning and reflecting the exact created revision;
- retaining every existing conflict leaf while advancing the winner branch;
- refusing an exact-base write when the base is no longer a current leaf;
- retaining the existing force-write behaviour for callers which deliberately
  create a conflict branch;
- leaving the Vault unchanged when database persistence fails; and
- retaining the stored revision when subsequent Vault reflection fails.

The real-Obsidian regression exercise removes the additional normal Vault save
from the earlier reproduction. **Restore retained content as a new revision** must itself produce a
new non-deleted successor revision, restore the exact content to the Vault, and
reopen Document History at that successor.
