NOTE: This document not completed. I'll improve this doc in a while. but your contributions are always welcome.

# Settings of Self-hosted LiveSync

There are many settings in Self-hosted LiveSync. This document describes each setting in detail (not how-to). Configuration and settings are divided into several categories and indicated by icons. The icon is as follows:

On Obsidian 1.13 or later, the root settings page is organised by task. On an unconfigured installation, **Quick Setup** appears first, followed by **Synchronisation** and **General Settings**. Once this plug-in has been configured, **Synchronisation** and **General Settings** appear first, followed by **Set up other devices** and **Quick Setup**. Earlier supported Obsidian versions retain a pane-based interface with the same controls; they open **Quick Setup** when unconfigured and **General Settings** when configured.

| Icon | Root group               | Contents or availability                                      |
| :--: | ------------------------ | ------------------------------------------------------------- |
|  🧙‍♂️  | Quick Setup              | Setup URI, onboarding, and enable actions                     |
|  🔄  | Synchronisation          | Remote Configuration and Sync Settings                        |
|  ⚙️  | General Settings         | Appearance, Logging, and Extra menus                          |
|  📲  | Set up other devices     | Copy a Setup URI or show its QR code after configuration      |
|  🛠️  | Maintenance and recovery | Maintenance and Hatch                                         |
|  🧩  | Extra features           | Selector and Customisation sync when advanced features appear |
|  🔧  | Advanced settings        | Advanced, Power users, and Patches when their modes appear    |
|  ℹ️  | Help and information     | Help and troubleshooting, and Change Log                      |

## Feature maturity for 1.0

The following status applies to optional and compatibility features in the 1.0 line:

| Status               | Features                                                                                                                                              | 1.0 policy                                                                                                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Supported, opt-in    | Peer-to-Peer Synchronisation, Hidden File Sync, and Customisation Sync                                                                                | Maintained and covered by focused real-runtime tests. Enable them only where their separate setup and operational constraints are acceptable.                                   |
| Maintained, advanced | Data Compression                                                                                                                                      | Available as an explicit storage and bandwidth trade-off. It remains disabled by default because the measured processing and memory costs outweigh the mixed-dataset saving.    |
| Beta or experimental | JWT authentication, ignore files, automatic newer-file conflict resolution, and Garbage Collection V3 for CouchDB                                     | Retained for explicit testing and specialised use. They remain disabled by default and are not part of the minimum supported setup.                                             |
| Compatibility only   | V1 dynamic iteration counts, the old IndexedDB adapter, non-current hash algorithms, Eden chunks, and the stored `doNotUseFixedRevisionForChunks` key | Existing settings and data remain readable. New Vaults use the current defaults, and compatibility controls are shown only where a migration or recovery path still needs them. |

### Apply changes which require initialisation

Some compatibility settings are not saved immediately. They remain pending
until **Apply** is selected. The Apply action remains visible on the root
settings page and on the relevant child page. The following dialogue asks which
existing data should be used after restarting:

- **Reset Synchronisation on This Device** reconstructs this device's local
  database from the configured remote. For P2P, an online source device is
  selected after restart.
- **Overwrite Server Data with This Device's Files** reconstructs the local and
  remote databases from this Vault. The P2P equivalent prepares only this
  device from its current Vault files.
- **Review another way to apply these settings** returns to a separate choice
  between keeping the changes pending and applying them without initialisation.
  Applying them alone is an advanced compatibility fallback and can make the
  device incompatible with its existing synchronisation data.

LiveSync reserves the selected next-start operation before saving the pending
settings. If validation or that reservation fails, the settings remain
unapplied and the settings-only fallback is not offered.

| Icon | Description                                                        |
| :--: | ------------------------------------------------------------------ |
|  💬  | [0. Change Log](#0-change-log)                                     |
|  🧙‍♂️  | [1. Quick Setup and Extra menus](#1-quick-setup-and-extra-menus)   |
|  ⚙️  | [2. General Settings](#2-general-settings)                         |
|  🛰️  | [3. Remote Configuration](#3-remote-configuration)                 |
|  🔄  | [4. Sync Settings](#4-sync-settings)                               |
|  🚦  | [5. Selector (Advanced)](#5-selector-advanced)                     |
|  🔌  | [6. Customisation sync (Advanced)](#6-customisation-sync-advanced) |
|  🧰  | [7. Hatch](#7-hatch)                                               |
|  🔧  | [8. Advanced (Advanced)](#8-advanced-advanced)                     |
|  💪  | [9. Power users (Power User)](#9-power-users-power-user)           |
|  🩹  | [10. Patches (Edge Case)](#10-patches-edge-case)                   |
|  🎛️  | [11. Maintenance](#11-maintenance)                                 |

## 0. Change Log

This pane always shows the current release history. It does not track whether a particular plug-in version has been read and does not open automatically after an ordinary update.

Internal database or settings compatibility reviews use a separate safety dialogue, not this pane. After the Obsidian layout is ready, a pending review opens as **Synchronisation paused for compatibility review**. The dialogue explains why remote synchronisation has been paused and preserves the automatic synchronisation choices which were configured before the update. Closing it or selecting **Keep synchronisation paused** leaves synchronisation paused. Use the persistent Notice's **Review why** link, or run the `Review why synchronisation is paused` command, to reopen it. Opening **Change Log** does not acknowledge the review.

An absent device-local acknowledgement alone does not require a review, including when adding a device or opening a copied Vault in a new profile. LiveSync records the current internal database version if no other review is pending. An existing unconfigured Vault remains in onboarding; its next configured start evaluates compatibility before recording an absent marker. Known version differences, an invalid marker, settings-schema issues, and an already saved review still require attention. When the detected state can be handled by the running version, **Resume synchronisation** records the current internal database version and restores the configured behaviour. An older installation cannot dismiss a pause caused by a newer database or settings version.

## 1. Quick Setup and Extra menus

Quick Setup contains the actions used to configure Self-hosted LiveSync. On Obsidian 1.13 or later these actions appear on the root settings page. In the pane-based interface, they remain available together on the **Quick Setup** pane.

An unconfigured installation does not open the onboarding dialogue automatically or scan the Vault into the local database. A long-lived Notice offers the onboarding action. If the Notice is dismissed, use **Rerun Onboarding Wizard** in the root **Quick Setup** group on Obsidian 1.13 or later. On earlier supported Obsidian versions, open **Self-hosted LiveSync settings** → **Quick Setup** → **Rerun Onboarding Wizard**.

Choose the new-device path when this device owns the files which should initialise synchronisation. Choose the existing-device path when it should receive an established remote state. The wizard reserves Rebuild or Fetch respectively before enabling the settings and requesting a restart, so the selected initialisation runs before the ordinary start-up scan.

### 1. Setup actions

Most preferred method to setup Self-hosted LiveSync. You can setup Self-hosted LiveSync with a few clicks.

#### Connect with Setup URI

Set up Self-hosted LiveSync with a Setup URI [copied from a working device](#copy-the-current-settings-to-a-setup-uri) or generated by the setup script.

A current Setup URI retains its remote profiles, display names, and separate main and P2P selections. Older Setup URIs containing only flat connection settings remain supported and are migrated to a remote profile when applied.

Choose the action for the device being configured:

| Choice | Effect |
| --- | --- |
| **⚠️ Initialise or overwrite the remote** | Initialise the remote from this Vault. Existing data on the remote is overwritten. |
| **🔗 Join this device** | Join an existing remote and Fetch its synchronisation data onto this device. Use this for an additional device. |
| **⚙️ Apply settings only (advanced)** | Apply the settings without rebuilding or fetching. Use this only when this device already has compatible synchronisation data. |

#### Manual setup

Step-by-step setup for Self-hosted LiveSync. You can setup Self-hosted LiveSync manually with Minimal setting items.

Completing manual CouchDB, Object Storage, or P2P setup creates the corresponding remote profile without replacing profiles which are already saved. CouchDB and Object Storage setup select the new profile as the main remote. P2P setup selects it for P2P use and, when the wizard is enabling LiveSync, also selects it as the main remote. A descriptive display name is generated and can be changed later.

#### Enable LiveSync

This button only appears when the setup was not completed. If you have completed the setup manually, you can enable LiveSync on this device by this button.

### 2. Set up other devices

#### Copy the current settings to a Setup URI

Copy the current settings from a working device, then [open the Setup URI on the additional device](#connect-with-setup-uri). Keep the URI and its separate passphrase private.

After entering the passphrase, choose **Time-bound** or **Compatible (no time limit)** in **Setup URI availability**:

- **Time-bound** is the default. The dialogue shows the exact end time in this device's local time zone. It is the end of the current fixed seven-day UTC window, so the remaining time may be less than seven days. Receiving devices need a version which supports Time-bound Setup URIs.
- **Compatible (no time limit)** uses the existing encrypted URI format without a time condition. Older receiving devices must still support the settings carried by the URI.

The time condition is checked when opening the URI. Settings and credentials already imported remain usable afterwards. It does not revoke remote access or prevent reuse after rolling the device clock back. Generate a fresh URI from a working device if the displayed time has passed.

QR code sharing uses its existing format and has no time condition. Keep the QR code private because it carries the shared settings and credentials.

### 3. Extra menus

To keep the settings dialogue concise, some menus and features are hidden by default. On Obsidian 1.13 or later, enable them through **General Settings** → **Extra menus**. In the pane-based interface, the same controls appear in General Settings.

#### Enable advanced features

Setting key: useAdvancedMode

Following panes will be shown when you enable this setting.
| Icon | Description |
| :--: | ------------------------------------------------------------------ |
| 🚦 | [5. Selector (Advanced)](#5-selector-advanced) |
| 🔌 | [6. Customisation sync (Advanced)](#6-customisation-sync-advanced) |
| 🔧 | [8. Advanced (Advanced)](#8-advanced-advanced) |

#### Enable poweruser features

Setting key: usePowerUserMode

Following panes will be shown when you enable this setting.
| Icon | Description |
| :--: | ------------------------------------------------------------------ |
| 💪 | [9. Power users (Power User)](#9-power-users-power-user) |

#### Enable edge case treatment features

Setting key: useEdgeCaseMode

Following panes will be shown when you enable this setting.
| Icon | Description |
| :--: | ------------------------------------------------------------------ |
| 🩹 | [10. Patches (Edge Case)](#10-patches-edge-case) |

## 2. General Settings

### 1. Appearance

For icon meanings, progress counters, and CSS snippets, see the [status display guide](tips/status-display.md).

#### Display Language

Setting key: displayLanguage

You can change the display language. It is independent of the system language and/or Obsidian's language.
Note: Not all messages have been translated. And, please revert to "Default" when reporting errors. Of course, your contribution to translation is always welcome!

#### Show status inside the editor

Setting key: showStatusOnEditor

We can show the status of synchronisation inside the editor.

Reflected after reboot

#### Show status as icons only

Setting key: showOnlyIconsOnEditor

Show status as icons only. This is useful when you want to save space on the status bar.

#### Show status on the status bar

Setting key: showStatusOnStatusbar

We can show the status of synchronisation on the status bar. (Default: On)

#### Show status icon instead of file warnings banner

Setting key: hideFileWarningNotice

If enabled, a framed icon inside the status replaces the file warnings banner: 📄⛔ for a file excluded from synchronisation, or 📄⚠️ for a compatibility warning alone. If both apply, the status shows 📄⛔. The marker does not include details.

#### Network warning style

Setting key: networkWarningStyle

How to display network errors when the sync server is unreachable.

#### Protect the workspace during a large catch-up (opt-in)

Setting key: syncGuardEnabled

When enabled on this device, the workspace temporarily blocks interaction after a large batch of incoming note changes is detected during CouchDB LiveSync startup or resume. Incoming changes continue to be received and applied while the workspace is protected. The overlay can be bypassed at any time, including when synchronisation fails or the remote is unavailable. The preference is device-local; it does not affect other synchronising devices.

Both SyncGuard preferences are stored locally for this device, Vault, and [Database suffix](#database-suffix), separately from the main plug-in settings. They are not transferred through Setup URIs. Existing values saved by earlier test builds are migrated to device-local storage when the plug-in starts.

Applying a Database suffix change restarts Obsidian. After restart, check both SyncGuard preferences for the selected suffix before relying on the overlay.

The threshold avoids interruption for ordinary small transfers. However, the number of changes cannot be known before they arrive: some notes may be updated before the guard activates. The guard is a user-interface aid, not an atomic Vault snapshot or a restriction on other plug-ins and external tools. It does not apply to other remote types or to ordinary live changes after the initial catch-up.

**Continue without waiting** releases the workspace while synchronisation continues, so some notes may still be out of date. SyncGuard is primarily a start-up or resume safeguard; after a manual bypass, an internal reconnection does not necessarily show the overlay again. Check the synchronisation status when you need to know whether later changes have settled.

#### Minimum received files to protect the workspace

Setting key: syncGuardMinimumFiles

The number of distinct incoming note Metadata documents required to activate the guard during a catch-up (default: 20). Chunk documents and repeated revisions of the same note do not increase the count. After activation, the guard remains until the network catch-up completes successfully and all observed local application work settles. If the catch-up fails, use **Continue without waiting** to work offline.

### 2. Logging

#### Show only notifications

Setting key: lessInformationInLog

Prevent logging and show only notification. Please disable when you report the logs

#### Verbose Log

Setting key: showVerboseLog

Show verbose log. Please enable when you report the logs

### 3. File identity

#### Unicode path identity

Setting key: pathNormalizationVersion

Version `0` preserves legacy file identity. Existing settings and Setup URIs which omit this field retain version `0`. New CLI settings and Obsidian manual onboarding use version `1` in Self-hosted LiveSync `1.0.45`. On first manual setup or an unconfigured CLI's initial Fetch, an existing CouchDB or Object Storage declaration takes precedence; an unavailable or unsupported declaration stops setup. P2P Setup URIs carry the selected version; manual P2P setup requires matching settings on every peer. Version `1` uses Unicode NFC when deriving document IDs, so equivalent composed and decomposed paths identify the same file across the CLI and Obsidian. Existing physical file names are retained. CouchDB support was first released in Self-hosted LiveSync `1.0.38`. Object Storage and P2P support for the maintained CLI and Obsidian hosts is included in Self-hosted LiveSync `1.0.45` with Commonlib `0.3.2`. This is a common local database setting, independently of the active transport.

Version `1` requires a coordinated migration: set it on the source client before Rebuild, then set it on each remaining client before Fetch. Changing the setting alone does not migrate existing Metadata. Follow [Migrate to Unicode NFC path identity](recovery.md#migrate-to-unicode-nfc-path-identity) for the complete procedure. Do not resume a version `0` client against the migrated remote.

The selected value stays pending through ordinary settings saves and reloads. It becomes active only when the Rebuild or Fetch operation is successfully reserved; cancellation leaves it pending.

Distinct files or retained Metadata documents which derive the same identity stop reconstruction before either database is reset. When replacing the local database, Rebuild and Fetch exclude logical deletions without unresolved conflicts; a deleted winner with unresolved conflicts still participates in the check. This check uses the host's supported file listing; Obsidian checks the paths exposed by its Vault APIs and cannot detect physical aliases hidden by its index. Resolve the duplicate names or synchronisation scope first; Self-hosted LiveSync does not merge them automatically. Case-insensitive handling also applies the existing letter-case rule.


## 3. Remote Configuration

### 1. Connection settings

Self-hosted LiveSync stores multiple remote connection profiles under **Connection settings** → **Saved connections**. Each profile represents a CouchDB database, an Object Storage connection, or a P2P configuration, and several profiles can be kept in one Vault.

Each profile has an opaque identifier and a presentation name. The name does not need to be unique and is not used to select the profile. The main remote and the P2P remote are selected independently, so code and settings imports must preserve both selections rather than relying on a special identifier such as `default`.

- **➕ Add new connection**: Create a new connection profile by launching the setup dialogue.
- **📥 Import connection**: Paste a connection string (e.g., `sls+https://...`, `sls+s3://...`, `sls+p2p://...`) to import a remote configuration profile.
- **🔧 Configure**: Open the setup dialogue to edit settings for the selected connection profile.
- **✅ Activate**: Select and activate this profile as the current active remote.
- **🗑️ Delete**: Remove this connection profile from the list.

#### Remote Type

Setting key: remoteType

The active connection type. This is automatically projected to the legacy configuration when you activate a connection profile.

### Joined devices

Choose **Review devices** under **Joined devices** to read the device records on the active CouchDB or Object Storage connection. The same **Review devices** action is available from the command palette and version Notices. **Refresh** reads the remote again. This device appears first, including when its record is absent from the remote. Opening or refreshing this dialogue does not create a missing CouchDB database.

The list shows each device ID, recorded platform, plug-in version, app version, and last recorded connection time. Older clients may have incomplete information. These records do not establish whether a device is online. On a locked remote, a device outside the accepted list is shown as **Locked out**.

Before synchronisation starts, and when this dialogue refreshes, Self-hosted LiveSync checks for recorded plug-in versions newer or older than its own. These Notices recommend reviewing and aligning plug-in versions across devices; they are advisory and do not stop synchronisation. The dialogue explains that synchronisation between different versions is generally safe unless the connection is explicitly blocked, but may be less efficient or use more storage. P2P synchronisation may also be unavailable. Unknown development version labels are left unclassified. Automatic checks run at most once per minute when synchronisation starts; they do not poll a continuously running connection.

Choose **Mute version notices** on another device's row to exclude that device from newer- and older-version Notices. Other devices can still trigger a Notice for the same version. The choices are saved only for this Vault on this device and remain in effect after restarting Obsidian. Choose **Unmute version notices** to allow that device's version Notices again. Device review and synchronisation compatibility checks remain available.

Choose **… → Forget device record…** on another device's row to review the removal confirmation. **Forget device record** then removes that device's participation records. It preserves the remote lock state and every other device. It does not delete Vault files or revoke credentials. A device can register again on an unlocked remote; on a locked remote, the existing recovery process applies. The result is checked after saving to CouchDB; if it cannot be confirmed, refresh the list and try again. CouchDB stores these records together in a local document which does not reject simultaneous updates, so changes from other devices can be overwritten. Pausing synchronisation on the other devices avoids that overlap. Object Storage uses conditional updates; if the server cannot support them, the record is retained.

On a CouchDB remote with Coordinated GC enabled, choose **… → Remove from this remote…** for a retired device or one that will stay offline. After confirmation, its next ordinary synchronisation is blocked. Future collections can proceed with the remaining participants. Collection still starts from **Open Coordinated GC** in Maintenance.

Forgetting an enrolled device's record leaves its GC membership in place. Its ID remains visible in **Review devices**, so you can still select **Remove from this remote…** if the device has been retired.

On the returning device, open **Review devices**. Choose **Rejoin this remote…** to synchronise queued edits with the same device ID. This requires the original local database to have applied the current GC generation and the remote to verify the device's previous Device Sync Summary. If the remote is unavailable, refresh and try again when it is reachable. If the generation has advanced or the database or its previous summary still cannot be verified, please save and open a copy of any files or conflict versions kept only on that device before using **Reset Synchronisation on This Device**. See [Choosing the authoritative copy](recovery.md#first-choose-the-authoritative-copy).

New devices join the current GC generation after Fetch finishes and the Vault scan succeeds. The same rule applies when a returning device fetches into a fresh local database. If the scan reports a file error, resolve it and complete Fetch before resuming ordinary synchronisation.

Turn off **Fetch chunks on demand** on each device before fetching from or synchronising with a CouchDB remote that uses Coordinated GC. A local database becomes bound to that remote once it starts applying GC generation 1 or later. To change to another CouchDB remote after that point, please save copies of any files and conflict versions kept only on this device, then use **Reset Synchronisation on This Device** to Fetch into a new local database.

Devices using P2P alongside CouchDB check that they have applied the same GC generation for the same CouchDB remote. If the check stops P2P synchronisation, please synchronise the devices with the configured CouchDB remote first.

### 2. Notification

#### Notify when the estimated remote storage size exceeds on start up

Setting key: notifyThresholdOfRemoteStorageSize

MB (0 to disable). At startup, Self-hosted LiveSync shows a long-lived, clickable notice when this value has not been configured or the estimated remote storage size exceeds it. Select **Review options** to open the detailed, untimed dialogue. Running the remote-size check explicitly opens that dialogue directly.

### 3. Privacy & Encryption

#### End-to-End Encryption

Setting key: encrypt

Enable end-to-end encryption. enabling this is recommend. If you change the passphrase, you need to rebuild databases (You will be informed).

#### Passphrase

Setting key: passphrase

Encrypting passphrase. If you change the passphrase, you need to rebuild databases (You will be informed).

#### Independent ID derivation

Setting keys: `idDerivationVersion`, `idDerivationKey`

This setting saves a separate key for encrypted Chunk IDs and obfuscated Metadata document IDs. New Vault setup selects **Generate a random ID key** by default when E2EE is enabled. Existing Vaults select **Keep current configuration** by default. The radio choices show the available configurations together. A small description under **Keep current configuration** identifies the saved configuration: an existing ID key, or legacy IDs linked to the E2EE passphrase. That choice retains either one; on a new Vault, choosing it explicitly uses legacy IDs. If the configuration is legacy, changing the E2EE passphrase also changes IDs.

To set a key yourself, choose **Set an ID key**. Three further radio choices then appear: **Derive from current E2EE passphrase**, **Enter an ID source**, and **Import an ID recovery code**. The last two choices show a text input. The source input also recognises a tagged recovery code. An empty input keeps an existing key; a first key requires input. An ordinary source is converted to a key when you apply the settings and cannot be shown again. A recovery code imports the saved key directly.

Use **Show current recovery code** to display and copy the saved key on this device. The code starts with `sls-id-v1:` and can be pasted into the manual input on another device without deriving a different key. A Setup URI carries the same saved key under its separate passphrase. If you need to restore the configuration after losing every device, save the recovery code or choose a source you can reproduce before relying on the random default. Keep the code private.

Using the E2EE passphrase as the source keeps IDs stable after later passphrase changes, but it does not separate the original passphrase from guesses based on known IDs. Use a long, unpredictable, separate source when that separation matters. Hashing a weak source does not make it strong.

Changing the E2EE passphrase later does not change the saved ID key, although the existing re-encryption and Rebuild procedure still applies to the encrypted data. While E2EE is off, the saved ID key is retained but is not used; existing legacy ID generation applies until E2EE is enabled again. Devices with different ID keys can synchronise when Path Obfuscation is off, although identical content may produce duplicate Chunks. Enabling, replacing, or disabling the ID key can change document IDs when Path Obfuscation is active. Update participating devices, Rebuild from the authoritative Vault, and Fetch on other devices before resuming ordinary synchronisation. A QR code includes the saved key under the existing QR sharing rules, so keep the QR code private.

#### Path Obfuscation

Setting key: usePathObfuscation

In default, the path of the file is not obfuscated to improve the performance. If you enable this, the path of the file will be obfuscated. This is useful when you want to hide the path of the file.

#### Encrypt internal file Properties

Setting key: encryptInternalMetadata

For CouchDB, this encrypts paths, times, sizes, and Chunk references in the Metadata used by Hidden File Sync and Customisation Sync. It requires E2EE V2 and **Property Encryption**. New Vaults enable the preference by default, but it has no effect until those prerequisites are enabled. Existing Vaults and older Setup URIs and QR codes keep it disabled unless you enable it.

Enabling the preference protects future Metadata writes. Existing Metadata and earlier revisions can remain readable in the remote database. If you want to protect existing Metadata too, prepare the authoritative data, update every device to a compatible version, and manually Rebuild the remote database. LiveSync does not gather data or start a Rebuild when you change this preference. The action to enable it without rebuilding explicitly reminds you to update every other synchronising device first, including devices currently running LiveSync. Plaintext and encrypted Metadata can coexist during the transition. Document IDs, revision information, document counts, and ciphertext lengths remain visible.

#### Accept unencrypted content

Setting key: `acceptUnencryptedContent`

This preference is disabled by default. With End-to-End Encryption enabled, it allows us to receive plaintext content written by third-party tools which do not use the E2EE passphrase. It affects receipt only; content sent by this plug-in remains encrypted. Anyone with write access to the CouchDB database can inject plaintext.

The setting is included in exported settings Markdown, Setup URIs, and QR codes. Its saved value is retained while E2EE is off, but has no effect then. With E2EE enabled and this preference on, the E2EE Configuration summary reports its status and effect. Changing only this preference applies it to the active CouchDB connection without a Fetch or Rebuild. Other encryption changes keep their existing application requirements.

#### Encryption Algorithm

Setting key: E2EEAlgorithm

The encryption algorithm version used for end-to-end encryption.

- `v2` (V2: AES-256-GCM With HKDF): Recommended and default version.
- `forceV1` or `""` (V1: Legacy): Older legacy encryption. Only use this if you have an existing vault encrypted in the legacy format.

#### Use dynamic iteration count (legacy V1 compatibility)

Setting key: useDynamicIterationCount

This setting applies only to legacy V1 encryption data. Keep the saved value when opening an existing V1 database. New Vaults use E2EE V2 and do not use this setting.

---

**now writing from here onwards, sorry**

---

### 4. Fetch settings

#### Fetch config from remote server

Fetch necessary settings from already configured remote server.

### 5. Minio,S3,R2

These settings are configured within the S3/MinIO/R2 Setup dialogue when adding (`➕`) or editing (`🔧`) an Object Storage connection profile.

#### Endpoint URL

Setting key: endpoint

The URL of the remote storage endpoint.
Note: Only Secure (HTTPS) connections can be used on Obsidian Mobile.

#### Access Key

Setting key: accessKey

The Access Key ID used for authentication.

#### Secret Key

Setting key: secretKey

The Secret Access Key used for authentication.

#### Region

Setting key: region

The storage region (e.g., `us-east-1`, or `auto` for Cloudflare R2).

#### Bucket Name

Setting key: bucket

The name of the bucket to store synchronised files.

#### Use Custom HTTP Handler

Setting key: useCustomRequestHandler

This option is labeled **Use internal API** in the setup dialogue. Enable this if your Object Storage does not support CORS. It uses Obsidian's internal API to communicate with the S3 server, which is not compliant with web standards but can bypass CORS restrictions. Note that this might break in future Obsidian versions.

#### File prefix on the bucket

Setting key: bucketPrefix

This option is labeled **Folder Prefix** in the setup dialogue. Effectively a directory. Should end with `/`. e.g., `vault-name/`. Leave blank to store data at the root of the bucket.

#### Enable forcePathStyle

Setting key: forcePathStyle

This option is labeled **Use Path-Style Access** in the setup dialogue. If enabled, the forcePathStyle option will be used for bucket operations.

#### Custom Headers

Setting key: bucketCustomHeaders

Custom HTTP headers to include in every request sent to the Object Storage bucket. Specify them in the format `Header-Name: Value`, with each header on a new line.

#### Test Connection

#### Apply Settings

### 6. CouchDB

These settings are configured within the CouchDB Setup dialogue when adding (`➕`) or editing (`🔧`) a CouchDB connection profile.

#### Server URI

Setting key: couchDB_URI

The URI of the CouchDB server.
Only secure HTTPS connections can be used on Obsidian Mobile. The setup dialogue accepts a complete HTTP or HTTPS URL and normalises it when the settings are applied.

#### Username

Setting key: couchDB_USER

The username used to authenticate with CouchDB.

#### Password

Setting key: couchDB_PASSWORD

The password used to authenticate with CouchDB.

#### Database Name

Setting key: couchDB_DBNAME

The name of the database. It must not be empty. CouchDB validates the name when the connection is attempted; the setup dialogue does not apply a narrower client-side naming rule.

#### Use Request API to avoid inevitable CORS problem

Setting key: useRequestAPI

This option is labelled **Use Internal API** in the setup dialogue. If enabled, Obsidian's internal request API is used to bypass CORS restrictions. It sends the configured credentials to the CouchDB server through an Obsidian-owned API, so use it only with a server you trust. Configure CouchDB CORS correctly where possible; this compatibility workaround may change in future Obsidian versions.

#### Custom Headers

Setting key: couchDB_CustomHeaders

Custom HTTP headers to include in every request sent to the CouchDB server. Specify them in the format `Header-Name: Value`, with each header on a new line.

#### Use JWT Authentication

Setting key: useJWT

Enable JSON Web Token (JWT) authentication for CouchDB. This is an experimental feature and has not been thoroughly verified.

#### JWT Algorithm

Setting key: jwtAlgorithm

The algorithm used to sign the JWT. Supported algorithms: `HS256`, `HS512`, `ES256`, `ES512`.

#### JWT Expiration Duration (minutes)

Setting key: jwtExpDuration

Token expiration duration in minutes. Set to 0 to disable expiration.

#### JWT Key

Setting key: jwtKey

The secret key (for HS256/HS512) or the PKCS#8 PEM-formatted private key (for ES256/ES512) used to sign the JWT.

#### JWT Key ID (kid)

Setting key: jwtKid

The Key ID (`kid`) header parameter included in the JWT.

#### JWT Subject (sub)

Setting key: jwtSub

The subject (`sub`) claim of the JWT, which should match your CouchDB username.

#### Connection and save actions

The action depends on why the dialogue was opened:

- Onboarding for the first device uses **Create or connect to database and continue**. It may create the database when it does not exist and the supplied account has permission.
- Onboarding for an additional device uses **Connect to existing database and continue**. It does not create a missing database.
- Adding or editing a saved remote profile uses **Test connection and save**. It does not create a missing database.
- Settings mode also offers **Save without connecting**. The existing profile is updated, but automatic synchronisation may fail until the connection is corrected.

Onboarding requires a successful connection. It does not expose an unverified continuation action.

#### Check server requirements

This optional check reads the CouchDB server configuration through Obsidian's internal request API and sends the configured credentials to that server. Administrator access may be required. The initial check is read-only. Each offered fix names the exact CouchDB setting and proposed value, and requires separate confirmation before making that change.

#### Apply Settings

### 7. Peer-to-Peer (P2P) Synchronisation

#### Enable P2P Synchronisation

Setting key: P2P_Enabled

Enable direct peer-to-peer synchronisation via WebRTC.

#### Signalling relay URLs

Setting key: P2P_relays

The Nostr-compatible WebSocket relay URL or URLs used for peer discovery and WebRTC connection negotiation. Multiple URLs can be separated by commas. A signalling relay does not store or transfer Vault contents. See [How peer-to-peer synchronisation works](p2p.md).

The P2P Setup connection test does not interrupt an active P2P room. When the
active relay set already covers the requested URLs, the test observes that
active signalling transport. If the test would add a relay while P2P is
active, it asks you to use the active relay settings or disconnect P2P first.
When P2P is idle, the test opens and disposes a short-lived signalling trial.
This check does not prove peer discovery, room credentials against another
device, or a TURN or WebRTC data path.

#### Group ID

Setting key: P2P_roomID

The room ID or Group ID used to identify your group of synchronising devices. All devices you wish to synchronise must use the same Group ID. You can enter any custom string or generate a random Group ID.

#### Passphrase

Setting key: P2P_passphrase

The password or passphrase used to authenticate and encrypt P2P communication. All devices must use the same passphrase.

#### Device Peer ID

Setting key: P2P_DevicePeerName

The peer name or identifier of this device in the P2P network. This should be unique within your group of devices.

#### Automatically start P2P connection on launch

Setting key: P2P_AutoStart

This option is labeled **Auto Start P2P Connection** in the setup dialogue. If enabled, the P2P connection will start automatically when the plug-in launches.

#### Connect and disconnect

Closing a P2P connection leaves the LiveSync P2P room, stops its replication service, closes the signalling relay sockets, and pauses their automatic reconnection. An idle WebRTC connection may remain temporarily under the transport's ownership so that it can be reused, but it cannot carry traffic for the room which has been left. Connecting again resumes relay reconnection and joins a new LiveSync room.

#### Announce changes automatically after connecting

Setting key: P2P_AutoBroadcast

When enabled, this device notifies connected peers after a local change. The notification contains no Vault data. A receiving peer fetches the change only when it follows this device.

#### TURN configuration

Setting key: P2P_managedType

Select **Manual** for the existing TURN server fields, or **Managed (Cloudflare)** for a
TURN Key ID and TURN Key API Token. The API token is persisted with the profile
and included in Setup URI and QR code sharing. Issued temporary credentials are
kept in memory only. Reports redact the provider settings. See
[TURN credentials](p2p.md#turn-credentials) for sharing, expiry, and reconnect
behaviour.

#### TURN Key ID and TURN Key API Token

Setting keys: P2P_managedId, P2P_managedToken

These fields appear when **Managed (Cloudflare)** is selected. Enter the TURN key's ID and
its dedicated API token. The token field is masked. No account ID, custom
endpoint, or renewal interval is required.

#### TURN Server URLs (comma-separated)

Setting key: P2P_turnServers

A comma-separated list of TURN server URLs. TURN is an optional fallback which relays encrypted WebRTC traffic when strict NAT or firewall rules prevent a direct peer connection. It is distinct from the required signalling relay. In most environments, this field can remain blank.

#### TURN Username

Setting key: P2P_turnUsername

The username for authentication with the TURN server.

#### TURN Credential

Setting key: P2P_turnCredential

The password or credential for authentication with the TURN server.

#### P2P message size

Setting key: P2P_maxWirePayloadBytes

This profile setting limits each outgoing Commonlib RPC message before Trystero applies its own framing. It is not a Vault Chunk size, an IP MTU, or an SCTP fragment size. The available presets are **Standard** (15,360 bytes), **Reduced** (2,048 bytes), **Conservative** (1,024 bytes), and **Maximum compatibility** (800 bytes). Smaller values trade throughput for compatibility on paths which appear to drop larger WebRTC messages.

The sender controls the size of its outgoing messages. Select the same conservative preset on every device which may send across the constrained path. Existing profiles without this key use **Standard**. P2P connection strings and encrypted Setup URIs retain the selected preset.

#### Connection path

Setting key: P2P_connectionPath

**Automatic** lets WebRTC select a viable direct or TURN-relayed path and is the default. **TURN relay only** forces `iceTransportPolicy: 'relay'` and is available when the profile contains a valid manual TURN URL or a configured TURN credential source. Removing the manual TURN configuration while relay-only mode is selected restores **Automatic** and displays a Notice. A selected credential source which cannot supply credentials prevents the connection from opening; it does not change the connection path.

This choice belongs to the P2P profile and is retained in P2P connection strings and encrypted Setup URIs. Separate profiles may use the same Group ID and credentials with different compatibility choices; only the selected P2P profile is active.

## 4. Sync Settings

### 1. Synchronisation Preset

#### Presets

Setting key: preset
Apply preset configuration

### 2. Synchronisation Method

#### Sync Mode

Setting key: syncMode

The trigger mechanism for synchronisation.

- **LiveSync** (`LIVESYNC`): Real-time, continuous, bidirectional synchronisation.
  Note: This requires a CouchDB or WebRTC P2P remote server. It is not supported for S3-compatible Object Storage.
- **Periodic Sync** (`PERIODIC`): Synchronisation is performed at regular intervals specified by the **Periodic Sync interval** setting.
- **On Events** (`ONEVENTS`): Synchronisation is triggered by specific events (such as save, file open, or startup) configured via the toggles below.

#### Periodic Sync interval

Setting key: periodicReplicationInterval
Interval (sec)

#### Minimum interval for syncing

Setting key: syncMinimumInterval

The minimum interval for automatic synchronisation on event.

#### Sync on Save

Setting key: syncOnSave
Starts synchronisation when a file is saved.

#### Sync on Editor Save

Setting key: syncOnEditorSave
When you save a file in the editor, start a sync automatically

#### Sync on File Open

Setting key: syncOnFileOpen
Forces the file to be synced when opened.

#### Sync on Startup

Setting key: syncOnStart
Automatically Sync all files when opening Obsidian.

#### Sync after merging file

Setting key: syncAfterMerge
Sync automatically after merging files

#### Keep replication active in the background

Setting key: keepReplicationActiveInBackground
Desktop only; uses more battery and network. This setting applies to continuous and periodic replication.

#### Allow sleep during synchronisation

Setting key: allowSleepDuringSynchronisation

Allow the operating system to sleep while finite synchronisation operations are in progress. This option applies on every platform and is disabled by default. When it is disabled, finite operations request best-effort screen-awake protection.

#### Allow sleep during synchronisation on the desktop

Setting key: allowSleepDuringSynchronisationOnDesktop

Desktop only. Allow the operating system to sleep during finite synchronisation operations even when the general option is disabled. This option is enabled by default, so periodic or event-driven synchronisation does not repeatedly prevent automatic desktop sleep. Disable it to retain best-effort screen-awake protection on desktop.

Setup URIs preserve both sleep preferences. Older Setup URIs which do not contain them use the defaults described above. The preferences cover finite remote operations, including one-shot replication, P2P peer discovery and selection, rebuilds, fetches, remote chunk fetching, and applying downloaded documents to the Vault. They do not control whether continuous replication remains active while Obsidian is hidden, and allowing sleep does not force the operating system to suspend the device.

### 3. Update thinning

#### Batch database update

Setting key: batchSave

Combine repeated local file updates before saving them to the local database in modes other than LiveSync mode. This reduces intermediate database revisions and delays their availability to other devices.

#### Batch database updates in LiveSync mode

Setting key: batchSaveInLiveSync

Apply the same bounded delay in LiveSync mode. This separate choice is disabled by default for both existing settings and new Vaults. An older configuration containing `liveSync: true` and `batchSave: true` does not enable it. The settings interface shows the choice for the current mode, and switching modes preserves both choices. Older clients continue to ignore batching in LiveSync mode.

Both choices share the delays below. Manual synchronisation, deletion, or renaming can end a batch early. Batching reduces intermediate updates; it does not identify when a template has finished or prevent genuine concurrent edits on different devices.

#### Minimum delay for batch database updating

Setting key: batchSaveMinimumDelay

Seconds of quiet after the latest eligible edit before saving to the local database, subject to the maximum delay below.

#### Maximum delay for batch database updating

Setting key: batchSaveMaximumDelay

Maximum intentional delay in seconds from the first pending update to a file. Later edits do not restart this limit, and waiting for a processing slot does not add another batch delay. This limit makes the work eligible to run; it does not guarantee database completion or receipt by another device within that time.

### 4. Deletion Propagation (Advanced)

#### Legacy trash setting

Setting key: trashInsteadDelete
This key remains accepted for settings imports, Setup URIs, and compatibility with earlier versions, but it is no longer shown in the settings interface. Remote file deletion follows the user's Obsidian deletion preferences through the `FileManager.trashFile` API, regardless of this legacy value.

#### Keep empty folder

Setting key: doNotDeleteFolder
Should we keep folders that do not have any files inside?

### 5. Conflict resolution (Advanced)

Conflict resolution preserves unknown local content and automatically merges only when the available revision history supplies a safe shared base. See [Conflict resolution and revision provenance](specs_conflict_resolution.md) for the revision-tree rules, stale and concurrent resolutions, binary-file limitation, and the device-local provenance used while a conflict remains unresolved.

#### (BETA) Always overwrite with a newer file

Setting key: resolveConflictsByNewerFile
Testing only. Resolve file conflicts by selecting the copy with the newer modification time. This can overwrite modified files and cannot establish which revision reflects the user's intent.

A conflict between two filename spellings requires a choice in the dialogue, even when their contents match.

#### Delay conflict resolution of inactive files

Setting key: checkConflictOnlyOnOpen
Should we only check for conflicts when a file is opened?

#### Delay merge conflict prompt for inactive files.

Setting key: showMergeDialogOnlyOnActive
Should we prompt you about conflicting files when a file is opened?

### 6. Sync settings via markdown (Advanced)

#### Filename

Setting key: settingSyncFile
Save settings to a markdown file. You will be notified when new settings arrive. You can set different files by the platform.

#### Write credentials in the file

Setting key: writeCredentialsForSettingSync
(Not recommended) If set, credentials will be stored in the file.

When this setting is disabled, the file omits Object Storage keys, authentication headers, other credentials, all connection profiles, and their active selections. Importing it retains the receiving device's local credentials and profiles. When enabled, the file includes credentials and complete connection profiles. For manual sharing, use the settings screen's plain-text export or an encrypted Setup URI.

#### Notify all setting files

Setting key: notifyAllSettingSyncFile

### 7. Hidden Files (Advanced)

See the [Hidden File Sync guide](./tips/hidden-file-sync.md) before enabling this feature. Rebuild and Fetch setup operations deliberately leave optional features disabled; establish ordinary note synchronisation first, then initialise Hidden File Sync independently on each device.

#### Enable Hidden files sync

Setting key: syncInternalFiles
Enable the synchronisation of hidden files and folders (e.g. settings files, templates, snippets, and themes under `.obsidian`).

#### Scan for hidden files before replication

Setting key: syncInternalFilesBeforeReplication

#### Scan hidden files periodically

Setting key: syncInternalFilesInterval
Seconds, 0 to disable

#### Suppress notification of hidden files change

Setting key: suppressNotifyHiddenFilesChange

If enabled, the notification of hidden files change will be suppressed.

## 5. Selector (Advanced)

### 1. Normal Files

#### Reserved `file:` path prefix

Self-hosted LiveSync excludes paths that begin with `file:`, regardless of case, when collecting local changes and applying database changes to the Vault. This covers Windows paths such as `file:C:/notes.md` that Obsidian supplies for external files, as well as Vault-relative names such as `file:notes.md`. A colon elsewhere in a path remains subject to the usual filename rules for each device.

Previously stored `file:` records remain in the database and may still be transferred by database replication.

#### Synchronising files

Setting key: syncOnlyRegEx
(RegExp) Limit eligible normal files to matching paths. Leave empty to apply no inclusion pattern. Hidden File Sync uses its own target patterns.

#### Non-Synchronising files

Setting key: syncIgnoreRegEx
(RegExp) Skip changes to matching normal and hidden files, locally and remotely.

#### Maximum file size

Setting key: syncMaxSizeInMB
(MB) If this is set, changes to local and remote files that are larger than this will be skipped. If the file becomes smaller again, a newer one will be used.

#### (Beta) Use ignore files

Setting key: useIgnoreFiles
When enabled, the local ignore files filter both local and remote changes. Hidden File Sync also checks these rules when deciding which files to synchronise.

#### Ignore files

Setting key: ignoreFiles
Enter a comma-separated list of filenames such as `.gitignore, .obsidianignore`. LiveSync looks for these files from the Vault root down to the folder containing the target file. Every configured file uses [Git's `.gitignore` pattern format](https://git-scm.com/docs/gitignore). If you share a `.dockerignore` file with Docker, keep the Docker rules there and put the synchronisation rules in a separate Git-formatted file.

A rule from a deeper folder takes priority over one from a parent folder. When several configured filenames apply at the same folder, the first filename in the setting takes priority. Within one file, the last matching line takes effect. ASCII letters match without case distinction. As in Git, a pattern cannot re-include a file when a parent folder is excluded.

Review patterns written for other glob formats when switching to Git syntax:

- `notes/{1..3}.md` matches literal braces in Git syntax. Replace it with `notes/[1-3].md` to keep `notes/1.md` through `notes/3.md` excluded.
- `*.log` matches files at any depth. Use `/*.log` to match only files in the Vault root.
- `build/*` followed by `!build/keep.md` excludes the contents of `build` while retaining that file. An exclusion for `build/` also excludes the exception file.

The **Non-Synchronising files** setting (`syncIgnoreRegEx`) remains a separate regular-expression selector.

When a saved setting changes whether a normal file can be reflected, LiveSync re-evaluates the normal-file metadata already held in the local database. This covers selector expressions, ignore-file settings, maximum-size and modification-time limits, and file-name case handling. A remote revision which was received and checkpointed while excluded can therefore be reflected after the criteria are broadened, without rewinding the remote checkpoint. Narrowing the criteria does not delete files which have already been reflected.

### 2. Hidden Files (Advanced)

#### Ignore patterns

Enter regular expressions to exclude paths from Hidden File Sync. When **Use ignore files** is enabled, matching [ignore-file rules](#ignore-files) can also exclude hidden files.

#### Add default patterns

## 6. Customisation sync (Advanced)

Customisation Sync is a supported, advanced opt-in feature. Its current per-file implementation is covered by a two-Vault real-Obsidian workflow for snippets, configuration files, and plug-in files. Hidden File Sync is a separate feature with different setup, selection, and conflict behaviour; do not use both features to manage the same files.

For safety, individual file comparison is disabled within a theme, a plug-in's main files, and its other files. Picking `main.js` on its own could leave the plug-in with a `manifest.json` from a different version. CSS snippets, individual JSON configuration files, and a plug-in's `data.json` can still be compared separately.

To apply a set, select the source device and choose **✓** on its row. Customisation Sync writes each file saved in that set to the local Vault. While a set is being applied, further requests for the same set are skipped. Files found only on the receiving device, such as a plug-in's `styles.css`, stay in place.

When both Customisation Sync and Hidden File Sync are enabled, **Selective** (including the default state for items without an explicit mode) and **Flagged Selective** stay under Customisation Sync and are not automatically modified by Hidden File Sync, while **Ignore** excludes the item from both features. Disabling Customisation Sync pauses those saved modes and returns matching hidden files to Hidden File Sync's own selectors.

**Automatic** delegates an item's files to Hidden File Sync, where they remain subject to Hidden File Sync's target and ignore patterns (a Notice is shown when choosing Automatic if any files in the item are excluded by those patterns). Enable and initialise Hidden File Sync in **Sync Settings** on this device first, after reviewing its [target and ignore patterns](./tips/hidden-file-sync.md#review-the-file-selection). Choosing Automatic while Hidden File Sync is disabled displays a Notice and leaves the current mode unchanged. Existing Automatic assignments, including those imported from another device, remain saved while Hidden File Sync is disabled.

### 1. Customisation Sync

#### Device name

Setting key: deviceAndVaultName
Unique name between all synchronised devices. To edit this setting, please disable customisation sync once.

#### Per-file-saved customisation sync

Setting key: usePluginSyncV2
If enabled, per-file efficient customisation sync will be used. We need a small migration when enabling this. And all devices should be updated to v0.23.18. Once we enable this, we lose compatibility with old versions.

#### Enable customisation sync

Setting key: usePluginSync

#### Scan customisation automatically

Setting key: autoSweepPlugins
Scan customisation before replicating.

#### Scan customisation periodically

Setting key: autoSweepPluginsPeriodic
Scan customisation every 1 minute.

#### Notify customised

Setting key: notifyPluginOrSettingUpdated
Notify when another device has newly customised.

#### Open

Open the dialogue

#### Known limitations

- Customisation item names or filenames containing `%` (such as CSS snippets, themes, or plug-in files with `%` in their name) are not fully supported by Customisation Sync, because `%` is used internally as a delimiter in per-file (V2) document keys. Avoid `%` in customisation filenames when managing them with Customisation Sync or combining it with Hidden File Sync.

## 7. Hatch

### 1. Reporting Tools

This panel groups the five actions that collect reports or inspect database state. These actions provide diagnostic information; they do not repair or reset the database.

#### Prepare a report to inform an issue

Select **Copy Report to clipboard** to collect diagnostic information and recent logs for a support report. Review the report before sharing it because it can contain sensitive information.

#### Copy database information for a file

Select a file to copy its local database information. The command **Copy database information for the active file** performs the same inspection for the file open in the editor.

The report includes the Vault-relative path, document and chunk identifiers, local database revisions, conflicts, and local chunk availability. It does not query the remote or include file contents. Paths and identifiers can still be private metadata, so review the report before sharing it.

#### Find a file from a report pseudonym

Paste a path pseudonym from a diagnostic report, then select **Find file**. The lookup checks the current Vault and local normal-file Metadata only; it does not contact the remote database. It returns every matching local candidate, and shows each candidate's real Vault path and document ID only in this local dialogue. Multiple local document IDs for one path remain separate candidates. The follow-up for a Vault-only candidate marks Metadata as not inspected, because no local document was selected. No match can mean that the file was renamed or deleted, or that the matching Metadata exists only remotely.

For a selected candidate, open an existing Vault file or prepare a shareable local report using the original report's pseudonym salt and the exact selected document ID. The report includes current, conflict, and history status, Chunk availability, merge bases, and Vault size facts; it does not include file contents or credentials. Its history status listing does not scan every historical body.

Path pseudonyms use the report's public eight-character salt. Someone with the report can test a guessed path against a pseudonym. The same salt reproduces path and identifier pseudonyms in a targeted follow-up; older ordinal pseudonyms cannot be looked up with this tool.

#### Inspect database integrity

Select **Inspect** to choose original names or temporary pseudonyms and inspect normal-file Metadata and current conflicts. **Include remote database** is selected by default; clear it to inspect only the local database and Vault. This choice applies to the current run only, and the report marks remote coverage as not checked when excluded. The command **Inspect database integrity** opens the same dialogue. The inspection is read-only; its findings do not authorise deletion or perform repairs. See [Collect a report](troubleshooting.md#collect-a-report) for coverage, report formats, privacy, and cancellation, and the [compact Markdown reading guide](troubleshooting.md#read-the-compact-markdown-integrity-report) for interpreting its state and review index.

#### Analyse database usage

Select **Analyse** to choose a name policy and report local revision and Chunk usage. The command **Analyse Database Usage (advanced)** opens the same dialogue when [advanced features](#enable-advanced-features) are enabled. Complete runs offer TSV and JSON; incomplete runs retain their status and reasons in JSON. Existing on-demand Chunk fetching stays unchanged. See [Collect a report](troubleshooting.md#collect-a-report) for accounting limits and export instructions.

### 2. Checks and Recovery

This panel groups checks that may lead to changes to settings or database contents.

#### Setting Doctor

Run Setting Doctor to check for configuration mismatches or suboptimal settings. Applying its recommendations can change settings or request a database rebuild, so review the recommendations before proceeding.

#### Scan for broken files

Scan for files which are not stored correctly in the database. The scan can offer repair actions that change database contents; review each proposed action before confirming it.

### 3. TroubleShooting

This panel keeps the remote storage notification check and file logging controls separate from report collection and recovery checks.

#### Reset notification threshold and check the remote database usage

Reset the remote storage size threshold and check the remote storage size again. This changes the saved notification threshold.

#### Write logs into the file

Setting key: writeLogToTheFile
Warning! This will have a serious impact on performance. And the logs will not be synchronised under the default name. Please be careful with logs; they often contain your confidential information.

### 4. Scram Switches

Emergency controls to suspend synchronisation processes in order to prevent database corruption. If a critical mismatch or sync error occurs, the plug-in may automatically enter a Scram state and suspend operations.

#### Suspend file watching

Setting key: suspendFileWatching

Stop watching for local file changes.

#### Suspend database reflecting

Setting key: suspendParseReplicationResult

Stop reflecting database changes to storage files.

### 5. Recovery and Repair

#### Recreate chunks for current Vault files

Recreate chunks from files currently present in the Vault. This can repair missing chunks for those exact current contents after they have been confirmed as authoritative. It cannot reconstruct unavailable historical or conflict content.

#### Inspect conflicts and file/database differences

Compare each Vault file with every current leaf revision in the local database. Each winner and conflict revision is shown separately with its exact revision identifier, local chunk availability, and relationship to the current Vault file. Unavailable shared ancestors are reported separately because they prevent conservative three-way merging but are not current leaves which can be discarded.

Select **Begin inspection** to run the inspection. Each reported file and current leaf revision has a wrench menu for read-only comparison, applying an exact database revision to the Vault, recording an exact byte match, correcting an incorrect recorded file size, preserving the Vault file as a child of a selected branch, retrying chunk retrieval, or explicitly discarding a branch. Size correction is available when a readable revision exactly matches the Vault with no conflicts; it preserves the content and file timestamps and rechecks the selected revision before writing. Destructive actions require confirmation. Follow [Recover a conflicted or mismatched file](recovery.md#recover-a-conflicted-or-mismatched-file) before changing revision history.

The same inspection also reports local Metadata whose stored document ID does not agree with its recorded path. A stale entry does not suppress ordinary inspection when consistently addressed Metadata can still be resolved for that logical path; otherwise, the unresolved path is excluded from ordinary file-repair actions. When the current winner has no conflict leaves and has an unambiguous target, its wrench menu offers a separately confirmed, one-entry repair. The target is derived from the current local file-name case and path obfuscation settings, then written and verified before the obsolete ID is removed. Ambiguous, conflicted, deleted, excluded, or otherwise unsafe entries remain read-only. This action does not rename Vault files or folders. Follow [Repair a Metadata document ID mismatch](recovery.md#repair-a-metadata-document-id-mismatch) for the complete backup, repair, propagation, and verification procedure. For widespread naming differences across devices, use that guide to choose an authoritative Vault, correct its storage names while Obsidian is closed, rebuild the central remote, and reset the other devices.

#### Review files which could not be reflected

Select **Review files** to inspect Vault files whose received Metadata could not be reflected after synchronisation. The dialogue lists each retained target with its state (**Waiting** or **Needs review**) and reason, and offers **Retry this file** once the underlying condition is resolved. Follow [Review files which could not be reflected](recovery.md#review-files-which-could-not-be-reflected) for when automatic retry applies and when Obsidian must be restarted.

#### Resolve All conflicted files by the newer one

After confirmation, resolve every conflict by modification time. This logically deletes every version except the newest one. It is a destructive policy choice and cannot recover content which is already unavailable.

#### Check and convert non-path-obfuscated files

### 6. Reset

#### Back to non-configured

#### Delete all customisation sync data

## 8. Advanced (Advanced)

### 1. Memory cache

#### Memory cache size (by total items)

Setting key: hashCacheMaxCount

#### Memory cache size (by total characters)

Setting key: hashCacheMaxAmount
(Mega chars)

### 2. Local Database Tweak

#### Enhance chunk size

Setting key: customChunkSize

New setup uses 0 for every remote type. With V3 Rabin–Karp, this gives binary
Chunks a 100 KiB maximum, a 25 KiB minimum, and an approximate 25 KiB candidate
gap. The candidate gap is not the mean Chunk length. Text below 4 MiB retains
adaptive smaller boundaries; large text uses the binary thresholds with
UTF-8-safe cuts.

Larger values can reduce document counts for mostly immutable binary files,
but can increase the new content stored after an edit. Existing explicit and
agreed values are retained. Updating the plug-in does not re-chunk the Vault;
editing, forced writes, Chunk recreation, or a full Rebuild can create new
boundaries while existing content remains readable.

#### Chunk Splitter

Setting key: chunkSplitterVersion

Select the chunk splitter version; V3 is the most efficient. If you experience issues, please choose Default or Legacy.

#### Use splitting-limit-capped chunk splitter

Setting key: enableChunkSplitterV2
If enabled, chunks will be split into no more than 100 items. However, dedupe is slightly weaker.

#### Use Segmented-splitter

Setting key: useSegmenter
If this enabled, chunks will be split into semantically meaningful segments. Not all platforms support this feature.

#### Strict content check on startup

Setting key: strictContentCheckOnStartup

When enabled, ordinary start-up compares file content with the local database even when the file's exact modification time and size match. When disabled (the default), this comparison can be skipped only when the modification time, size, and recorded device-local provenance match a conflict-free current revision, and no file processing is pending. An edit made outside the normal file-event path which preserves its exact modification time and size can therefore go undetected by ordinary start-up. Manual scans and explicit Fetch or Rebuild operations keep strict content checking.

### 3. Transfer Tweak

#### Fetch chunks on demand

Setting key: readChunksOnline
If enabled, this plug-in obtains missing Chunks when they are needed instead
of including all Chunks in ordinary pull replication. New setup retains the
same Chunk-size recommendation of 0. This setting does not re-chunk content
already stored by another device.

#### Batch size of on-demand fetching

Setting key: concurrencyOfReadChunksOnline

#### The delay for consecutive on-demand fetches

Setting key: minimumIntervalOfReadChunksOnline

#### Maximum request size for manually resending chunks

Setting key: sendChunksBulkMaxSize

Limit the maximum size of chunks sent in one request by the explicit **Resend all chunks** maintenance operation (MB). Ordinary and initial replication do not use this setting.

## 9. Power users (Power User)

### 1. Remote Database Tweak

#### Incubate Chunks in Document (sunset compatibility)

Setting key: useEden
This setting is no longer offered for new configuration. Existing saved values remain accepted so that established databases can be opened and migrated without silently changing their structure.

#### Maximum Incubating Chunks

Setting key: maxChunksInEden
The maximum number of chunks that can be incubated within the document. Chunks exceeding this number will immediately graduate to independent chunks.

#### Maximum Incubating Chunk Size

Setting key: maxTotalLengthInEden
The maximum total size of chunks that can be incubated within the document. Chunks exceeding this size will immediately graduate to independent chunks.

#### Maximum Incubation Period

Setting key: maxAgeInEden
The maximum duration for which chunks can be incubated within the document. Chunks exceeding this period will graduate to independent chunks.

#### Data Compression (advanced opt-in)

Setting key: enableCompression

Data Compression applies fflate level 8 to each chunk before E2EE. A chunk is left uncompressed when compression would not make it smaller, and readers continue to accept both representations. Changing the setting does not require a rebuild for compatibility; existing and new representations can coexist.

The setting remains disabled by default because the measured storage and transfer benefit comes with workload-dependent processing and memory costs. See the [Data Compression specification](specs_data_compression.md) for the contract, evidence, execution model, and reproduction command.

### 2. CouchDB Connection Tweak

#### Batch size

Setting key: batch_size
Number of changes in an ordinary CouchDB replication batch. The schema default
is 25, and the minimum is 2. Changing this value alone preserves the
replication checkpoint. Larger counts can reduce round trips, but do not bound
the final request size or memory use.

#### Batch limit

Setting key: batches_limit
Number of changes batches which PouchDB can read ahead. The schema default is
25, and the minimum is 2. This does not create parallel body transfers;
PouchDB processes one current replication batch at a time. It does not control
the separate P2P or Object Storage transfer units.

#### Use timeouts instead of heartbeats

Setting key: useTimeouts
If this option is enabled, PouchDB will hold the connection open for 60 seconds, and if no change arrives in that time, close and reopen the socket, instead of holding it open indefinitely. Useful when a proxy limits request duration but can increase resource usage.

#### Use headers only for HTTP cache control (compatibility)

Setting key: useCouchDBCacheControlHeadersOnly

Remove the query parameter used to invalidate cached responses (the same URL behaviour as in 1.0.44 and earlier).

Disabled by default. Encrypted CouchDB reads normally use a cache query parameter derived from the plug-in startup time and current Security Seed, and revalidate cached responses. This separates responses from before a remote Rebuild even when document revisions remain unchanged.

Enable this only if your server or proxy rejects that additional query parameter. Requests then retain their original URLs and use `no-store` with revalidation headers. Some native caches can still reuse older encrypted responses in this mode, so decryption failures after a remote Rebuild may recur. Seed refresh before replication remains active in both modes. Changing this setting does not require a database rebuild.

### 3. Configuration Encryption

#### Encrypting sensitive configuration items

Setting key: configPassphraseStore

Choose how the passphrase for sensitive configuration items is provided. **Default** uses the existing default key. **Use a custom passphrase** uses the value of `configPassphrase` and saves that key on this device. **Ask an passphrase at every launch** requests a masked passphrase at start-up and caches a successfully entered key in memory for that launch.

Apply this setting and its passphrase together. Applying them re-encrypts the saved sensitive values with the selected passphrase and changes how LiveSync obtains that passphrase in one operation. If Apply fails, the edited values stay available for another attempt. Re-encryption preserves the plaintext values: it does not change the E2EE passphrase, the ID key, or Vault contents.

#### Passphrase of sensitive configuration items

Setting key: configPassphrase
This passphrase is not copied to another device. With **Use a custom passphrase**, the selected mode is stored in the configuration but the key remains on this device. If protected settings need to be decrypted and another device does not have the key, LiveSync asks for the passphrase during start-up. After the protected settings validate it, the key is saved on that device.

### 4. Developer

#### Enable Developers' Debug Tools.

Setting key: enableDebugTools
Requires restart of Obsidian

## 10. Patches (Edge Case)

### 1. Compatibility (Metadata)

#### Do not keep metadata of deleted files.

Setting key: deleteMetadataOfDeletedFiles

For an unconflicted file, disabling this setting records a logical deletion in the Metadata document; enabling it removes that document through a PouchDB tombstone instead. Both behaviours propagate file deletions and the source side of a rename. Before removing a Vault file, LiveSync revalidates the current winning revision; if this final check observes a concurrent restoration, it keeps the restored file. This setting changes how the deletion is represented; file content remains stored separately in Chunks. Deletion during an unresolved conflict follows the separate [displayed-branch rules](specs_conflict_resolution.md#operations-while-a-conflict-exists).

#### Delete old metadata of deleted files on start-up

Setting key: automaticallyDeleteMetadataOfDeletedFiles
(Days passed, 0 to disable automatic-deletion)

### 2. Compatibility (Conflict Behaviour)

#### Always prompt merge conflicts

Setting key: disableMarkdownAutoMerge
Should we prompt you for every single merge, even if we can safely merge automatcially?

#### Apply Latest Change if Conflicting

Setting key: writeDocumentsIfConflicted
Enable this option to automatically apply the most recent change to documents even when it conflicts

### 3. Compatibility (Database structure)

#### (Obsolete) Use an old adapter for compatibility (obsolete)

Setting key: useIndexedDBAdapter
Before v0.17.16, we used an old adapter for the local database. Now the new adapter is preferred. However, it needs local database rebuilding. Please disable this toggle when you have enough time. If leave it enabled, also while fetching from the remote database, you will be asked to disable this.

#### Content-derived chunk revisions (obsolete setting)

Setting key: doNotUseFixedRevisionForChunks
Chunk revisions are always derived from their content. This key remains accepted in stored settings and Setup URIs for compatibility, but its value no longer changes behaviour and it is not a maintenance prerequisite.

#### Handle files as Case-Sensitive

Setting key: handleFilenameCaseSensitive
If this enabled, All files are handled as case-Sensitive (Previous behaviour).

When this setting is disabled, changing only the letter case of a file name within the same directory is synchronised as a rename. Changing the letter case of a directory name is not supported by this handling.

New Vaults use case-insensitive handling for cross-platform compatibility. Existing settings with an explicit value preserve that choice. Earlier releases also followed the case-insensitive branch when this value was absent, so 1.0 saves a missing legacy value as `false` without requiring a compatibility review or database rebuild.


### 4. Compatibility (Internal API Usage)

#### Scan changes on customisation sync

Setting key: watchInternalFileChanges
Do not use internal API

### 5. Edge case addressing (Database)

#### Database suffix

Setting key: additionalSuffixOfDatabaseName

LiveSync normally chooses the suffix automatically so that Vaults with the same name can use separate local databases. To change it manually, select **Configure**, enter the new suffix, and select **Apply and restart**. After restart, check the [SyncGuard preferences](#protect-the-workspace-during-a-large-catch-up-opt-in) for the selected suffix.

#### The Hash algorithm for chunk IDs (compatibility)

Setting key: hashAlg

`xxhash64` is the supported current value. Older algorithms remain selectable only as an edge-case compatibility path for existing databases. Changing the algorithm can reduce chunk reuse between devices and requires the normal tweak review.

When independent ID derivation is enabled, encrypted Chunk IDs use its versioned HMAC construction instead of `hashAlg`. The selected `hashAlg` continues to apply to legacy IDs.

### 6. Edge case addressing (Behaviour)

#### Fetch database with previous behaviour

Setting key: doNotSuspendOnFetching

#### Keep empty folder

Setting key: doNotDeleteFolder
Should we keep folders that do not have any files inside?

#### Process files even if seems to be corrupted

Setting key: processSizeMismatchedFiles

Enable this setting to process files with size mismatches, which can sometimes be created by certain external APIs or integrations.

### 7. Edge case addressing (Processing)

#### Do not split chunks in the background

Setting key: disableWorkerForGeneratingChunks
If enabled, chunks will be split on the UI thread (previous behaviour).

#### Process small files in the foreground

Setting key: processSmallFilesInUIThread
If enabled, the file under 1kb will be processed in the UI thread.

#### Automatically align compatible chunk settings

Setting key: autoAcceptCompatibleTweak

Current releases enable this by default when the differences are limited to compatible chunk settings. The side with the newer recorded modification time is used for the chunk hash algorithm, chunk size, or splitter version; the remote value is used when neither side has a recorded time or the times are equal. No dialogue or database reconstruction is required. Existing content remains readable, but changing these values can reduce chunk reuse. Turn this off to review compatible differences manually. Any difference which also involves an incompatible setting always requires an explicit decision.

### 8. Compatibility (Trouble addressed)

#### Do not check configuration mismatch before replication

Setting key: disableCheckingConfigMismatch

### 9. Remediation

#### Maximum file modification time for reflected file events

Setting key: maxMTimeForReflectEvents

Files with modification times greater than this value (in milliseconds since the Unix epoch) will not have their events reflected. Set to 0 to disable this limit.

## 11. Maintenance

### 1. Scram!

#### Lock Server

Lock the remote server to prevent synchronisation with other devices.

#### Emergency restart

Disables all synchronisation and restart.

### 2. Syncing

#### Resend

Explicitly resend all locally available chunks to the remote. This is a recovery and maintenance operation; ordinary replication does not pre-send every chunk.

#### Skip stopped Journal and resume

Object Storage only. If a stopped Journal is not available, restart replication
normally with the same local database so the receive failure identifies its key
and stage. Confirming this action skips only that Journal and resumes receipt;
it does not skip the rest of the remote history. The next Journal failure still
stops replication.

Skipping may leave content or history missing. Normal replication does not
retry a Journal which has been explicitly skipped. After correcting the cause,
use **Reset journal received history** to replay retained remote Journals,
except those sent by this device. It cannot restore Journals which are no
longer available remotely. This action does not add a persistent ignore setting.

#### Reset journal received history

Clear this device's received Journal history and known-document transfer
records. The next sync downloads the retained remote Journals again, except
those sent by this device. The local database, Vault files, and sent history
are retained. Recovery requires intact remote data and a working local
database; resetting history does not recreate missing remote content.

#### Reset journal sent history

Initialise journal sent history. On the next sync, every item except this device received will be sent again.

### 3. Rebuilding Operations (Local)

#### Reset Synchronisation on This Device

Restore or reconstruct local database from remote.

When Coordinated GC is enabled, Fast Fetch and Standard Fetch register the new device ID after Fetch and Vault reconciliation complete at the same GC generation. This also applies to an empty Vault on a brand-new device. A failed reconciliation leaves ordinary synchronisation paused. Fast Fetch can resume a checkpoint from the same new database and generation.

### 4. Total Overhaul

#### Overwrite Server Data with This Device's Files

Rebuild local and remote database with local files.

### 5. Rebuilding Operations (Remote Only)

#### Perform cleanup

Reduces storage space by discarding all non-latest revisions. This requires the same amount of free space on the remote server and the local client.

#### Overwrite remote

Overwrite remote with local DB and passphrase.

#### Reset all journal counter

Initialise all journal history, On the next sync, every item will be received and sent.

#### Purge all journal counter

Purge all download/upload cache.

#### Fresh Start Wipe

Delete all data on the remote server in batches; this operation is not
transactional. Stop all synchronising devices before starting. If the
operation is interrupted or reports failure, keep them stopped, rerun Fresh
Start Wipe, and then use **Overwrite Server Data with This Device's Files**
from an authoritative Vault.

### 6. Garbage Collection V3 (CouchDB only)

Garbage Collection V3 identifies Chunk documents which are not reachable from any current file or conflict branch, creates logical deletions for those Chunks locally, propagates the deletions to CouchDB, and requests remote compaction.

Use it only when the Vault, local database, and remote are healthy, and every relevant device has synchronised. It can make an ordinary superseded file revision unreadable when no current state still needs its Chunks. It does not repair corruption or replace a deliberate rebuild. See the [Garbage Collection V3 specification](specs_garbage_collection.md).

### Coordinated garbage collection (CouchDB only)

#### Open Coordinated GC

Open this dialogue to check the active remote. If another device has a collection in progress, the dialogue shows the owner, the start time, and the current phase. Use **Refresh** to check again. On the owning device, a collection interrupted during preparation can be cancelled. If deletion has started, **Resume previous collection** checks what reached CouchDB before completing the run.

When the remote is available, the review shows how many live Chunks would be deleted and how many would remain. Reviewing can transfer Chunk data. A stable connection and a device with the local file history you want to keep are recommended. Collection requires confirmation because older revisions that use the deleted Chunks can become unreadable. If another device holds the lock when you confirm, your attempt stops before deleting any Chunks.

Each joined device prepares its observations on a schedule and publishes a Device Sync Summary during ordinary CouchDB replication. After a collection, a device with a local conflict also checks Chunks used only by the common revision selected for automatic merge. If another device holds the only recovery copy of a required Chunk, bring that device online so catch-up can finish. The next collection waits until every joined device has reported the current generation.

#### History Pin interval

History Pins record the files and exact revisions observed on a device when it takes a snapshot. An edit recorded after the snapshot is eligible at the next capture. If a device has already identified the Chunks of a revision, a Pin can include their IDs so another device can protect those Chunks during collection. Opening the historical file still requires readable Metadata for that revision.

**Standard (10 minutes)** and **Longer interval (1 hour)** set the shortest time between changed Pins. Each device publishes its own Pins on its normal CouchDB connection. Encrypted Vaults encrypt the Pin contents. Older points are kept further apart for up to 32 days.

In advanced mode, **Maximum history Pins on this device** sets the number of points to keep. The default is 32. Set it to 0 to turn off optional Pins on this device. Its next Pin exchange withdraws its published Pins. The device still publishes the summary needed for Coordinated GC. The remote limits the total size of the published Pin contents to 16 MB per device.

The interval and limit are included when you share LiveSync settings.

In the **Coordinated GC** dialogue, **Clear this device's history Pins** clears the local points after confirmation, including while offline. The next Pin exchange withdraws their remote copies. When the limit is above zero, subsequent changes can be pinned again. Deleting Chunks requires a separate confirmed collection.

### 7. Reset

#### Discard existing settings and databases

Reset the Self-hosted LiveSync settings and local database. This is a hazardous operation; make a backup before using it.

#### Delete local database to reset or uninstall Self-hosted LiveSync

The plug-in clears application readiness before resetting the selected local database. Vault scans waiting to use it stop, and existing Vault files stay in place. To start synchronisation again after this reset, restart Obsidian or run the appropriate [recovery procedure](recovery.md).
