# Self-hosted LiveSync CLI
Command-line version of Self-hosted LiveSync plug-in for syncing vaults without Obsidian.

## Requirements

The CLI requires Node.js 22.22 or later. The Docker image includes its own Node.js runtime.

## Features

- ✅ Sync Obsidian vaults using CouchDB without running Obsidian
- ✅ Compatible with Self-hosted LiveSync plug-in settings
- ✅ Supports all core sync features (encryption, conflict resolution, etc.)
- ✅ Lightweight and headless operation
- ✅ Cross-platform (Windows, macOS, Linux)

## Architecture

This CLI version is built using the same core as the Obsidian plug-in:

```
CLI Main
  └─ NodeServiceContext (events, translation, database root, and injected standard I/O)
     └─ LiveSyncBaseCore<NodeServiceContext, IMinimumLiveSyncCommands>
        ├─ NodeServiceHub (All services without Obsidian dependencies)
        └─ ServiceModules (wired by initialiseServiceModulesCLI)
        ├─ FileAccessCLI (Node.js FileSystemAdapter)
        ├─ StorageEventManagerCLI
        ├─ ServiceFileAccessCLI
        ├─ ServiceDatabaseFileAccessCLI
        ├─ ServiceFileHandler
        └─ ServiceRebuilder
```

### Key Components

1. **Node.js FileSystem Adapter** (`adapters/`)
    - Platform-agnostic file operations using Node.js `fs/promises`
    - Implements same interface as Obsidian's file system

2. **Service Modules** (`serviceModules/`)
    - Initialised by `initialiseServiceModulesCLI`
    - All core sync functionality preserved

3. **Service Hub and Settings Services** (`services/`)
    - `NodeServiceContext` owns the host-selected database root and standard input/output implementation
    - `NodeServiceHub` receives that exact Context instead of constructing platform capabilities implicitly
    - Internal adapter diagnostics use injected callbacks wired to the service logging API
    - Node-specific settings and key-value services are provided without Obsidian dependencies

4. **Main Entry Point** (`main.ts`)
    - Command-line interface
    - Settings management (JSON file)
    - Graceful shutdown handling

## Command overview

The CLI operates on a **database directory** which contains PouchDB data and settings.

> [!NOTE]
> `livesync-cli` is the alias for the CLI executable. Please replace with the actual command of your installation (e.g. `npm run --silent cli --` or `docker run ...`).

```bash
livesync-cli [database-path] [command] [args...]
```


### Arguments

- `database-path`: Path to the directory where `.livesync` folder and `settings.json` are (or will be) located.
    - Note: In previous versions, this was referred to as the "vault" path. Now it is clearly distinguished from the actual vault (the directory containing your `.md` files).
- `--vault <path>` / `-V <path>` selects the Vault path. For Journal commands, use the same path as `sync` so the CLI opens the same local history.
    - Allows the PouchDB database directory and the actual vault directory to be different locations.
    - For `mirror` command, the positional `[vault-path]` argument takes precedence over `--vault`.
- `--include-db-like-dirs`: Include ordinary directories whose names match the default database-name exclusions. See [database-like directory exclusions](#database-like-directory-exclusions). Hidden entries and user ignore rules remain excluded.
- `--force` / `-f` confirms database replacement for `rebuild`, `fetch`, and `fetch-fast`, clearing local history for `journal-reset`, or overwriting an existing file for `init-settings`.
- `--delete-remote-deleted` (`fetch-fast` only): Remove Vault files with a retained, conflict-free logical deletion in the fetched database. **Please back up local edits first.** This can remove files with newer, unsynchronised changes.
- `--ignore-offline-deletion-limit` (`daemon` and `mirror` only): Let the start-up scan of this invocation record as deleted every file which has gone missing from the Vault, however many. Use it for one invocation, and only after following [Start-up stops because many files are missing](#start-up-stops-because-many-files-are-missing).
- `--write-settings`: Write setting migrations and other lasting changes after the command succeeds.
    - `init-settings` writes its target file. `setup`, `remote-add`, `remote-rm`, `remote-set`, and `remote-activate` write their settings changes without this option.
    - `fetch`, `fetch-fast`, and `rebuild` always retain the selected local database suffix after success. Other lasting changes from these commands still require this option.
    - All remaining commands leave the settings file unchanged by default.
    - Temporary values used to suspend synchronisation or select a remote for one command are never written.
- `--compat-remote-admin-exit-zero`: Preserve the former zero exit code when `mark-resolved`, `lock-remote`, or `unlock-remote` returns a provider verification failure.
    - Without this option, those commands return a non-zero exit code when verification fails.
    - Invalid arguments, unknown remote IDs, and errors thrown while activating or mutating the remote remain errors with or without this option.

### Commands

- `sync`: Run one replication cycle with the remote CouchDB.
- `journal-skip <journal-key>`: Retry replication, skip only the exact currently stopped Object Storage Journal, and resume.
- `journal-rescan <send|receive>` [checks for missed changes](#object-storage-journal-history-commands) while keeping local transfer history.
- `journal-reset <send|receive|both> --force` [clears local Journal history](#object-storage-journal-history-commands) for the next sync.
- `mirror [vault-path]`: Bidirectional sync between the local database and a local directory (**the actual vault**).
    - If `vault-path` is provided, the CLI will synchronise the database with files in the vault directory.
    - If `vault-path` is omitted, it defaults to `database-path` (compatibility mode).
    - Use this command to keep your local `.md` files in sync with the database.
- `rebuild`: Rebuild the local and remote databases from the selected Vault. This replaces existing local and remote database state and requires `--force`.
    - The selected local database suffix is saved automatically, so later commands use the reconstructed database.
- `fetch`: Replace the local database with the configured remote state, then reflect fetched files to the selected Vault. Existing local database state is discarded, so this command requires `--force`.
    - The selected local database suffix is saved automatically, including when `--write-settings` is omitted.
    - Differing local files can remain and be preserved as conflict branches alongside the fetched content. For recovery from an intact remote, preserve the existing Vault separately and Fetch into an empty Vault; `--force` does not force file overwriting.
    - CouchDB content checks obtain missing Chunks through the ordinary retrieval policy, including when **Fetch chunks on demand** (`readChunksOnline`) omits them from replication. **Use Only Local Chunks** (`useOnlyLocalChunk`) still prevents direct remote requests. If required content remains unavailable, Fetch fails and retains its reconstruction record; use `--verbose` to inspect the affected path and shortened revision.
    - A logically deleted file can still be present in the Vault even when `info` reports `File not found`. Replacing the database discards the record linking the file to its last reflected revision.
- `fetch-fast`: Replace the local database using Fast Fetch, then reflect the result to the Vault. Requires `--force`. CouchDB supports streaming unless **Use Internal API** (`useRequestAPI`) is enabled. Other transports fall back to Standard Fetch for the download.
    - By default, a local file paired with a logical deletion is kept. To apply these deletions, add `--delete-remote-deleted` for this invocation. The same choice applies if the download falls back to Standard Fetch. A missing database entry alone never authorises this option to delete a file.
    - Each invocation downloads from the beginning. Automatic retries during the same streaming transfer can continue from its last saved checkpoint.
- `ls [prefix]`: List files currently stored in the local database.
- `push <src> <dst>`: Push a local file `<src>` into the database at path `<dst>`.
- `pull <src> <dst>`: Pull a file `<src>` from the database into local file `<dst>`.
- `cat <src>`: Read a file from the database and write to stdout.
- `put <dst>`: Read from stdin and write to the database path `<dst>`.
- `remote-add <name> <connstr>`: Add a remote configuration from a connection string.
- `remote-rm <remote-id>`: Remove a remote configuration by ID.
- `remote-ls`: List remote configurations (`id`, `name`, `active/inactive`, redacted URI).
- `remote-export <remote-id>`: Export the stored connection string by remote ID.
- `remote-set <remote-id> <connstr>`: Replace the stored connection string by remote ID.
- `remote-activate <remote-id>`: Activate a remote configuration by ID.
- `mark-resolved [remote-id]`: Resolve remote synchronisation status.
- `unlock-remote [remote-id]`: Unlock the remote database.
- `lock-remote [remote-id]`: Lock the remote database.
- `remote-status [remote-id]`: Show remote database status.
- `device-name [name]`: Show or set the name listed for this device under **Joined devices**. Pass `""` to remove it.
    - Stop a running daemon first, use the same database path and settings file as that daemon, then start it again. While the daemon is running, the command stops with `[Error] Failed to initialize LiveSync` and exits with code `1`, because only one process can open the local database.
    - The name belongs to the local database, as the device ID does, so `--vault` does not need to match. It is kept when `fetch`, `fetch-fast`, or `rebuild` replaces that database. After `fetch` or `fetch-fast`, the device has a new ID, and its earlier record remains under the same name until it is forgotten in **Joined devices**.
    - The name is recorded on a CouchDB or Object Storage remote the next time synchronisation starts.
    - The remote stores the name as plain text, even when end-to-end encryption is enabled.
- `init-settings [file]`: Create a default settings file.

Remote-administration commands verify the resulting milestone state through the selected provider. The existing `[Verification]` lines remain suitable for scripts which inspect command output, while the default exit code now reflects whether that verification succeeded.

### Object Storage receive failures

`sync` stops at a Journal which cannot be processed or whose records cannot be
saved. After correcting the cause, run `sync` again with the same database and
settings to retry it. Existing partial writes are retained. `fetch --force`
replaces the local database instead and follows the reconstruction rules below.

A failed `sync` prints `[Error] Command 'sync' failed` and exits with code `1`.
To inspect the Journal key, failure stage, and diagnostic details, retry with
`--debug`, for example `livesync-cli ./my-db --debug sync`, retaining the same
database and settings. Debug diagnostics are written to standard error.

If the Journal cannot be recovered and missing content or history is
acceptable, run `journal-skip <journal-key>`. The CLI first performs normal
replication with the retained local database. It skips only when that attempt
stops at the exact supplied key; if replication succeeds or stops at another
Journal, the command refuses the explicit skip. A successful normal attempt
can still acknowledge Journals which it processed successfully.
After the matching Journal is skipped, replication resumes. Any later failed
Journal still stops, so each additional skip requires a separate command with
that Journal's key. Normal identity, connectivity, authentication, and
readiness checks still apply. This action does not persist a setting for future
replication. Review the resulting file contents and retained history; a
completed receive does not guarantee that later file reflection or reads will
succeed.

### Object Storage Journal history commands

Pass the same database path, `--vault`, and `--settings` as for normal sync.
The CLI uses the Vault path to select the local history. These commands do
not scan or write Vault files. Run one CLI process at a time per database.

Use `journal-rescan` to check for missed changes while keeping transfer history.
Both directions can take time on a large database or bucket.

- `send` receives normally first. If receipt succeeds, it checks local database
  changes from the beginning and sends revisions absent from both histories.
- `receive` lists all retained remote Journals and receives only unprocessed
  ones. It respects explicit skips and sends no local changes.

Use `journal-reset` with `--force` to clear local transfer records for the next
sync. The reset itself transfers nothing and leaves remote objects untouched.
It cannot restore Journals that are no longer available.

| Scope | Records cleared | Records retained |
| --- | --- | --- |
| `send` | Local send position, sent revisions, and sent Journal names | Receive history |
| `receive` | Received revisions, received Journal names, and previous listing time | Send history |
| `both` | Entire local checkpoint, including the Journal epoch | None |

### Interrupted reconstruction and older runtime state

An interrupted `fetch`, `fetch-fast`, or `rebuild` leaves a record in
`<database-path>/.livesync/reconstruction.json`. Ordinary synchronisation and
mutating commands stop while reconstruction is incomplete. Preserve the Vault,
database directory, and settings, check the reported failure, then retry the
same command with `--force` and the same database, Vault, and settings paths.
For an interrupted `fetch-fast`, repeat `fetch-fast --force`. Only repeat
`--delete-remote-deleted` if the remaining deletions should still be applied.
Files already removed stay removed.
`rebuild` replaces remote state as well: confirm that the Vault remains the
authoritative copy before retrying it. Do not remove the record merely to
restart `daemon`.

If reconstruction finished but its settings update was interrupted, the next
invocation completes that update before starting the core. If the settings
file was independently edited, the CLI stops for review. The pending record
can contain settings and credentials; protect it like the settings file.

Older CLI versions stored runtime state without recording its database and
Vault owner. If unowned state is present, the CLI preserves it and stops
ordinary mutating commands. Read commands remain available for inspection.
Back up unique edits and establish the authoritative copy before explicitly
using `fetch --force`, `fetch-fast --force`, or `rebuild --force`. The old runtime files remain
available for diagnosis; they are not automatically imported into a new scope.

This check runs before scanning, event replay, and synchronisation. Its message
identifies each affected file and distinguishes an unknown owner from a file
which cannot be read or parsed. Read commands display the warning and continue
inspection. After successful reconstruction for the selected database and Vault,
retained legacy files are no longer inspected, even if they are malformed.
Corruption in the currently selected runtime KV remains an initialisation error.

Use one CLI process at a time for each database directory. Separate runtime
scopes do not make concurrent writers to shared device settings supported.

### Start-up stops because many files are missing

`daemon` and `mirror` scan the Vault against the local database when they
start. A file which an earlier scan saw in the Vault and which is missing now
is recorded as deleted, and that deletion replicates to every device. A Vault
folder which is only partly available looks the same. The scan therefore
records at most ten such deletions without confirmation, or a tenth of the
files which the database tracks when that is more.

Above that limit, the scan reconciles no file and the command exits with code
`1`. A notice on standard error gives the number of missing files and names the
first ten, in the display language of the settings. The CLI cannot ask as
Obsidian does, so a second notice, which begins
`The CLI cannot ask whether these`, names the option below. Nothing has been
recorded at that point.

1. Review the paths. The first notice names ten of them. Run the same command
   with `--verbose` to log every path on a line of its own, as
   `Offline deletion not recorded: <path>`.
2. Check that the Vault folder is complete: a restore from a backup has
   finished, a network or cloud folder is fully available, and no other tool is
   still rewriting the folder. If files are missing by mistake, bring them back
   and run the command again. The scan proceeds as usual once no more files
   than the limit are missing.
3. If the files were deleted, moved, or renamed on purpose, run the command
   once with `--ignore-offline-deletion-limit`. The files of a moved or renamed
   folder count as deleted at their former paths.

```bash
livesync-cli ./my-db --vault /path/to/obsidian-vault --ignore-offline-deletion-limit mirror
```

The option applies to that invocation only and is not saved to settings, so the
next invocation is limited again. It does not carry the list which was
reviewed: the scan records every file which is missing when it runs. Check the
folder again immediately before using it, and add `--verbose` to log each
deletion which the run records, as `DELETE DATABASE: <path>`.

Keep the option out of service units, container commands, and scripts which
start the CLI unattended, because every start would then skip the check. For a
daemon which runs as a service, stop the service, run `mirror` once with the
option and the same database path, `--vault`, and `--settings`, then start the
service again.

A service manager which restarts the daemon after this failure repeats the scan
each time. The daemon then starts as soon as the number of missing files is
within the limit, and records the files which are still missing as deleted.
Stop the service while a restore or a mount is still in progress, instead of
leaving it to retry.

The limit never falls below ten files, so it does not protect a Vault of ten
files or fewer.

### Examples

```bash
# Basic sync with remote
livesync-cli ./my-db sync
livesync-cli ./my-db journal-skip 7-docs.jsonl.gz

# Rescan Object Storage Journals while preserving transfer history
livesync-cli ./my-db --vault /path/to/obsidian-vault journal-rescan send
livesync-cli ./my-db --vault /path/to/obsidian-vault journal-rescan receive

# Reset local Journal history for a later sync (no transfer occurs here)
livesync-cli ./my-db --vault /path/to/obsidian-vault journal-reset receive --force

# Mirroring to your actual Obsidian vault
livesync-cli ./my-db mirror /path/to/obsidian-vault

# Rebuild local and remote databases from an authoritative Vault
livesync-cli ./my-db --vault /path/to/obsidian-vault rebuild --force --write-settings

# Replace the local database and Vault files from the configured remote
livesync-cli ./my-db --vault /path/to/obsidian-vault fetch --force --write-settings

# Use Fast Fetch and keep local files paired with logical deletions
livesync-cli ./my-db --vault /path/to/obsidian-vault fetch-fast --force

# After backing up local edits, also apply remote logical deletions
livesync-cli ./my-db --vault /path/to/obsidian-vault fetch-fast --force --delete-remote-deleted

# Manual file operations
livesync-cli ./my-db push ./note.md folder/note.md
livesync-cli ./my-db pull folder/note.md ./note.md
```

## Installation

### Build from source

```bash
# Clone the repository
git clone <repository-url>
cd obsidian-livesync

# Install dependencies from the repository root
npm install

# Build the CLI from the repository root
npm run build -w self-hosted-livesync-cli

# Or from the package directory
cd src/apps/cli
npm run build
```

The shared core is installed as the exact `@vrtmrz/livesync-commonlib` package artefact recorded in the root lockfile.

Run the CLI:

```bash
# Run with npm workspace script (from repository root)
npm run cli -w self-hosted-livesync-cli -- [database-path] [command] [args...]

# Or from the package directory
cd src/apps/cli
npm run cli -- [database-path] [command] [args...]

# Run the built executable directly
node src/apps/cli/dist/index.cjs [database-path] [command] [args...]
```

### systemd installation

The `deploy/` directory contains a systemd unit template and an install script.

**Automated installation (user service, recommended):**

```bash
bash src/apps/cli/deploy/install.sh --vault /path/to/vault
```

**With a polling interval:**

```bash
bash src/apps/cli/deploy/install.sh --vault /path/to/vault --interval 60
```

**System-wide installation** (requires root or `sudo` for `/etc/systemd/system/`):

```bash
bash src/apps/cli/deploy/install.sh --system --vault /path/to/vault
```

The script:

1. Installs the repository dependencies and builds the CLI.
2. Installs the complete CLI bundle and its production dependencies under `~/.local/lib/livesync-cli` (user) or `/usr/local/lib/livesync-cli` (system), then checks that the installed CLI can start.
3. Installs the command wrapper as `~/.local/bin/livesync-cli` (user) or `/usr/local/bin/livesync-cli` (system).
4. Writes the unit file to `~/.config/systemd/user/livesync-cli.service` (user) or `/etc/systemd/system/livesync-cli.service` (system).
5. Reloads systemd, enables and starts the service, and reports success only after confirming that the service remains active.

Ensure that `~/.local/bin` for a user installation, or `/usr/local/bin` for a system-wide installation, is on the shell's `PATH` before invoking `livesync-cli` interactively. For example, add the following to the appropriate shell start-up file for a user installation when needed:

```bash
export PATH="$HOME/.local/bin:$PATH"
```

The generated systemd unit uses the wrapper's absolute path and does not depend on the shell's `PATH`.

**Manual setup** — if you prefer to manage the unit yourself, copy `deploy/livesync-cli.service`, replace `LIVESYNC_BIN` and `LIVESYNC_VAULT_PATH` with the actual binary path and Vault path, then install it in the appropriate systemd directory.

### Docker

CLI-only Docker patches use their full release tag, such as `ghcr.io/vrtmrz/livesync-cli:1.0.36-patch1-cli`. Patch and RC images receive version and SHA-qualified tags. The `latest` and major-minor tags are updated by ordinary stable releases. CLI image versions come from the release Git tag, so a CLI-only patch does not require changing the Obsidian plug-in version.

A Docker image is provided for headless / server deployments. Build from the repository root:

```bash
docker build -f src/apps/cli/Dockerfile -t livesync-cli .
```

Run:

```bash
# Sync with CouchDB
docker run --rm -v /path/to/your/db:/data livesync-cli sync

# Mirror to a specific vault directory
docker run --rm -v /path/to/your/db:/data -v /path/to/your/vault:/vault livesync-cli mirror /vault

# List files in the local database
docker run --rm -v /path/to/your/db:/data livesync-cli ls
```

The database directory is mounted at `/data` by default. Override with `-e LIVESYNC_DB_PATH=/other/path`.

#### P2P (WebRTC) and Docker networking

The P2P replicator (`p2p-host`, `p2p-sync`, `p2p-peers`) uses WebRTC and generates
three kinds of ICE candidates. The default Docker bridge network affects which
candidates are usable:

| Candidate type | Description                        | Bridge network             |
| -------------- | ---------------------------------- | -------------------------- |
| `host`         | Container bridge IP (`172.17.x.x`) | Unreachable from LAN peers |
| `srflx`        | Host public IP via STUN reflection | Works over the internet    |
| `relay`        | Traffic relayed via TURN server    | Always reachable           |

**LAN P2P on Linux** — use `--network host` so that the real host IP is
advertised as the `host` candidate:

```bash
docker run --rm --network host -v /path/to/your/vault:/data livesync-cli p2p-host
```

Note: also fix the alias to include `--network host` if you want to use `livesync-cli` for P2P commands.

> `--network host` is not available on Docker Desktop for macOS or Windows.

**LAN P2P on macOS / Windows Docker Desktop** — configure a TURN server in the
settings file (`P2P_turnServers`, `P2P_turnUsername`, `P2P_turnCredential`).
All P2P traffic will then be relayed through the TURN server, bypassing the
bridge-network limitation.

**Internet P2P** — the default bridge network is sufficient. The `srflx`
candidate carries the host's public IP and peers can connect normally.

**CouchDB sync only (no P2P)** — no special network configuration is required.


### Adding `livesync-cli` alias

If you used the [systemd installer](#systemd-installation), no alias is required: it installs the `livesync-cli` wrapper in `~/.local/bin` or `/usr/local/bin`. If the installed command is not found, follow the `PATH` guidance in the systemd installation section.

The aliases below are only for running the CLI from a source checkout, or from Docker without using the installer. Add the appropriate alias to your shell configuration file, such as `.zshrc` or `.bashrc`.

If you are using `npm run`, add the following line:

```bash
alias livesync-cli='npm run --silent --prefix /path/to/repository/src/apps/cli cli --'
# or
alias livesync-cli="npm run --silent --prefix $PWD cli --"
```

Alternatively, if you want to use the built executable directly:

```bash
alias livesync-cli='node /path/to/repository/src/apps/cli/dist/index.cjs'
or
alias livesync-cli="node $PWD/dist/index.cjs"
```

If you prefer using Docker:

```bash
alias livesync-cli='docker run --rm -v /path/to/your/db:/data livesync-cli'
```

After adding the alias, restart your shell or run `source ~/.zshrc` (or `.bashrc`).

## Usage

### Basic Usage

As you know, the CLI is designed to be used in a headless environment. Hence all operations are performed against a local vault directory and a settings file. Here are some example commands:

```bash
# Sync local database with CouchDB (no files will be changed).
livesync-cli /path/to/your-local-database --settings /path/to/settings.json sync

# Push files to local database
livesync-cli /path/to/your-local-database --settings /path/to/settings.json push /your/storage/file.md /vault/path/file.md

# Pull files from local database
livesync-cli /path/to/your-local-database --settings /path/to/settings.json pull /vault/path/file.md /your/storage/file.md

# Verbose logging
livesync-cli /path/to/your-local-database --settings /path/to/settings.json --verbose

# Apply setup URI to settings file (settings only; does not run synchronisation)
livesync-cli /path/to/your-local-database --settings /path/to/settings.json setup "obsidian://setuplivesync?settings=..."

# Put text from stdin into local database
echo "Hello from stdin" | livesync-cli /path/to/your-local-database --settings /path/to/settings.json put /vault/path/file.md

# Output a file from local database to stdout
livesync-cli /path/to/your-local-database --settings /path/to/settings.json cat /vault/path/file.md

# Output a specific revision of a file from local database
livesync-cli /path/to/your-local-database --settings /path/to/settings.json cat-rev /vault/path/file.md 3-abcdef

# Pull a specific revision of a file from local database to local storage
livesync-cli /path/to/your-local-database --settings /path/to/settings.json pull-rev /vault/path/file.md /your/storage/file.old.md 3-abcdef

# List files in local database
livesync-cli /path/to/your-local-database --settings /path/to/settings.json ls /vault/path/

# Show metadata for a file in local database
livesync-cli /path/to/your-local-database --settings /path/to/settings.json info /vault/path/file.md

# Mark a file as deleted in local database
livesync-cli /path/to/your-local-database --settings /path/to/settings.json rm /vault/path/file.md

# Resolve conflict by keeping a specific revision
livesync-cli /path/to/your-local-database --settings /path/to/settings.json resolve /vault/path/file.md 3-abcdef

# Add, list, activate, and remove remote configurations
livesync-cli /path/to/your-local-database --settings /path/to/settings.json remote-add main "sls+https://user:pass@example.com/db"
livesync-cli /path/to/your-local-database --settings /path/to/settings.json remote-ls
livesync-cli /path/to/your-local-database --settings /path/to/settings.json remote-export remote-abc123
livesync-cli /path/to/your-local-database --settings /path/to/settings.json remote-set remote-abc123 "sls+p2p://room-abc?passphrase=secret"
livesync-cli /path/to/your-local-database --settings /path/to/settings.json remote-activate remote-abc123
livesync-cli /path/to/your-local-database --settings /path/to/settings.json remote-rm remote-abc123

# Lock, unlock, resolve, and view status of remote database
livesync-cli /path/to/your-local-database --settings /path/to/settings.json remote-status remote-abc123
livesync-cli /path/to/your-local-database --settings /path/to/settings.json lock-remote remote-abc123
livesync-cli /path/to/your-local-database --settings /path/to/settings.json mark-resolved remote-abc123
livesync-cli /path/to/your-local-database --settings /path/to/settings.json unlock-remote remote-abc123
```

### Configuration

The CLI uses the same settings format as the Obsidian plug-in. Create a `.livesync/settings.json` file in your vault directory:

```json
{
    "couchDB_URI": "http://localhost:5984",
    "couchDB_USER": "admin",
    "couchDB_PASSWORD": "password",
    "couchDB_DBNAME": "obsidian-livesync",
    "liveSync": true,
    "syncOnSave": true,
    "syncOnStart": true,
    "encrypt": true,
    "passphrase": "your-encryption-passphrase",
    "usePluginSync": false,
    "isConfigured": true
}
```

**Minimum required settings:**

- `couchDB_URI`: CouchDB server URL
- `couchDB_USER`: CouchDB username
- `couchDB_PASSWORD`: CouchDB password
- `couchDB_DBNAME`: Database name
- `isConfigured`: Set to `true` after configuration

#### Unicode path identity

The `pathNormalizationVersion` setting controls how file paths identify
Metadata documents. CouchDB support was first released in Self-hosted LiveSync
`1.0.38`; Object Storage and P2P support is included in Self-hosted LiveSync
`1.0.45` with Commonlib `0.3.2`. An absent value or `0` keeps the legacy
identity. Version `1` uses Unicode Normalization Form C (NFC) for Metadata IDs
and path comparison keys. It does not rewrite `Metadata.path`, rename existing
files, or change Chunks or file content. `handleFilenameCaseSensitive` remains
an independent case-handling setting; the CLI resolves NFC-equivalent names
even when case-sensitive handling is enabled.

When the CLI resolves an existing path, it uses the actual spelling of each
matching file or directory for reads, writes, deletes, `stat` calls, directory
creation, and renames. If a path component is missing, it uses the actual
existing parent and preserves the spelling received for the new component. If
a file or any parent directory has multiple candidates for the same logical
key after NFC and the existing case rule, the CLI warns and refuses the
operation. It does not choose a candidate based on directory order, merge
entries, or rename them.

Version `1` requires a coordinated Rebuild and Fetch; changing the setting by
itself does not migrate a database. Update every participating client, stop
synchronisation, and back up a complete authoritative Vault. Set
`pathNormalizationVersion` to `1` on the source client, then run `rebuild`
with `--force --write-settings`. Set the same value on each remaining CLI
client, then run `fetch` with `--force --write-settings`. Use **Overwrite
Server Data with This Device's Files** and **Reset Synchronisation on This
Device** for the corresponding Obsidian Rebuild and Fetch operations. Resolve
any ambiguous names before reconstruction. Object Storage Rebuild replaces the
remote journals as well as the local database. P2P Rebuild prepares only the
source local database; keep that peer online for the other devices to Fetch.
Every P2P participant must be updated and migrated. Do not resume a legacy
client against the rebuilt database.

### Command-line Reference

```
Usage:
  livesync-cli <database-path> [options] <command> [command-args]
  livesync-cli init-settings [path]

Arguments:
  database-path           Path to the local database directory (required except for init-settings)

Options:
  --settings, -s <path>   Path to settings file (default: .livesync/settings.json in local database directory)
  --force, -f             Required for rebuild, fetch, fetch-fast, and journal-reset
  --delete-remote-deleted (fetch-fast only) Apply logical deletions even over unsynchronised edits
  --ignore-offline-deletion-limit
                           (daemon/mirror only) Record as deleted every file which has gone missing from the Vault
  --verbose, -v           Enable verbose logging
  --debug, -d             Enable debug logging (includes verbose)
  --interval <N>, -i <N>  (daemon only) Poll CouchDB every N seconds instead of using the _changes feed
  --vault <path>, -V <path>  Select the Vault path used to identify the local history
  --write-settings         Write setting changes after a successful command
  --compat-remote-admin-exit-zero
                           Preserve the former zero exit code when remote-administration verification fails
  --help, -h              Show this help message

Commands:
  daemon                  (default) Run mirror scan then continuously sync CouchDB <-> local filesystem
  init-settings [path]    Create unconfigured settings JSON with the new-Vault recommendations
  sync                    Run one replication cycle and exit
  journal-skip <journal-key>
                          Retry replication, skip only the matching stopped Journal, and resume
  journal-rescan <send|receive>
                          Rescan Object Storage Journal history while preserving transfer history
  journal-reset <send|receive|both>
                          Clear local Object Storage Journal history (requires --force)
  p2p-peers <timeout>     Show discovered peers as [peer]<TAB><peer-id><TAB><peer-name>
  p2p-sync <peer> <timeout>   Synchronise with specified peer-id or peer-name
  p2p-host                Start P2P host mode and wait until interrupted (Ctrl+C)
  rebuild                 Rebuild local and remote databases from the selected Vault (requires --force)
  fetch                   Replace the local database with remote state and reflect it to the Vault (requires --force)
  fetch-fast              Stream CouchDB changes into a fresh local database and reflect it to the Vault (requires --force)
  push <src> <dst>        Push local file <src> into local database path <dst>
  pull <src> <dst>        Pull file <src> from local database into local file <dst>
  pull-rev <src> <dst> <rev>   Pull specific revision <rev> into local file <dst>
  setup <setupURI>        Apply setup URI to settings file
  put <dst>               Read text from standard input and write to local database path <dst>
  cat <src>               Write latest file content from local database to standard output
  cat-rev <src> <rev>     Write specific revision <rev> content from local database to standard output
  ls [prefix]             List files as path<TAB>size<TAB>mtime<TAB>revision[*]
  info <path>             Show file metadata including current and past revisions, conflicts, and chunk list
  rm <path>               Mark file as deleted in local database
  resolve <path> <rev>    Resolve conflict by keeping the specified revision
  device-name [name]      Show or set the name listed for this device under Joined devices ("" removes it)
  mirror [vaultPath]      Mirror database contents to the local file system
                           (vaultPath positional arg > --vault flag > database-path)
```

Run via npm script:

```bash
npm run --silent cli -- [database-path] [options] [command] [command-args]
```

#### Detailed Command Descriptions

##### ls
`ls` lists files in the local database with optional prefix filtering. Output format is:

```vault/path/file.md<TAB>size<TAB>mtime<TAB>revision[*]
```
Note: `*` indicates if the file has conflicts.

##### p2p-peers

`p2p-peers <timeout>` waits for the specified number of seconds, then prints each discovered peer on a separate line:

```text
[peer]<TAB><peer-id><TAB><peer-name>
```

Use this command to select a target for `p2p-sync`.

##### p2p-sync

`p2p-sync <peer> <timeout>` discovers peers up to the specified timeout and synchronises with the selected peer.

- `<peer>` accepts either `peer-id` or `peer-name` from `p2p-peers` output.
- On success, the command prints a completion message to standard error and exits with status code `0`.
- On failure, the command prints an error message and exits non-zero.

##### p2p-host

`p2p-host` starts the local P2P host and keeps running until interrupted.

- Other peers can discover and synchronise with this host while it is running.
- Stop the host with `Ctrl+C`.
- In CLI mode, behaviour is non-interactive and acceptance follows settings.

After the local database is ready, the host restores its configured P2P settings
before connecting. It opens the connection explicitly, including when
`P2P_AutoStart` is `false`.

- `P2P_AutoSyncPeers` selects peers for an initial bidirectional synchronisation.
- `P2P_AutoWatchPeers` selects peers whose later announced changes the host fetches.
  Those peers must enable `P2P_AutoBroadcast`.
- `P2P_AutoBroadcast` enables announcements of changes in the host's local database.
  Clients must follow the host to fetch those changes automatically.
- Headless operation requires accepted peers. Configure `P2P_AutoAcceptingPeers`
  or retain an existing acceptance decision; selecting a peer for automatic
  synchronisation does not itself accept that peer.

For example, a P2P-only host for peers named `Desktop` and `android` can use:

```json
{
  "remoteType": "ONLY_P2P",
  "P2P_Enabled": true,
  "P2P_IsHeadless": true,
  "P2P_AutoStart": false,
  "P2P_AutoBroadcast": true,
  "P2P_AutoAcceptingPeers": "Desktop,android",
  "P2P_AutoSyncPeers": "Desktop,android",
  "P2P_AutoWatchPeers": "Desktop,android"
}
```

Add these fields to settings which already contain the shared P2P room,
passphrase, signalling relay, and this host's unique peer name. Configure the
clients to accept, synchronise with, and follow the host, and to announce their
own changes. With a persistent local database, the host can retain received
changes for a client which connects later.

`p2p-host` exchanges database content. It does not scan or watch external Vault
file edits. Single-operation CLI commands keep automatic synchronisation
suspended during their execution.

##### info

`info` output fields:

- `id`: Document ID
- `revision`: Current revision
- `conflicts`: Conflicted revisions, or `N/A`
- `filename`: Basename of path
- `path`: Vault-relative path
- `size`: Size in bytes
- `revisions`: Available non-current revisions
- `chunks`: Number of chunk IDs
- `children`: Chunk ID list
- `conflictCandidates`: When conflicts exist, the current winner and each conflicting leaf, with its full `revision` ID and stored `path`. A logically deleted candidate has `deleted: true`. The path is `null` when the revision has no stored path or its metadata is unavailable.

Use `cat-rev <path> <rev>` or `pull-rev <path> <destination> <rev>` to inspect the content of a candidate that represents a file. Then use `resolve <path> <rev>` to keep the chosen revision. The path locates the document. The chosen revision supplies the spelling and content reflected to the Vault, or removes the file if it represents a deletion. If the database directory is separate from the Vault, pass `--vault <vault-directory>` to `resolve` to update the intended files.

`info` lists the candidates even when the current winner is logically deleted. Once a logical deletion is the only current revision, `info` reports the file as absent.

`resolve` exits with status 0 when the specified revision is the only current revision, including when the conflict was already resolved. It exits with status 1 if another revision remains or the result cannot be verified.
If writing the resolved file to the Vault fails, the command reports a notice on standard error. Once the specified revision is the only one left, the exit status is still 0. Use `mirror` to retry the Vault update.

##### mirror

`mirror` is a command that synchronises your storage with your local vault. It is essentially a process that runs upon startup in Obsidian.

In other words, it performs the following actions:

1. **Precondition checks** — Aborts early if any of the following conditions are not met:
   - Settings must be configured (`isConfigured: true`).
   - File watching must not be suspended (`suspendFileWatching: false`).
   - Remediation mode must be inactive (`maxMTimeForReflectEvents: 0`).

2. **State restoration** — On subsequent runs (after the first successful scan), restores the previous storage state before proceeding.

3. **Expired deletion cleanup** — If `automaticallyDeleteMetadataOfDeletedFiles` is set to a positive number of days, any document that is marked deleted and whose `mtime` is older than the retention period is permanently removed from the local database.

4. **File collection** — Enumerates files from two sources:
   - **Storage**: all files under the vault path that pass `isTargetFile`.
   - **Local database**: all normal documents (fetched with conflict information) whose paths are valid and pass `isTargetFile`.
   - Both collections build case-insensitive ↔ case-sensitive path maps, controlled by `handleFilenameCaseSensitive`.

With case-insensitive document IDs, an untracked change from `Plan.md` to `plan.md` can meet an incoming `Plan.md` revision. The scan keeps the physical file and preserves both spellings for review, even if the bytes match. Use `info` to list the candidates and `resolve` to select one.

5. **Categorisation and synchronisation** — The union of both file sets is split into three groups and processed concurrently (up to 10 files at a time):

   | Group                         | Condition                    | Action                                                                                                                                                                                                                                              |
   | ----------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | **UPDATE DATABASE**           | File exists in storage only  | Store the file into the local database.                                                                                                                                                                                                             |
   | **UPDATE STORAGE**            | File exists in database only | If the entry is active (not deleted) and not conflicted, restore the file from the database to storage. Deleted entries and conflicted entries are skipped.                                                                                         |
   | **SYNC DATABASE AND STORAGE** | File exists in both          | Compare `mtime` freshness. If storage is newer → write to database (`STORAGE → DB`). If database is newer → restore to storage (`STORAGE ← DB`). If equal → do nothing. Conflicted documents and files exceeding the size limit are always skipped. |

6. **Initialisation flag** — On the very first successful run, writes `initialized = true` to the key-value database so that subsequent runs can restore state in step 2.

Note: `mirror` records a deletion only for a file which an earlier scan saw in storage and which is missing now, and only if the database entry is not newer than that file was. An entry whose file has never been in storage is restored instead, as in the table above. When more files are missing than the limit allows, the scan stops before recording anything; see [Start-up stops because many files are missing](#start-up-stops-because-many-files-are-missing). To mark a file as deleted in the database directly, use the `rm` command.

##### daemon

`daemon` is the default command when no command is specified. It runs an initial mirror scan and then continuously syncs changes in both directions:

- **CouchDB → local filesystem**: via the `_changes` feed (LiveSync mode, default) or periodic polling (`--interval N`).
- **local filesystem → CouchDB**: via chokidar file watching. Any file created, modified, or deleted in the vault directory is pushed to CouchDB.

In **LiveSync mode** the `_changes` feed delivers remote changes as they arrive, with sub-second latency. In **polling mode** (`--interval N`) the CLI polls CouchDB every N seconds. Use polling mode if your CouchDB instance does not support long-lived HTTP connections, or if you need predictable network usage.

The daemon exits cleanly on `SIGINT` or `SIGTERM`.

If the initial scan stops because many files are missing from the Vault, the daemon exits with code `1` before it synchronises anything. See [Start-up stops because many files are missing](#start-up-stops-because-many-files-are-missing).

```bash
# LiveSync mode (default — _changes feed, near-real-time)
livesync-cli /path/to/vault

# Polling mode — poll every 60 seconds
livesync-cli /path/to/vault --interval 60
```

### Database-like directory exclusions

By default, Vault synchronisation excludes path components ending in
`-livesync-v2` or containing `-livesync-v2-mrview-` at every depth. These names
cover the CLI's primary PouchDB directories and their view indexes. The same
policy applies during startup scans, live monitoring, and target checks for
received files.

If an ordinary directory uses one of these names, specify `--include-db-like-dirs`
on each invocation that should synchronise it:

```bash
livesync-cli ./database --vault ./vault --include-db-like-dirs daemon
```

The option does not override hidden-entry exclusions or `.livesync/ignore`.
Direct database-like entries inside the configured `database-path` also remain
excluded, including previous databases and view indexes. When `database-path`
and the Vault are the same directory, the option can include matching names
below ordinary subdirectories, but direct database-like entries remain protected.

The option changes a naming rule; it does not inspect arbitrary directory
contents. An unrelated database outside the configured database storage area
can also be included by opting in. The option is not saved to settings.

### .livesync/ignore

Place a `.livesync/ignore` file in your vault root to exclude files from sync in both directions (local → CouchDB and CouchDB → local).

**Format:**

- Lines beginning with `#` are comments.
- Blank lines are ignored.
- All other lines are [minimatch](https://github.com/isaacs/minimatch) glob patterns, relative to the vault root.
- The directive `import: .gitignore` (exactly this string) reads `.gitignore` from the vault root and merges its non-comment, non-blank lines into the ignore rules.
- Negation patterns (lines starting with `!`) are not supported and will cause an error on load.

**Example `.livesync/ignore`:**

```
# Ignore temporary files
*.tmp
*.swp

# Ignore build output
build/
dist/

# Merge patterns from .gitignore
import: .gitignore
```

Patterns apply in both directions: the chokidar watcher will not emit events for matched files, and the `isTargetFile` filter will exclude them from CouchDB → local sync.

Changes to this file require a daemon restart to take effect.

### Planned options:

- `--immediate`: Perform sync after the command (e.g. `push`, `pull`, `put`, `rm`).
- `serve`: Start CLI in server mode, exposing REST APIs for remote, and batch operations.
- `cause-conflicted <vaultPath>`: Mark a file as conflicted without changing its content, to trigger conflict resolution in Obsidian.

## Use Cases

### 1. Bootstrap a new headless vault

Create default settings, apply a setup URI, then run one sync cycle.

```bash
livesync-cli -- init-settings /data/livesync-settings.json
printf '%s\n' "$SETUP_PASSPHRASE" | livesync-cli -- /data/vault --settings /data/livesync-settings.json setup "$SETUP_URI"
livesync-cli -- /data/vault --settings /data/livesync-settings.json sync
```

### 2. Scripted import and export

Push local files into the database from automation, and pull them back for export or backup.

```bash
livesync-cli -- /data/vault --settings /data/livesync-settings.json push ./note.md notes/note.md
livesync-cli -- /data/vault --settings /data/livesync-settings.json pull notes/note.md ./exports/note.md
```

### 3. Revision inspection and restore

List metadata, find an older revision, then restore it by content (`cat-rev`) or file output (`pull-rev`).

```bash
livesync-cli -- /data/vault --settings /data/livesync-settings.json info notes/note.md
livesync-cli -- /data/vault --settings /data/livesync-settings.json cat-rev notes/note.md 3-abcdef
livesync-cli -- /data/vault --settings /data/livesync-settings.json pull-rev notes/note.md ./restore/note.old.md 3-abcdef
```

### 4. Conflict and cleanup workflow

Inspect conflicted revisions, resolve by keeping one revision, then delete obsolete files.

```bash
livesync-cli -- /data/vault --settings /data/livesync-settings.json info notes/note.md
livesync-cli -- /data/vault --settings /data/livesync-settings.json resolve notes/note.md 3-abcdef
livesync-cli -- /data/vault --settings /data/livesync-settings.json rm notes/obsolete.md
```

### 5. CI smoke test for content round-trip

Validate that `put`/`cat` is behaving as expected in a pipeline.

```bash
echo "hello-ci" | livesync-cli -- /data/vault --settings /data/livesync-settings.json put ci/test.md
livesync-cli -- /data/vault --settings /data/livesync-settings.json cat ci/test.md
```

## Development

### Project Structure

```
src/apps/cli/
├── commands/            # Command dispatcher and command utilities
│   ├── runCommand.ts
│   ├── runCommand.unit.spec.ts
│   ├── types.ts
│   ├── utils.ts
│   └── utils.unit.spec.ts
├── adapters/            # Node.js FileSystem Adapter
│   ├── NodeConversionAdapter.ts
│   ├── NodeFileSystemAdapter.ts
│   ├── NodePathAdapter.ts
│   ├── NodeStorageAdapter.ts
│   ├── NodeStorageAdapter.unit.spec.ts
│   ├── NodeTypeGuardAdapter.ts
│   ├── NodeTypes.ts
│   └── NodeVaultAdapter.ts
├── lib/
│   └── pouchdb-node.ts
├── managers/            # CLI-specific managers
│   ├── CLIStorageEventManagerAdapter.ts
│   └── StorageEventManagerCLI.ts
├── serviceModules/      # Service modules (ported from main.ts)
│   ├── CLIServiceModules.ts
│   ├── DatabaseFileAccess.ts
│   ├── FileAccessCLI.ts
│   └── ServiceFileAccessImpl.ts
├── services/
│   ├── NodeKeyValueDBService.ts
│   ├── NodeLocalStorage.ts
│   └── NodeServiceHub.ts
├── test/
│   ├── test-e2e-two-vaults-common.sh
│   ├── test-e2e-two-vaults-matrix.sh
│   ├── test-e2e-two-vaults-with-docker-linux.sh
│   ├── test-push-pull-linux.sh
│   ├── test-setup-put-cat-linux.sh
│   └── test-sync-two-local-databases-linux.sh
├── .gitignore
├── entrypoint.ts         # CLI executable entry point (shebang)
├── main.ts              # CLI entry point
├── main.unit.spec.ts
├── package.json
├── README.md            # This file
├── tsconfig.json
├── util/                # Test and local utility scripts
└── vite.config.ts
```
