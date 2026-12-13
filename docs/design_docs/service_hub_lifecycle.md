---
date: 2026-11-26
self-hosted-livesync-version: "1.0.52"
commonlib-version: "0.7.0"
status: reference
---

# Service Hub hooks through the plug-in lifecycle

When adding a serviceFeature, choose a hook by the resource your handler needs and the operation that must wait for it.

This reference follows the Obsidian host in Self-hosted LiveSync 1.0.52 (`70899e2f`) and the Commonlib 0.7.0 package selected by its [lockfile](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/package-lock.json). Use the [service index](#service-index) to find a hook and [Service dependencies](#obsidian-service-dependencies) to trace construction. For runtime paths, see [DB connection recovery](#db-connection-recovery-while-the-application-is-ready) and [Vault edits and incoming revisions](#vault-edits-and-incoming-revisions). [Other hosts](#other-hosts) identifies where the sequence differs.

The start-up, readiness, and reset sections also cite Self-hosted LiveSync 1.0.54 (`48249603`) and Commonlib 0.9.1 (`9111fcf`) where the behaviour has been checked against those revisions. The [unreleased Obsidian start-up order](#obsidian-start-up-with-database-identity-checks-unreleased) records the subsequent change to the first database open.

Two concrete examples of choosing by resource and wait boundary:

- Obsidian can request setting definitions inside `addSettingTab()`. The `appLifecycle.onSettingLoaded` handler seeds the tab with the saved settings before registering it, so those first definitions use the saved values. At this point the first local DB open is still ahead. [Settings tab decision](../adr/2026_08_declarative_settings_adapter.md) · [Tab registration](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/features/ModuleObsidianSettingTab.ts#L11-L17)
- Obsidian enables file reflection recovery. Its `appLifecycle.onBeforeUnload` handler stops observing file changes, waits for pending document applications, and saves the remaining work to the key-value store. Control waits for this handler before the later `onUnload` phase closes the store. [Obsidian configuration](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/main.ts#L245) · [Unload binding](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/replication/index.ts#L185-L219) · [Result processor shutdown](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/replication/ReplicateResultProcessor.ts#L356-L365) · [Key-value store lifetime][kv]

## Lifecycle at a glance

Follow each column down the ordinary configured start-up path in the released versions above. The middle column tracks the application ready flag. The right column tracks resources that can become available earlier or be replaced later. The loop groups operations with independent triggers.

```mermaid
sequenceDiagram
    participant H as Obsidian host
    participant A as Application lifecycle
    participant S as Service resources
    H->>S: Construct plug-in and Hub (creating Services)
    H->>A: Construct core, compose features, and bind handlers
    H-)A: onload starts control.onLoad
    A->>S: Load settings, then await<br/>appLifecycle.onSettingLoaded
    A->>S: Open the local DB
    S-->>A: DB open returns
    Note over A,S: DB ready on successful open<br/>Application isReady() still false
    A->>S: Run onLoaded, then await add-on loads
    A->>H: Register workspace layout callback
    H->>A: Layout callback enters control.onReady
    A->>S: Run onLayoutReady, then initialiseDatabase
    S->>S: Check DB, scan Vault, run onDatabaseInitialised
    S->>S: Await commitPendingFileEvents
    S->>A: markIsReady sets isReady() to true
    A->>S: onFirstInitialise, then applySettings
    Note over A,S: Additional start-up checks run in the background
    loop While running, as triggered
        alt Synchronisation
            A->>S: Check admission and run the selected Replicator
        else Settings or visibility change
            A->>S: Suspend or resume eligible work
        else Database recovery
            A->>S: Probe current DB and reopen if needed
        end
    end
    H-)A: onunload starts control.onUnload
    A->>S: Emit EVENT_PLUGIN_UNLOADED
    A->>S: Await onBeforeUnload, then onAppUnload
    A->>S: Stop scheduled work and processors, then await onUnload
    A->>A: hasUnloaded() becomes true
    A->>S: Await local DB close
    A->>A: Emit EVENT_PLATFORM_UNLOADED and remove listeners
```

The two open arrowheads mark Obsidian callbacks that return `void` while the internal sequence continues. In particular, the log handler stays registered until the asynchronous shutdown settles. A hook can also launch work of its own. Its caller waits only for the promise the handler returns. [Obsidian entry points][host] · [Shutdown test][host-unload-test]

## Service index

The names below are accessors on `services`. A Service can own a resource, invoke a hook, or register a handler on another Service. Registration normally happens during composition, though a feature can also register a handler dynamically at runtime (for example, the language feature registers an `onUnload` cleanup handler inside `onLayoutReady` when it shows a reminder). Invocation happens when a caller reaches the corresponding step. [Service Hub contract][hub] · [Obsidian Service Hub][obsidian-hub] · [Service and Module composition](service_feature_and_legacy_module_boundaries.md)

| Service | Where to look when choosing a hook |
|---|---|
| `control` | Drives [load and ready](#start-up), [settings application](#settings-and-suspension), and [shutdown](#shutdown). Its methods call handlers registered on other Services. |
| `appLifecycle` | [Start-up](#start-up), [suspension and resumption](#settings-and-suspension), and [plug-in shutdown](#shutdown). Owns the application ready flag. Diagnostic callers can also request `getUnresolvedMessages()`. |
| `setting` | [Settings load, save, and application](#settings-and-suspension). |
| `database` | Selects, opens, resets, recovers, and closes the [local database](#local-database-and-vault). |
| `databaseEvents` | Coordinates dependent owners during [physical DB transitions and application preparation](#local-database-and-vault). |
| `vault` | Owns the [Vault scan](#local-database-and-vault). Its target and ignore predicates are per-path queries. [Vault Service][vault] |
| `fileProcessing` | Dispatches [local file events](#file-events) and offers a finite completion boundary during preparation, settings changes, and synchronisation. |
| `replicator` | Owns [publication, suspension, and retirement of the active Replicator](#replicator-and-replication). |
| `replication` | Owns [run admission, incoming results, and finite completion](#replicator-and-replication). |
| `keyValueDB` | Ensures that the selected auxiliary store is open on the application settings-loaded and physical DB initialisation hooks. It reuses the open store when its key still matches. Reset and terminal unload have their own handlers. A namespaced handle can be constructed before the backing store opens. [Key-value DB Service][kv] |
| `config` | Provides scoped configuration values. Obsidian exposes `setting.config` here. [Obsidian Service Hub][obsidian-hub] |
| `API` | Supplies platform operations such as logging, Obsidian command registration through `addCommand()`, and host cleanup registration. [Obsidian API Service](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/services/ObsidianAPIService.ts) |
| `UI` | Exposes the `UI.commands` registry, dialogues, and confirmations. The public accessor is `UI`. [Obsidian UI Service](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/services/ObsidianUIService.ts) |
| `path` | Converts paths and document IDs for an operation. [Path Service][path] |
| `remote` | Opens connections and performs remote requests on demand. [Remote Service][remote] |
| `conflict` | Queues checks and selects a resolver for a file or revision. [Conflict resolution composition](service_feature_and_legacy_module_boundaries.md) |
| `tweakValue` | Checks and resolves setting mismatches with a remote during setup or synchronisation. [Module bindings](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/coreFeatures/ModuleResolveMismatchedTweaks.ts) |
| `test` | Exposes `test()` and `testMultiDevice()` for registered development checks. The standard Obsidian composition omits `ModuleDev`. [Test Service][test-service] · [Obsidian composition](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/main.ts#L181-L190) |

## Obsidian Service dependencies

Read each solid arrow **from a Service to a Service its constructor receives**. For example, `database` receives `path`, which in turn receives `setting`. Names repeated across the two views refer to the same instance. The dotted arrows show how the Hub exposes `setting.config` as `config` and passes `replicator` a callback for `API.isMobile()`. [Obsidian Service Hub][obsidian-hub]

The diagrams below show the reviewed release. In the [unreleased start-up flow](#obsidian-start-up-with-database-identity-checks-unreleased), the Hub also supplies `databaseEvents` and `replicator` to `database` at construction. Both `database` and `replicator` use the same event Service. The Hub supplies `databaseEvents` and `replication` to Obsidian's `control` for scan preparation and failure handling.

### Storage, connections, and settings

```mermaid
flowchart LR
    database --> path & vault & setting & API
    keyValueDB --> appLifecycle & databaseEvents & vault
    remote --> API & appLifecycle & setting
    path --> setting
    vault --> setting & API
    appLifecycle --> setting
    setting --> API
    config -. "setting.config" .-> setting
```

### Replication, control, and UI

```mermaid
flowchart LR
    UI --> appLifecycle & config & replicator & API & control
    control --> appLifecycle & database & fileProcessing & setting & API & replicator
    replication --> API & appLifecycle & replicator & setting & fileProcessing & database
    replicator --> setting & appLifecycle & databaseEvents
    replicator -. "isMobile()" .-> API
```

Every Service that the Hub constructs receives the shared `ObsidianServiceContext`. It also exposes the configuration store created by `setting` as `config`. Three Services have no incoming or outgoing constructor dependencies on other Services. These are `conflict`, `tweakValue`, and `test`. They receive only the context, and features access them through the Hub.

## Start-up

The plug-in constructor creates the Hub before constructing the core. Core registers central Replicator providers, creates ServiceModules and legacy Modules, and runs shared and host feature composition (including P2P provider registration) around add-on construction, before binding legacy Module handlers. A feature can borrow a ServiceModule here and resolve its active DB later when its handler runs. [Composition root](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/LiveSyncBaseCore.ts) · [Feature order](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/coreFeatures.ts) · [Commonlib composition guide][composition]

In the unreleased implementation, the host [constructs the result processor](../../src/serviceModules/replication/createReplicateResultProcessor.ts) with the other ServiceModules. Obsidian receives its recovery view before add-on registration. The [replication handlers](../../src/serviceFeatures/replication/index.ts) start listening after the add-ons register. The processor obtains the current database and key-value store when it uses them, so construction requires neither store to be open.

In the table, ‘main load’ and ‘main ready’ refer to `ModuleLiveSyncMain._onLiveSyncLoad()` and `_onLiveSyncReady()`. Within a sequential hook, lower priorities run first and equal priorities follow registration order. Both `all` and `bailFirstFailure` stop the remaining handlers on `false` or an exception and return `false`. Whether the surrounding operation also stops depends on the caller. [Handler dispatch][dispatch] · [Start-up calls][startup] · [Control Service][control]

| Hook on `appLifecycle` | Who calls it and what the handler can use | What happens when it returns |
|---|---|---|
| `onLoad` | `control.onLoad()`, started by Obsidian `onload()`. The graph is bound. The main handler starts the worker module and loads settings and the DB. | Control awaits the chain. Only success registers the workspace layout callback. |
| `onWireUpEvents` | The main load handler installs listeners before reading settings. A listener can defer work until a later event. | Load awaits dispatch, then emits `EVENT_PLUGIN_LOADED` even if the hook returned `false`. |
| `onInitialise` | Main load calls early host setup after wiring. Saved settings and the selected DB are still ahead. | Main load awaits it and stops on `false`. |
| `onSettingLoaded` | Main load has awaited `setting.loadSettings()`. Use the current settings here, for example to register the settings tab or open the settings-selected key-value store. | Main load awaits the sequential handlers. A failure stops it before `database.openDatabase()`. Compare the [Setting Service hook of the same name](#settings-and-suspension). |
| `onLoaded` | Main load reaches this hook after the first DB open returns either `true` or `false`. If open throws, load stops before this hook. Check `database.isDatabaseReady()` before using the DB. Control resolves its `activated` promise from a handler here. | Main load awaits this hook, then maps each add-on's `onload()` into `Promise.all` even if the hook returned `false`. A synchronous throw stops the map before later add-ons run, whereas a returned rejection can end load while other add-ons are still settling. |
| `onReady` | The workspace layout callback calls `control.onReady()`. In the standard Obsidian composition, `ModuleLiveSyncMain._onLiveSyncReady()` is the sole handler registered directly on this hook. It awaits `onLayoutReady` before requesting database preparation. | Control returns the chain's boolean. The workspace can deliver the callback after the plug-in has been disabled. See [disabling during start-up](#disabling-during-start-up). |
| `onLayoutReady` | The main ready handler calls this hook. Early handlers select a display language if none was saved, migrate any legacy P2P panes, and register workspace and window listeners. The start-up feature requests an onboarding invitation for an unconfigured Vault. In a configured Vault, a flag-file action can interrupt this path. [Language selection](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/onLayoutReady/enablei18n.ts#L54-L88) · [P2P panes](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/useP2PReplicatorUI.ts#L193-L215) · [Workspace listeners](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/essentialObsidian/ModuleObsidianEvents.ts#L99-L117) | Main ready awaits the hook and stops on `false`. On success it emits `EVENT_LAYOUT_READY`. If file watching or processing incoming replication results is suspended, it asks whether to keep those settings or resume and restart. This happens before database preparation. |
| `onFirstInitialise` | Main ready has accepted the [database preparation result](#local-database-and-vault). On the ordinary path the application ready flag is already set. `ServiceFileAccessBase` awaits `vaultManager.beginWatch()`, which waits for any snapshot restoration started earlier by the Vault scan and normally registers Obsidian Vault listeners (create, modify, delete, rename, and `raw`) and the workspace `editor-change` listener. The start-up feature also runs its configured checks here. [Storage access binding][storage-access] · [Obsidian watch adapter](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/managers/ObsidianStorageEventManagerAdapter.ts#L94-L115) | Main ready awaits the chain. A refusal stops the path before `control.applySettings()`. This hook runs during core start-up. A DB reopen alone skips it. |
| `onScanningStartupIssues` | After `applySettings()`, main ready launches additional checks such as the conflict scan. | The background task awaits the hook and logs failure. Main ready can return while the checks are running. |

### Start-up order in Self-hosted LiveSync 1.0.54

After `onSettingLoaded` succeeds, main load attempts to open the physical database. It reaches `onLoaded` when the attempt returns, including when it returns `false`. The workspace layout callback runs later. [Load sequence][startup-current]

During `onLayoutReady`, the default-priority host handlers run at 0. The start-up feature checks `isConfigured` at 1, ahead of SCRAM (5), Fetch (10), and Rebuild (20). In an unconfigured Vault it offers onboarding and returns `false`. A scheduled Fetch or Rebuild file can therefore remain in the Vault without its confirmation appearing. [Admission priority][layout-priority-current] · [Layout admission][startup-admission-current] · [SCRAM][suspension-flag-current] · [Fetch][fetch-flag-current] · [Rebuild][rebuild-flag-current]

This return leaves any database opened during load in place. Main ready exits before emitting `EVENT_LAYOUT_READY`, checking `suspendFileWatching` or `suspendParseReplicationResult` in its suspension prompt, or requesting the Vault scan. [Ready sequence][ready-current]

These phases describe one plug-in load. Disabling and enabling the plug-in creates a new composition. A DB reopen or a settings save can repeat narrower hooks on the same composition. [Configured start-up admission](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/startupLifecycle/startupLifecycle.ts) · [Load and ready tests](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/main/ModuleLiveSyncMain.unit.spec.ts)

See the [feature registration tables](#feature-registrations-during-start-up-and-foreground-recovery) to compare handlers across start-up and DB recovery.

### Obsidian start-up with database identity checks (unreleased)

Obsidian loads settings, registers UI and commands, and waits for the workspace
layout. Its [ordinary database open](../../src/serviceFeatures/obsidianStartupDatabase.ts)
runs on `appLifecycle.onLayoutReady` at the [Obsidian layout priority](../../src/serviceFeatures/obsidianLayoutPriority.ts)
listed below. A handler returning `false` stops the chain.

The CLI and WebApp [open the database at the end of `appLifecycle.onSettingLoaded`](../../src/serviceFeatures/startupDatabase.ts).
For CLI Fetch, this happens after the path identity is resolved and any change
is saved. If the open returns `false`, load proceeds to `onLoaded`. An exception
stops load before that hook.

| Layout priority | Operation | Effect on the database |
| --- | --- | --- |
| 1 | Check whether the Vault is configured | An unconfigured Vault reaches onboarding with the ordinary database still closed. |
| 5 | Honour a manual `redflag.md` | Stop before opening a database, even if a Fetch or Rebuild is also scheduled. |
| 10 / 20 | Handle scheduled Fetch / Rebuild | Wait for the user's decision. Cancellation preserves the saved identity. A confirmed operation owns its target. |
| 25 | Open the database for ordinary use | Reuse a database already prepared by the confirmed operation. Otherwise open the selected database and check its identity before ordinary use. A refusal stops the chain. |
| 30 | Run compatibility review | Reached only if the preceding handlers allow start-up to continue. |

When a confirmed Fetch or Rebuild recreates its local database, the Rebuilder
passes the recreated Pouch to `onLocalDatabaseRecreated` and awaits the hook
before emitting `EVENT_DATABASE_REBUILT`.
`ObsidianRebuilder` saves the identity of that Pouch. The CLI and WebApp
inherit the default method, which completes without reading the database ID.

For ordinary start-up, the main module calls `control.prepareDatabaseForStartup()`.
The Obsidian control service reads the current content-check setting and
forwards individual reflection failures to the replication service. The CLI
control service applies the scan options selected by the command.

The two ready checks answer different questions. A manual emergency stop leaves
both `database.isDatabaseReady()` and `appLifecycle.isReady()` false. On a
subsequent start without the flag, the database can pass its identity check
while both reflection switches remain enabled. Choosing **Keep LiveSync disabled**
then leaves the ordinary Vault scan suspended. The application stays unready
for synchronisation, but the open database can be inspected.
[Database identity and Fast Fetch resume](local_database_identity.md) · [Inspect a database while ordinary synchronisation stays paused](../recovery.md#inspect-a-database-while-ordinary-synchronisation-stays-paused)

### Disabling during start-up

Disabling the plug-in can finish while `control.onLoad()` is still pending. If that call later succeeds, the old instance registers its workspace layout callback. A second ordering is possible at cold start. The instance registers the callback while the layout is pending, Obsidian disables the plug-in, and the workspace then delivers the queued callback. [Obsidian entry points][host] · [Control sequence][control]

In an unconfigured test Vault on Linux Obsidian 1.12.7, the disabled instance received `appLifecycle.onReady` and `appLifecycle.onLayoutReady` in both cases. At entry, `control.hasUnloaded()` was true and `database.isDatabaseReady()` was false. The P2P feature still looked for legacy panes, and `ModuleObsidianEvents` called the registration methods for `file-open` and `visibilitychange`. A handler that uses the local DB needs to check its current readiness. See [Shutdown](#shutdown) for the signal that shutdown has begun. [Main ready handler][startup] · [Database Service][database]

In both cases the priority-1 handler requested the onboarding invitation and returned `false` because the Vault was unconfigured. Main ready returned before emitting `EVENT_LAYOUT_READY`, preparing the DB, or starting the Vault file watcher. The invitation uses a delayed notice. When its timer ran, `ObsidianConfirm` saw that shutdown had aborted its dialogue controller and discarded the notice before display. [Start-up admission](../adr/2026_07_release_notes_and_database_compatibility.md#flag-file-recovery-order) · [Invitation](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/setupObsidian/setupManagerHandlers.ts#L17-L34) · [Notice timer](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/services/ObsidianConfirm.ts#L183-L192)

## Local database and Vault

There are two useful boundaries for a handler. During physical open, `database` selects a `LiveSyncLocalDB` and that object creates a PouchDB handle and its managers. During application preparation, `prepareDatabaseForUse()` clears `appLifecycle.isReady()`, checks physical readiness, scans the Vault, and commits captured file work before setting application readiness. Ordinary Obsidian start-up uses the DB opened during load. An explicit initialisation can request a new open. [DB ownership and phases][db-guide] · [Physical DB][physical-db] · [Preparation and readiness][prepare]

In Commonlib 0.9.1, the physical initialiser sets `LiveSyncLocalDB.isReady` to `true` **before** it awaits `onDatabaseHasReady`. A refusal there rolls back the open. Even after a successful open, `AppLifecycleService.isReady()` stays false on ordinary start-up until preparation has accepted the Vault scan, run `onDatabaseInitialised`, and committed pending file events. [Physical open][local-db-current] · [Application readiness][app-lifecycle-current] · [Preparation][prepare-current]

| Hook | Caller, purpose, and state at entry | Completion and repetition |
|---|---|---|
| `database.onOpenDatabase` | `DatabaseService.openDatabaseUnlocked()` has selected and exposed a new wrapper. This is a point to prepare host state keyed by Vault name. Physical initialisation comes next. | The DB Service awaits the hook and proceeds even on `false`, though the hook chain itself stops at the first `false` or thrown error. Repeats for each new selection/open, including recovery replacement. |
| `databaseEvents.onDatabaseInitialisation` | `LiveSyncLocalDB.initializeDatabase()` has constructed PouchDB and the managers. Dependent owners can prepare before the managers initialise. | A handler returning `false` or throwing makes this hook return `false`. The initialiser rolls back and returns `false` to its caller. An underlying DB error can instead reject the open promise. Repeats on physical initialisation, including after reset. |
| `databaseEvents.onDatabaseHasReady` | The same physical initialiser has initialised managers, attached listeners, and provisionally set `LiveSyncLocalDB.isReady`. The selected DB can be used to initialise dependants such as the Replicator. | It awaits acceptance and checks the handle and ready flag again. A veto or lost handle rolls back the transition. A Vault scan can still be ahead. |
| `databaseEvents.initialiseDatabase` | Main ready requests wider preparation. `usePrepareDatabaseForUse` registers the handler. It clears application readiness, optionally opens the DB, and requires `database.isDatabaseReady()` before scanning. | The caller awaits the result. Handlers can return success, a permitted partial scan result, or failure. Any later handler can still veto. Also used by explicit preparation workflows. |
| `vault.scanVault` | Preparation asks the scanner to reconcile the selected files against the physically ready DB. Its options determine filtering, suspension handling, and whether individual file failures allow continuation. | Preparation awaits the scan. A failed scan stops it. A partial result continues only when requested, as on ordinary Obsidian start-up. Other callers can request a scan independently. |
| `databaseEvents.onDatabaseInitialised` | Preparation has accepted the scan result. The Replicator Service awaits `reinitialiseReplicator()`. The incoming replication feature starts restoring queued documents from its snapshot in the background. Its `EVENT_APPLICATION_READY` listener resumes processing documents held for readiness. [Replicator Service][replicator] · [Incoming replication handlers](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/replication/index.ts#L165-L171) | Preparation awaits the hook chain. The snapshot restore can still be running when the chain returns. A veto stops preparation. On success it awaits `fileProcessing.commitPendingFileEvents()` before calling `markIsReady()`. Repeats on wider preparation. |

`markIsReady()` sets the flag **before** emitting `EVENT_APPLICATION_READY` on the service context's event channel. Listeners see the new state. A second call while ready emits nothing. Clearing and re-establishing readiness emits again. If a later `initialiseDatabase` handler vetoes, main ready stops before `onFirstInitialise`. The veto does not undo the earlier ready flag or its event. On ordinary start-up, `onFirstInitialise`, settings application, and background checks still follow the event. Consumers that attach late can check the flag. [Application readiness tests][ready-tests] · [Preparation tests][prepare-tests] · [Start-up caller][startup]

In the 1.0.54 Obsidian host, the storage-access handler and the configured start-up checks both use the default `onFirstInitialise` priority. Storage access registers first, so the checks wait for `vaultManager.beginWatch()`. In Commonlib 0.9.1 this method awaits restoration and skips listener registration if ordered event processing has stopped accepting events. [Composition order][composition-current] · [Dispatch order][dispatch-current] · [Storage access][storage-access-current] · [Watch registration][storage-watch-current] · [Configured checks][startup-admission-current]

If a configured check then returns `false`, main ready stops before `applySettings()` and the background start-up checks. That return leaves the application ready flag and any registered Vault listeners as they were. [Ready sequence][ready-current]

### Reopen, recover, reset, or close

A physical connection can change while the application remains loaded and `appLifecycle.isReady()` is true. Resolve the current DB when an operation starts. The settings-selected name, active wrapper, and physical handle have distinct lifetimes. Obsidian's recovery feature coordinates a failed connection with file dispatch and replication. [Database Service][database] · [Obsidian recovery caller][recovery] · [Connection recovery design](local_database_connection_recovery.md)

| Hook | Caller, purpose, and state at entry | Completion and repetition |
|---|---|---|
| `database.onLocalDatabaseError` | Storage or replication code reports a local operation failure against the captured wrapper. The host checks that it still owns that connection before probing or attempting recovery. | Producers can notify asynchronously while the failed operation takes its own failure path. Handlers settle in order. A new failure can report again. |
| `databaseEvents.onBeforeDatabaseResume` | On an eligible hidden-to-visible transition, the Obsidian visibility handler requests a check of the current connection before flushing files or resuming replication. | Visibility handling awaits it. A refusal ends this transition before the flush. |
| `databaseEvents.onBeforeDatabaseRecovery` | `reopenDatabase()` has selected the failed current wrapper, cleared its physical ready flag, and retired its read waits. Dependent owners can settle work against that lifetime before close. | Reopen awaits acceptance and rechecks ownership before replacing anything. A refusal stops replacement, leaving the current wrapper selected with its physical ready flag cleared and read scope closed (and any earlier handler's pause still in effect). |
| `databaseEvents.onAfterDatabaseRecovery` | The host has either probed an already readable active connection or released its dispatch hold and committed captured file events. Retained work may retry against the current owner. | The host awaits acceptance before reporting success or taking the applicable resume path. This hook can run after a successful probe without any replacement. |
| `databaseEvents.onResetDatabase` | Physical reset has cleared DB readiness and requested active replication retirement. This is the preparation point before manager teardown and destruction. | Reset awaits the hook. A refusal stops `destroy()`. The DB Service discards the active wrapper and attempts to close it. Earlier handlers may already have released state. [Physical reset in 0.9.1][reset-current] · [Reset command][reset-service-current] |
| `database.onDatabaseReset` | The DB Service has successfully reset and reinitialised the physical DB. Dependants can rebuild state for that store. | The Service awaits acceptance. On failure it discards the failed active wrapper and the reset caller sees failure. |
| `databaseEvents.onCloseDatabase` | Explicit `LiveSyncLocalDB.close()` has cleared local readiness, stopped reads, and requested replication retirement. The physical handle is still present. | Close settles every handler sequentially and closes PouchDB even on an aggregate `false`. It then awaits manager teardown started by the physical `closed` event. Reset has a separate pre-destruction hook. |
| `databaseEvents.onUnloadDatabase` | The wrapper notifies dependants at most once per physical lifetime when its unload, close, or initialisation-rollback path is reached (so a handler can run even if the DB never became ready); a successful `resetDatabase()` destroys and reinitialises the handle without dispatching this hook. `DatabaseService.closeDatabase()` calls the wrapper's synchronous `onunload()` before awaiting its `close()`. | `onunload()` starts the shared notification. `close()` awaits it before returning. Dispatch stops on the first failure and the boolean is ignored. For work requiring a still-open physical handle, use the explicit pre-close hook above. |

### DB connection recovery while the application is ready

The application stays ready throughout this recovery. The states below describe the **local connection and file dispatch** in a configured, active Obsidian host. A local operation can fail while the connection is still readable. Both that failure and a return to the foreground can trigger a probe of the current connection. [Recovery caller][recovery] · [Connection tests](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/databaseConnectionRecovery.unit.spec.ts)

```mermaid
stateDiagram-v2
    state "Application ready" as AppReady {
        state "Current DB ready" as Active
        state "Checking current connection" as Probe
        state "DB unready, file dispatch paused" as Held
        state "DB ready, flushing captured files" as Flush
        state "Recovery failed, file dispatch paused" as Paused
        [*] --> Active
        Active --> Probe : Eligible foreground return or local DB error
        Probe --> Active : Readable (background, or active hook accepts)
        Probe --> Held : Read throws on the current DB
        Held --> Paused : No attempt left, stop failed, or no usable replacement
        Held --> Flush : Reopen succeeds, release dispatch
        Flush --> Active : Commit succeeds, recovery hook accepts
        Flush --> Active : Commit succeeds, hook vetoes (failure reported, dispatch open)
        Flush --> Paused : Commit fails, pause dispatch again
    }
```

- **Readable connection.** With no dispatch hold to release, an active host calls `onAfterDatabaseRecovery` on the existing connection, whereas a background host returns success without invoking that hook. A probe that returns `false`, for example because close has begun, ends the check. A rejected read on the still-current connection starts replacement.
- **Replacement.** The host stops new read waits, pauses file dispatch, requests suspension and Replicator retirement, and waits for work already dispatched. File events can still be admitted while dispatch is paused. A background host defers reopening until it becomes active. The host allows one reopen attempt between foreground returns, consuming that allowance before asking the DB Service to reopen (so a refused reopen still counts). If an explicit open wins the race, recovery checks the new owner before releasing the hold.
- **Return to service.** After reopening, the host releases file dispatch so the captured work can run. It awaits `commitPendingFileEvents()`, then `onAfterDatabaseRecovery`. A failed commit pauses dispatch again; because the flush path has already cleared the lost-database reference, that failure does not automatically retry on the next foreground return. A veto from the recovery hook reports failure after the flush while leaving dispatch released. Replication resumes only on an eligible path while the host is active and the application allows it. [Recovery and resumption order][recovery] · [Dispatch and admission][storage-manager]

## Feature registrations during start-up and foreground recovery

These tables cover selected participants in the Obsidian host at 1.0.54 (`48249603`) with Commonlib 0.9.1 (`9111fcf`). Each cell names the work a feature registers for that hook. A dash means the feature has no handler there. Numbers in the layout column are dispatch priorities, lowest first. [Handler dispatch][dispatch-current]

### Application start-up

For the changed position of the first physical open, see the [unreleased layout priorities](#obsidian-start-up-with-database-identity-checks-unreleased). The table below records the 1.0.54 registrations.

| Feature | `onSettingLoaded` | `onLoaded` | `onLayoutReady` | `onFirstInitialise` |
| --- | --- | --- | --- | --- |
| [Key-value store][matrix-kv] | Open the store for the selected settings | — | — | — |
| [Control Service][matrix-activated] | — | Resolve `activated` | — | — |
| [P2P UI][matrix-p2p-ui] | Update the ribbon | — | 0 · Migrate legacy panes | — |
| [Language selection][matrix-language] | — | — | 0 · Select the display language if none is saved | — |
| [Workspace events][matrix-workspace] | — | — | 0 · Register listeners | — |
| Start-up feature | — | — | 1 · Admit a configured Vault or offer onboarding | Run configured start-up checks |
| Flag files | — | — | 5 · SCRAM, 10 · Fetch, 20 · Rebuild | — |
| Compatibility review | Evaluate compatibility | — | 30 · Launch any pending review | — |
| Incoming replication | Initialise automatic replication triggers | — | — | — |
| Vault file access | — | — | — | Call `beginWatch()` |

The first physical DB open is attempted between `onSettingLoaded` and `onLoaded`. If the Vault is unconfigured, the priority-1 handler returns `false` before the SCRAM, Fetch, or Rebuild handlers can check for a flag file. A scheduled Fetch can therefore remain on disk without reaching its confirmation. In a configured Vault, each later layout handler runs only if the preceding handlers allow the chain to continue. [Load sequence][startup-current] · [Layout admission][startup-admission-current] · [Flag priorities and dispatch][matrix-flag-dispatch] · [Compatibility review][matrix-review]

On the ordinary path, Vault file access runs before the configured checks at `onFirstInitialise`. A refusal by those checks stops settings application. The application is already ready, and any Vault listeners registered by `beginWatch()` remain active. [Registration order and watch conditions](#local-database-and-vault)

### Physical open and Vault preparation

| Feature | `database.onOpenDatabase` | `onDatabaseInitialisation` | `onDatabaseHasReady` | `onDatabaseInitialised` |
| --- | --- | --- | --- | --- |
| [Obsidian DB Service][matrix-stores] | Initialise stores by Vault name | — | — | — |
| Key-value store | — | Open the selected store | — | — |
| [Replicator Service][matrix-replicator] | — | Retire the active Replicator | Reinitialise the Replicator | Reinitialise the Replicator |
| [P2P transport][matrix-p2p-db] | — | Close the P2P connection | — | — |
| [Target file filter][matrix-target] | — | — | Release checks waiting for the DB | — |
| [Incoming replication][matrix-incoming-startup] | — | — | — | Start restoring queued documents |

Both the first open and a replacement use the first three hooks. At `onOpenDatabase` the wrapper is selected and the physical Pouch handle has yet to be created. The caller proceeds even if this hook returns `false`. It then creates the Pouch and constructs `LiveSyncManagers`. During construction, `ChangeManager` subscribes to live changes. **There is no lifecycle hook between obtaining the Pouch handle and starting that subscription.** By `onDatabaseInitialisation` a refusal can roll back the open, but the subscription has already started. The last column belongs to Vault preparation after the scan. Reopening the connection alone does not dispatch it. [DB selection][db-open-current] · [Physical initialisation][local-db-current] · [Manager construction][managers-current] · [Change subscription][change-manager-current] · [Vault preparation][prepare-current]

### Foreground connection check

| Feature | `onBeforeDatabaseResume` | `onBeforeDatabaseRecovery` | `onAfterDatabaseRecovery` |
| --- | --- | --- | --- |
| [DB connection recovery][matrix-resume] | Probe the current connection or replace a known lost connection | — | — |
| Incoming replication | — | Pause reflection | Release the recovery hold and retry eligible reflections |

On an eligible foreground return, the visibility handler awaits the resume check. If the active, unpaused connection is readable, recovery calls `onAfterDatabaseRecovery` on the existing connection. The visibility handler then proceeds to its pending-file flush. A probe returning `false` ends the check. [Visibility handler][visibility-current] · [Probe and recovery][recovery-current]

If the read throws on the still-current connection, recovery takes the replacement path. `onBeforeDatabaseRecovery` can stop replacement after the old wrapper has stopped accepting reads. After a successful reopen, recovery releases file dispatch and flushes pending file events before calling `onAfterDatabaseRecovery`. A refusal there reports failure after the replacement has taken place. [Reopen decision][db-reopen-current] · [Recovery flush][matrix-recovery-flush] · [Reflection handlers][incoming-replication-current]

## File events

A watcher can accept a later change while earlier work is completing. The storage-event manager's `waitForIdle()` captures the operations and pending admissions visible when the call begins. A successful flush means that the captured work completed. A later change, even to the same file, can still be pending. [Storage events and reflection][storage-guide] · [Storage-event dispatch][storage-dispatch] · [Write and reflection paths](file_write_and_reflection_paths.md)

| Hook on `fileProcessing` | Caller and service state | Completion and repetition |
|---|---|---|
| `processFileEvent` | The manager dispatches an ordinary file operation under its per-path lock. A handler stores, deletes, or otherwise handles that event. | The manager waits for the first handler to return `true`. If none succeeds, the attempt fails. Runs per dispatched event. |
| `processOptionalFileEventWithResult` | For an internal file, the manager uses registered result-aware providers and supplies the operation's flush signal. This lets a provider finish deferred work when a flush needs it. | The manager awaits the first handled outcome. A veto fails the operation. Runs per applicable internal event. |
| `processOptionalFileEvent` | If the result-aware route has no registered handler, the manager uses this legacy notification for the internal path. | It awaits dispatch and discards the boolean. This acknowledges notification delivery only. |
| `commitPendingFileEvents` | The storage access ServiceModule waits for the manager to finish the captured batch, including work already started. A later call captures a new batch. | Preparation and settings application require success. After a failed commit, visibility handling logs and can continue, the file-open handler skips replication and conflict checks, and DB recovery pauses dispatch again before resumption. [Storage access binding][storage-access] · [Visibility and file-open callers][visibility] · [DB recovery][recovery] |

## Replicator and replication

The `replicator` Service owns the active publication. Its default bindings request retirement on physical DB initialisation and plug-in unload, and reinitialisation on both physical DB readiness and wider DB initialisation. Applying settings can retain an unchanged publication. Suspension requests a transfer stop while retaining the publication. Retirement closes admission to that publication and drains its reservations before closing the instance. The `replication` Service uses the selected provider to decide whether an operation can run. [Replicator owner][replicator] · [Host registrations][replication-feature] · [Active Replicator state diagram](replicator_architecture.md#active-replicator-lifecycle-and-exact-replacement-fence)

| Hook or owner operation | Caller, purpose, and state at entry | Completion and repetition |
|---|---|---|
| `replicator.getNewReplicator.addHandler` | Registers a legacy factory. Lifecycle publication falls back to the legacy chain only when no provider definitions are registered; direct `getNewReplicator()` calls also fall back when the selected provider definition is absent. | The owner awaits construction. Publication requires further initialisation and validation, and can occur before application readiness. |
| `replicator.onBeforeReplicatorPublication` | A new candidate has initialised its local replication state and is still private. Host handlers clear state associated with the previous publication. | The owner awaits acceptance and, for typed providers, rechecks freshness before publishing. A veto discards the candidate. Reusing the current publication skips this hook. |
| `replicator.onCloseActiveReplication()` | An owner command used during DB transitions and terminal unload. It closes admission, asks the provider to stop, drains work admitted against that publication, and closes the instance. | The owner serialises the transition with replacement. Lifecycle callers await it. Result application can request retirement asynchronously so it can release its own work. |
| `replication.onCheckReplicationReady` | The readiness evaluator has checked application readiness and asks for lightweight policy checks. Keep handlers idempotent because one operation can cross this entry point more than once. | The evaluator awaits approval. A refusal stops admission before the file flush or remote preparation. |
| `replication.onPrepareCentralRemoteReplication` | After local state, captured file work, and network checks, readiness asks for any preparation required by a central-remote provider. | Readiness awaits each handler in order. A refusal or failed preparation blocks dispatch. Providers that omit this requirement skip this step. |
| `replication.onBeforeReplicate` | General preparation runs feature checks such as optional file scans. A directional full upload calls the hook before its first attempt. A directional download and a compatibility retry skip it. The Rebuilder also calls it when reconciling after a fetch. | Each caller awaits the chain. The first result other than `true`, or a handler error, blocks that preparation step. The Rebuilder can call the hook without starting a transfer. [Directional transfer][replication] · [Rebuilder][rebuilder] |
| `replication.parseSynchroniseResult` | CouchDB dispatches incoming pull batches to the hook. Journal and P2P skip dispatch when `suspendParseReplicationResult` is set. The shared handler enqueues ordinary file revisions for processing. | The receivers await dispatch and ignore its boolean. Vault reflection can still be pending. An observer should return `true` for documents it ignores so later handlers run. [CouchDB receiver][couch-rx] · [Journal receiver][journal-rx] · [P2P receiver][p2p-rx] |
| `replication.processVirtualDocument` | The result processor checks an incoming change for virtual document handling before ordinary file routing. | It awaits handlers until the first `true`, logging and skipping exceptions. A handled change leaves this path; otherwise normal filtering and processing continue. |
| `replication.processOptionalSynchroniseResult` | During per-document application the processor offers the entry to optional features, including Hidden File Sync, after reading the required content. | It awaits handlers until the first `true`, logging and skipping exceptions. A `true` result completes this route; otherwise ordinary file application continues. |
| `replication.processSynchroniseResult` | The processor asks the first applicable handler to reflect an entry against its target revision. A handler returning `undefined` leaves it to the next handler. | The application step awaits the result. Absence of a result fails the step. A completed reflection can acknowledge the target, and handler errors propagate to the processor. |
| `replication.onFileReflectionFailed` | An ordinary Obsidian start-up scan with recovery enabled reports a failed reflection target so the recovery owner can retain it. | The scan callback awaits registration and ignores the boolean. If registration rejects, the full scanner catches the error and records that file pair as failed; with `continueOnFileFailure: true` (the same condition that enables this callback on ordinary Obsidian start-up), the scan can still return `COMPLETED_WITH_FILE_FAILURES` and allow start-up to continue. Repeats per reported failure. |
| `replication.onFiniteReplicationCompleted` | CouchDB reports successful one-shot sync or pull, including the finite catch-up before continuous replication. Push-only, cancelled, and failed attempts skip it. | CouchDB waits for all observers to settle and ignores the boolean. The reflection retry handler schedules its work to run separately, allowing the finite producer to release its activity. |
| `replication.onReplicationFailed` | A typed finite run has returned a failed outcome and released its activity and publication reservation. Recovery can now act on that attempt. | The coordinator awaits dispatch and returns the original failed outcome, even if a handler refuses and stops the chain. Repeats for qualifying failures. |
| `replication.checkConnectionFailure` | After a directional full transfer fails and releases its reservation, the registered tweak-compatibility handler examines the failure. | The caller awaits the first applicable answer. Only `CHECKAGAIN` requests one retry, bound to the same publication. [Compatibility handler](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/coreFeatures/ModuleResolveMismatchedTweaks.ts#L455) |

If a `parseSynchroniseResult` handler runs before the shared enqueue handler and returns `false` or throws, the batch never reaches the queue through that dispatch. Journal has already stored the missing Metadata revisions. It can still mark the Journal file as received and skip it on the next ordinary sync. [Dispatch rules][dispatch] · [Journal receipt][journal-receipt] · [Journal listing][journal-list]

When Journal or P2P skips dispatch during suspension, clearing `suspendParseReplicationResult` alone resumes only work already queued. Obsidian's Fast Setup reconciles the local DB and Vault in a separate scan after the fetch. [Settings save handler](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/replication/automaticTriggers.ts#L55-L66) · [Fast Setup scan](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/redFlag.simpleFetch.ts#L278-L294)

For the decision before transfer, follow the [ordered readiness checks][replication-ready] and [typed run coordinator][typed-run]. For the wait after receipt, follow the [CouchDB receiver][couch-rx], [result processor](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/replication/ReplicateResultProcessor.ts), and [per-document application](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/replication/applyReplicatedDocument.ts). The [Replication Service][replication] defines the dispatch rules for both boundaries.

## Vault edits and incoming revisions

The two routes below show how the [file event](#file-events) and [replication](#replicator-and-replication) hooks connect end to end, and can run independently. The first follows a selected ordinary file whose contents changed in the Vault. The second follows an incoming CouchDB Metadata revision through to a successful write of that file. [Obsidian watcher](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/managers/ObsidianStorageEventManagerAdapter.ts#L94-L114) · [File handler bindings][file-handler] · [CouchDB receiver][couch-rx]

```mermaid
sequenceDiagram
    participant V as Vault
    participant M as Storage event<br/>manager
    participant F as File handler
    participant D as Local DB
    participant R as CouchDB<br/>receiver
    participant P as Result<br/>processor
    participant A as App<br/>lifecycle
    Note over V,D: A file changes in the Vault
    V-)M: modify
    M->>M: Save intent snapshot
    M->>F: fileProcessing.<br/>processFileEvent
    F->>D: Store the changed file
    F-->>M: File handler succeeded
    M->>M: Save completion snapshot,<br/>then complete the attempt
    Note over V,A: A pull has written a Metadata revision to the local DB
    R->>P: replication.<br/>parseSynchroniseResult
    P-->>R: Batch enqueued
    opt Held for application readiness
        A-)P: markIsReady emits<br/>EVENT_APPLICATION_READY
        P->>P: Listener calls<br/>continueHeldDocuments
    end
    P->>D: Read content for the revision
    P->>F: replication.processSynchroniseResult
    F->>V: Apply the revision to the file
    F-->>P: Reflection completed
```

The watcher reports an edit that has already happened. On the local route, the storage-event manager saves an intent snapshot before dispatch and a completion snapshot afterwards; a failed completion save fails the attempt even if the file handler succeeded. A caller that needs its local DB work to settle uses `commitPendingFileEvents()`. On the incoming route, the receiver waits for the batch handler, while the processor schedules its ordinary queue snapshot separately. For a document entry, the processor compares against the first queued entry for that document ID: it skips a duplicate revision, and when both have the same deletion status it replaces all queued entries for that ID. It awaits file application for the changes it takes through that step. Its `EVENT_APPLICATION_READY` listener wakes work held for readiness, and explicit suspension still applies. [Receive and ready bindings][replication-feature] · [Receive queue](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/replication/ReplicateResultProcessor.ts#L826-L856) · [Per-document application](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/replication/applyReplicatedDocument.ts)

After a reflection failure, a retained revision can be `waiting` for the local DB, for remote content, or for both. `onAfterDatabaseRecovery` and `onFiniteReplicationCompleted` trigger checks for their respective resources. Once all recorded resources have recovered, that revision is eligible for one automatic retry. A revision in `review` is available for manual retry. [Recovery bindings][replication-feature] · [Reflection states and retry limits](chunk_transport_failure_recovery.md#state-and-retry-limit)

## Settings and suspension

Loading, saving, and applying settings are separate operations. A save can occur before the application is ready or while it is running. For work that must finish **before the first local DB open**, use the sequential `appLifecycle.onSettingLoaded`. The similarly named hook on `setting` is a notification launched from inside `loadSettings()`. [Settings implementation][setting] · [Obsidian storage bindings](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/services/ObsidianSettingService.ts) · [Start-up caller][startup]

| Hook on `setting` | Caller, purpose, and state at entry | Completion and repetition |
|---|---|---|
| `onSettingLoaded` | At the end of each successful base `loadSettings()`, the Setting Service supplies the prepared runtime settings to observers such as the settings UI (before Obsidian's override finishes SyncGuard reads or migration writes). | Load launches the parallel handlers and continues without awaiting them. Their completion can overlap the application settings-loaded hook. |
| `onSettingChanged` | The same load path launches a second notification with the current settings immediately after invoking `setting.onSettingLoaded`. | Parallel and detached. In 0.7.0 only a successful settings load emits it. |
| `onBeforeSaveSettingData` | Save preparation supplies the proposed and previously persisted settings. Handlers can return patches, for example an updated tweak timestamp. | Save awaits parallel results and applies the returned patches in dispatch order. Error results are skipped. Runtime patches are committed after the writes succeed. |
| `onSettingSaved` | After a successful write and commit, Obsidian's handler emits `EVENT_SETTING_SAVED` on `services.context.events`. The main Module subscribes through `eventHub`, the same instance in this host. | Save returns without waiting for application or UI reload. The listener starts a separate task. If the physical DB is ready, that task awaits `control.applySettings()`. It then emits `EVENT_REQUEST_RELOAD_SETTING_TAB`, including when the DB check skipped application. An application error skips the reload request. [Event channel](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/services/ObsidianServiceContext.ts#L45) · [Save listener](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/main/ModuleLiveSyncMain.ts#L120-L136) · [Tab listener](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/features/SettingDialogue/ObsidianLiveSyncSettingTab.ts#L436-L438) |

Changing configuration encryption uses the same prepare, write, and commit steps, including both save hooks. Obsidian's SyncGuard preferences have their own persistence path. When a preference changes, `setSyncGuardSetting()` writes it to `config` and emits `EVENT_SYNC_GUARD_PREFERENCES_CHANGED`. [Settings implementation][setting] · [SyncGuard preferences](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/services/ObsidianSettingService.ts#L89-L99)

`control.applySettings()` is called during start-up and can run again after a save. It awaits the following hooks in order. A hook's `false` result can stop the remaining handlers **within that hook**. Control ignores those booleans, except that it requires success from the intervening file commit. [Control Service][control] · [Scheduling handlers](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/replicationScheduling.ts) · [Settings application tests][control-tests]

| Hook | Caller, purpose, and state at entry | Completion and repetition |
|---|---|---|
| `appLifecycle.onSuspending` | Control invokes this hook before applying settings. Registered handlers request transfer cancellation and disable scheduling. Visibility handling and DB recovery can also request this reversible stop. The hook itself leaves the explicit suspended flag alone. | The invoking path awaits dispatch. The active Replicator may be retained. P2P has a separately owned room session to release. |
| `setting.onBeforeRealiseSetting` | Control allows scheduling to prepare before refreshing the local DB's settings. | After dispatch it refreshes DB settings and awaits `commitPendingFileEvents()`. A failed commit throws before settings realisation or resumption. |
| `setting.onRealiseSetting` | The DB has received the new settings and the file commit succeeded. Owners can reconfigure optional features and retain or replace the Replicator. | After dispatch Control tests `isSuspended()`. An explicit suspension or unconfigured Vault ends this application path here. |
| `appLifecycle.onResuming` | Eligible settings application, foreground return, or DB recovery prepares features for transfer again. | These callers await dispatch before invoking `onResumed`. Individual handlers can start separate work. |
| `appLifecycle.onResumed` | Resume preparation has run on the ordinary Obsidian path. Owners can restore scheduling or request transfers according to the current settings. | The caller awaits the returned promises. An independently scheduled transfer can still be pending. Settings application then invokes `onSettingRealised`. |
| `setting.onSettingRealised` | Control has run the resume hooks for this application of settings. Filters and scheduling can refresh against the applied configuration. | Control awaits this final hook and returns. Visibility-only resumption has a separate entry point. |

On Obsidian, visibility changes and focus or blur schedule a debounced check. Ordinary handling requires a configured, ready application and a change in document visibility. The application can stay ready while transfer is paused. When a foreground return is not exited early (for example by file-watching suspension, an unfocused window, or cancelling a pending bounded-work suspension), it first awaits `onBeforeDatabaseResume`. A pending-file commit failure is logged here. Bounded work can defer suspension, and desktop background replication can keep an eligible channel active on hide. When the window becomes visible in LiveSync mode, the host can deliberately suspend before resuming to refresh that channel. These transitions can repeat without another plug-in load. [Visibility policy][visibility] · [Visibility tests](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/essentialObsidian/ModuleObsidianEvents.unit.spec.ts)

Three settings operations also dispatch to features during setup, configuration, or reconstruction. Callers of `suspendAllSync` and `suspendExtraSync` decide when to save the changed settings, whereas `enableOptionalFeature` handlers such as Hidden File Sync and Customisation Sync save their own settings directly. [Rebuilder][rebuilder] · [Obsidian settings actions](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/features/SettingDialogue/PaneSyncSettings.ts)

| Hook on `setting` | Caller and purpose | Completion |
|---|---|---|
| `suspendAllSync` | Setup, recovery, and CLI start-up can ask the Rebuilder to disable automatic sync settings. Its handler also invokes `suspendExtraSync`. | These callers await dispatch. This operation changes sync settings independently of the application suspended flag. |
| `suspendExtraSync` | Rebuilder and setup operations ask optional features to suspend their own sync policies. | Callers await sequential dispatch. A failing handler skips the remaining handlers in this chain. |
| `enableOptionalFeature` | A settings action passes an operation such as `MERGE`, `FETCH`, or `OVERWRITE` to the optional feature handlers. | The action awaits dispatch and ignores the boolean. Repeats when explicitly requested. |

## Shutdown

Use `appLifecycle.onBeforeUnload` for work that must finish before Control cancels tasks, stops processors, and closes the local DB. Return the promise that represents your preparation. Each owner can start retiring its own resources in this phase. A handler that needs a particular DB must still account for partial start-up and prior DB closure. Use `appLifecycle.onUnload` to retire resources owned for the plug-in lifetime. For a resource tied to **each physical DB**, choose a [database hook](#reopen-recover-reset-or-close).

| Hook on `appLifecycle` | State when `control.onUnload()` invokes it | Who waits and what failure changes |
|---|---|---|
| `onBeforeUnload` | Control has emitted `EVENT_PLUGIN_UNLOADED`. Its task cancellation and terminal DB close are still ahead. The storage access handler asks the manager to stop accepting events, flush captured work, and save its final pending snapshot. | Control settles **every** preparation handler in order, even after a refusal or exception. A failed flush can leave operations in the snapshot. A rejected final snapshot fails preparation. Control logs failure, continues cleanup, and rejects after cleanup if preparation failed (unless a terminal DB close rejection takes precedence first). |
| `onAppUnload` | Preparation has settled. Owners can act before Control cancels periodic and scheduled tasks and stops running processors. | Control awaits the parallel handler results. Individual errors are collected and Control proceeds to cancellation. |
| `onUnload` | Control has issued those stop calls. Owners retire the active Replicator, release host resources, and close the auxiliary key-value store here. Control has yet to request the terminal local DB close. | Control awaits sequential dispatch. A refusal or exception skips later handlers in **this** chain. Control still sets `hasUnloaded()` to true and awaits `database.closeDatabase()`. On completion it emits `EVENT_PLATFORM_UNLOADED` and removes listeners. |

`EVENT_PLUGIN_UNLOADED` tells subscribers that shutdown **has begun**. For example, the scheduling feature stops scheduling replication on receipt. Handlers that Control must wait for return their work from `onBeforeUnload`. After the terminal DB close resolves, Control emits `EVENT_PLATFORM_UNLOADED` and removes the event listeners. If close rejects, `hasUnloaded()` is already true and Control exits before emitting that event or removing the remaining listeners. Obsidian's own `onunload()` returns without a completion promise. An abrupt process exit can interrupt the internal sequence. [Scheduling listener](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/replicationScheduling.ts#L431-L433) · [Obsidian entry point][host] · [Control sequence][control] · [Storage manager][storage-manager] · [Shutdown ordering tests][control-tests]

## Other hosts

| Host | Where its sequence differs |
|---|---|
| CLI | Command start-up awaits `control.onLoad()`, temporarily suspends sync settings, and awaits `control.onReady()` directly. If ready returns `false` or throws, the CLI awaits unload and aborts that command. Its signal-triggered shutdown routine also awaits `control.onUnload()` before exiting. [CLI entry point](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/apps/cli/main.ts) |
| WebApp | `startCore()` checks the load result and awaits the ready call directly. It continues after the ready call resolves without testing its boolean. Manual file import has its own completion checks before publishing readiness. Shutdown awaits storage-event cleanup and then Control's unload in a `finally` block. [WebApp runtime](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/apps/webapp/WebAppRuntime.ts) |
| WebPeer | Its specialised runtime loads settings, checks local DB open, calls `markIsReady()`, emits `EVENT_LAYOUT_READY`, and awaits `appLifecycle.onResumed()` for P2P start-up. Its start and shutdown callers share the respective promises. This path establishes readiness without the Obsidian Vault scan. [WebPeer runtime](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/apps/webpeer/src/WebPeerRuntime.ts) · [Host ordering tests](https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/test/apps/webpeer/WebPeerRuntime.unit.spec.ts) |

[host]: https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/main.ts#L249-L267
[host-unload-test]: https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/main.onunload.unit.spec.ts
[obsidian-hub]: https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/services/ObsidianServiceHub.ts
[startup]: https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/main/ModuleLiveSyncMain.ts
[recovery]: https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/databaseConnectionRecovery.ts
[visibility]: https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/modules/essentialObsidian/ModuleObsidianEvents.ts
[replication-feature]: https://github.com/vrtmrz/obsidian-livesync/blob/70899e2fd44277e564173d2c45ee7fde6f499185/src/serviceFeatures/replication/index.ts
[hub]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/ServiceHub.ts
[composition]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/docs/service-feature-composition.md
[dispatch]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/lib/HandlerUtils.ts
[control]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/base/ControlService.ts
[kv]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/base/KeyValueDBService.ts
[path]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/base/PathService.ts
[remote]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/base/RemoteService.ts
[vault]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/base/VaultService.ts
[test-service]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/base/TestService.ts
[db-guide]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/docs/database-lifecycle.md
[database]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/base/DatabaseService.ts
[physical-db]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/pouchdb/LiveSyncLocalDB.ts
[prepare]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/serviceFeatures/prepareDatabaseForUse.ts
[ready-tests]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/base/AppLifecycleService.unit.spec.ts
[prepare-tests]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/serviceFeatures/prepareDatabaseForUse.unit.spec.ts
[storage-guide]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/docs/storage-events-and-reflection.md
[storage-dispatch]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/managers/StorageEventManager/processing.ts
[storage-access]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/serviceModules/ServiceFileAccessBase.ts
[storage-manager]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/managers/StorageEventManager.ts
[file-handler]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/serviceModules/ServiceFileHandlerBase.ts
[replicator]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/base/ReplicatorService.ts
[replication]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/base/ReplicationService.ts
[replication-ready]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/base/ReplicationService.readiness.ts
[typed-run]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/base/ReplicationService.typedReplication.ts
[couch-rx]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/replication/couchdb/LiveSyncReplicator.ts
[journal-rx]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/replication/journal/JournalSyncCore.ts#L819-L824
[journal-receipt]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/replication/journal/JournalSyncCore.ts#L944-L962
[journal-list]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/replication/journal/JournalSyncCore.ts#L758-L765
[p2p-rx]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/replication/trystero/P2PRoomSessionOwner.ts#L593-L605
[setting]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/base/SettingService.ts
[rebuilder]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/serviceModules/Rebuilder.ts
[control-tests]: https://github.com/vrtmrz/livesync-commonlib/blob/484c164450d61deb2e301582b60cb9b5f9fa977f/src/services/base/ControlService.unit.spec.ts

[startup-current]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/modules/main/ModuleLiveSyncMain.ts#L141-L170
[ready-current]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/modules/main/ModuleLiveSyncMain.ts#L52-L118
[layout-priority-current]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/serviceFeatures/startupLifecycle/startupLifecycle.ts#L17
[composition-current]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/LiveSyncBaseCore.ts#L87-L97
[startup-admission-current]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/serviceFeatures/startupLifecycle/startupLifecycle.ts#L111-L173
[suspension-flag-current]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/serviceFeatures/redFlag.ts#L566
[fetch-flag-current]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/serviceFeatures/redFlag.ts#L210
[rebuild-flag-current]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/serviceFeatures/redFlag.ts#L524
[local-db-current]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/pouchdb/LiveSyncLocalDB.ts#L281-L355
[app-lifecycle-current]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/services/base/AppLifecycleService.ts#L135-L168
[prepare-current]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/serviceFeatures/prepareDatabaseForUse.ts#L39-L85
[storage-access-current]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/serviceModules/ServiceFileAccessBase.ts#L61-L79
[dispatch-current]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/services/lib/HandlerUtils.ts#L215-L275
[storage-watch-current]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/managers/StorageEventManager.ts#L747-L763
[reset-current]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/pouchdb/LiveSyncLocalDB.ts#L460-L469
[reset-service-current]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/services/base/DatabaseService.ts#L316-L343
[matrix-flag-dispatch]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/serviceFeatures/redFlag.ts#L565-L609
[matrix-review]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/serviceFeatures/compatibilityReview.ts#L177-L187
[db-open-current]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/services/base/DatabaseService.ts#L228-L265
[managers-current]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/managers/LiveSyncManagers.ts#L46-L93
[change-manager-current]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/managers/ChangeManager.ts#L34-L106
[visibility-current]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/serviceFeatures/obsidianVisibilityLifecycle.ts#L194-L252
[recovery-current]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/serviceFeatures/databaseConnectionRecovery.ts#L118-L206
[db-reopen-current]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/services/base/DatabaseService.ts#L164-L199
[matrix-recovery-flush]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/serviceFeatures/databaseConnectionRecovery.ts#L79-L105
[incoming-replication-current]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/serviceFeatures/replication/index.ts#L100-L118
[matrix-kv]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/services/base/KeyValueDBService.ts#L114-L132
[matrix-activated]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/services/base/ControlService.ts#L47-L64
[matrix-p2p-ui]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/serviceFeatures/useP2PReplicatorUI.ts#L111-L215
[matrix-workspace]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/modules/essentialObsidian/ModuleObsidianEvents.ts#L250-L258
[matrix-stores]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/modules/services/ObsidianDatabaseService.ts#L7-L15
[matrix-replicator]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/services/base/ReplicatorService.ts#L87-L93
[matrix-p2p-db]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/replication/trystero/useP2PReplicatorFeature.ts#L158-L165
[matrix-target]: https://github.com/vrtmrz/livesync-commonlib/blob/9111fcfd8135dd8ea5cdc7dba7a37745ab448631/src/serviceFeatures/targetFilter.ts#L52-L70
[matrix-incoming-startup]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/serviceFeatures/replication/index.ts#L165-L173
[matrix-resume]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/serviceFeatures/databaseConnectionRecovery.ts#L319-L329
[matrix-language]: https://github.com/vrtmrz/obsidian-livesync/blob/48249603a6c0477141c8f905d17bb15d7b013bb1/src/main.ts#L201-L205
