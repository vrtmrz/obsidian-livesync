# Document History Revision Restoration

## Status

Implemented for ordinary Vault files, including branch selection and recovery of content retained after deletion.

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

Applying a current leaf reflects that exact revision to the Vault. History
can apply a logical deletion only when it is a current leaf. Restoring
historical content writes the selected bytes as an ordinary Vault edit,
including any readable content retained by a logical deletion.

## Evidence

A real-Obsidian exercise before the current restoration implementation created
a Markdown document, removed it through the Vault API, and waited for LiveSync
to store a logical-deletion successor. The Metadata retained all referenced
Chunks, and Document History could reconstruct the deleted content.

Selecting the historical **Back to this revision** action restored the file and its exact bytes to the
Vault. The local database nevertheless retained the same deleted current
revision after file processing had settled. An additional ordinary Vault save
then created a new non-deleted successor. During the adapter write, the
watcher recognised its own write in progress and ignored the notification.
Ordinary Obsidian Vault writes let the watcher process the change.

## Revision-tree decision

The selected revision supplies the bytes. The current document supplies the
Vault path. The file handler uses the same ancestry rules as for any other
local edit, including when the user browsed another branch in History.

For a single logical deletion, recreating the file lets the watcher save a
non-deleted successor.

```text
A -- D (logical deletion) -- R (restored content)
```

If the Vault contains revision `C` and its provenance is recorded, a change
to those bytes extends `C`, even when `W` is the database winner.

```text
A -- W
 \
  C -- R
```

With unresolved conflicts and no recorded provenance, the file handler checks
whether the restored bytes match a current leaf. If none matches, it saves
an independent revision and records it for the next edit. Restoring identical
bytes need not create a revision.

Use the Inspector to discard a conflict branch. While History is open, any
database change to that document adds a notice to the file information. The
selected revision and its preview stay on screen, including when the last
conflict disappears. Reopening History shows the updated branches.

## Persistence and reflection order

History reads the selected content, validates the destination, and asks
Obsidian to modify or create the Vault file. The Vault adapter checks path
aliases as it does for other writes. A successful action confirms the Vault
write. The watcher processes the change asynchronously under the current
synchronisation settings. The user does not need to edit the file again.

The previous design wrote a child of the database winner first and reflected
that revision back to the Vault. That bypassed the ordinary choice of parent
when this device was editing another branch.

## Conflicts and concurrent changes

Normal batching and conflict resolution apply. For example, if the user
restores the common ancestor of two Markdown branches, automatic merging
may then apply the changes from the other branch. **Save revision copy**
keeps a separate copy of the selected bytes.

Applying a current leaf uses the selected database revision directly.
If that leaf represents a logical deletion, confirming the action removes
the Vault file. The database revision tree stays intact.

## History presentation boundary

The active-file command, file picker, Inspector and Vault history open the same
dialogue. Vault history also supplies the selected revision. The dialogue
receives operations bound to the document ID and file path. Copy uses the Vault
writer supplied by the plug-in. Restoring content to the original file
closes History on success. If that write fails, History stays open so the
user can check the file and retry.

The branch selector appears only for unresolved conflicts. The slider, search
and diff navigation use the available ancestry of the selected leaf. Diff
highlighting compares consecutive available revisions of that branch. A
compacted revision cannot provide a body. Switching branches invalidates any
outstanding preview and search results.

| Selected state | Explicit action | Database and local result |
| --- | --- | --- |
| Current leaf with content | Apply this revision to Vault | Request reflection of the exact leaf. |
| Current logical deletion | Apply logical deletion to Vault | Confirm the target and request reflection of the selected deletion. |
| Historical content | Restore this content | Write the selected bytes as an ordinary Vault edit. |
| Readable content retained by a deletion | Restore retained content | Write the retained bytes as an ordinary Vault edit. |

When applying a current leaf, History checks the Vault path before and after
asking for confirmation. If a folder occupies that path, it shows the folder
name and keeps History open.

The Settings Inspector and the command palette offer conversion of live
initial-format file revisions. History operates on current-format revisions.

**Copy to clipboard** copies the complete text of the selected revision even
when only differences are displayed. The **…** button beside it opens the
actions for that revision on both desktop and mobile.

**Save revision copy** prepares the selected bytes before asking for a name.
The suggested name includes the generation and the first six characters of
the revision hash. For example, revision `12-abcdef0123456789` of
`notes/draft.md` puts `draft.rev-12-abcdef` in the input field. History adds
the original extension and checks the complete Vault path before creating
`notes/draft.rev-12-abcdef.md`. The folder and extension stay fixed. History
rejects path separators, the original name, and names reserved for LiveSync
flag files and logs at the Vault root. It reads the full revision ID.

Choosing **OK** with a blank name cancels the save. Otherwise, History
checks the completed path against the current sync settings. The platform
and Obsidian determine which characters a new file can contain. If saving
fails, the revision stays open. For text, we can choose **Copy to clipboard**
and paste the content into a new note.

Saving a copy creates a new file and closes Document History. The view that
opened it stays open. The copy synchronises under its own identity. Cancelling
the prompt or choosing an existing filename leaves the selected revision on
screen and the Vault unchanged. Closing History dismisses a pending prompt.

## Ownership

The plug-in owns revision selection, content reconstruction, the Vault edit,
and the dialogue messages. Commonlib handles ordinary file events, revision
provenance, Chunk creation, and Metadata persistence. The file handler also
reflects the selected revision when the user applies a current leaf.

## Non-goals

Document History requires readable Chunks to restore content. It leaves past
revisions and their deletion markers intact. Database rebuilds, diagnosis of
malformed Metadata paths, a complete revision-tree viewer, and changes to
automatic conflict resolution are outside the scope of this action.

## Verification

The Obsidian History restoration exercise uses a winner and two competing
branches in an isolated Vault. It checks exact-revision application and
provenance, clipboard contents, and external resolution of a conflict leaf.
It checks cancellation, closing History during input, and returning to Vault
history after saving. It compares copies saved under the suggested and
custom names and verifies that a duplicate name leaves the first copy intact.
Applying a current logical deletion removes the Vault file and clears its
provenance. For a past deletion, the desktop and mobile menus offer recovery
of the retained content without an action to delete the file.

The real-Obsidian exercise also restores retained content without an extra
save, verifies the non-deleted successor, and reopens History at that
revision. With two conflicting branches and no provenance, it restores
different bytes and checks the independent revision. A second restoration
from another branch must extend that revision. After restarting Obsidian,
the exercise checks the file, the recorded revision, its parent, and the
remaining leaves.

Focused tests cover text and binary content, retained empty files, deletions
without a body, unavailable revisions, invalid destinations, and Vault write
failures.
