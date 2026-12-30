# Self-hosted LiveSync
[Japanese docs](./README_ja.md) - [Chinese docs](./README_cn.md).

Self-hosted LiveSync is a community-developed synchronisation plug-in available on all Obsidian-compatible platforms. It leverages robust server solutions such as CouchDB or object storage systems (e.g., MinIO, S3, R2, etc.) to ensure reliable data synchronisation.

Additionally, it supports peer-to-peer synchronisation using WebRTC, enabling devices to exchange notes without a central data-storage server. A signalling relay is still required for peer discovery. See [How peer-to-peer synchronisation works](./docs/p2p.md).

Find setup guides, troubleshooting, technical references, design decisions, and historical material in the [documentation index](docs/README.md).

![obsidian_live_sync_demo](https://user-images.githubusercontent.com/45774780/137355323-f57a8b09-abf2-4501-836c-8cb7d2ff24a3.gif)

>[!IMPORTANT]
> This plug-in is not compatible with the official "Obsidian Sync" and cannot synchronise with it.

## Features
- Synchronise vaults efficiently with minimal traffic.
- Handle conflicting modifications effectively.
  - Automatically merge simple conflicts.
- Use open-source solutions for the server.
  - Compatible solutions are supported.
- Support end-to-end encryption.
- Synchronise settings, snippets, themes, and plug-ins via [Customisation Sync (Advanced)](docs/settings.md#6-customisation-sync-advanced) or [Hidden File Sync](docs/tips/hidden-file-sync.md).
- Synchronise peer-to-peer using WebRTC.

This plug-in may be particularly useful for researchers, engineers, and developers who need to keep their notes fully self-hosted for security reasons. It is also suitable for anyone seeking the peace of mind that comes with knowing their notes remain entirely private.

>[!IMPORTANT]
> - Before installing or upgrading this plug-in, please back up your vault.
> - Do not enable this plug-in alongside another synchronisation solution (including iCloud and Obsidian Sync).

## How It Works

**Our local vaults remain collections of ordinary files.** We can open and edit them even if we stop using Self-hosted LiveSync.

The synchronisation engine splits file contents into chunks. It records each file’s path and the order of its chunks in the metadata for each revision. When we edit a note, our devices can reuse unchanged chunks and exchange the new chunks and updated metadata.

![Changing the meeting time in Trip.md from 09:00 to 10:00 creates chunk D. Device B receives D and the updated metadata, then reuses A and C to update the file.](images/livesync-chunks.svg)

This lets us transfer changes incrementally and avoid storing duplicate chunks. The revision history helps the plug-in detect concurrent edits and merge compatible changes. We can also enable end-to-end encryption.

### Synchronisation and backups serve different purposes

Synchronisation keeps our devices consistent. If we accidentally delete a note, that deletion can reach our other devices too. Backups let us keep an independent copy of our files.

We can use any backup solution we prefer. [Differential ZIP Backup (DiffZip)](https://github.com/vrtmrz/diffzip) can automatically back up our files in standard ZIP archives, so we can restore them without Self-hosted LiveSync. It also supports lightweight synchronisation by comparing individual files and selectively applying changes.

### Our data remains ours

We can also use the [Self-hosted LiveSync CLI](src/apps/cli/README.md) to access our synchronised data without running Obsidian.

**We should always be free to access, back up, or migrate our data and to stop using Self-hosted LiveSync without losing access to our files.**

For more about this design philosophy, see [Sovereign Synchronisation with Self-hosted LiveSync 1.0](https://fancy-syncing.vrtmrz.net/blog/0038-livesync-data-sovereignty) (in Japanese).

## How to Use

<a id="setup-workflows"></a>
<a id="what-you-need"></a>

### 1. Choose a synchronisation backend

Choose **CouchDB** or **Object Storage** for central storage, or use **WebRTC Peer-to-Peer (P2P)** without a central storage server. CouchDB and Object Storage are alternatives: choosing Object Storage does not require a CouchDB server. P2P can also run alongside either central backend; its connection is selected independently.

> [!TIP]
> **You can switch backends at any time**: Self-hosted LiveSync supports multiple connection profiles via **Saved connections** in settings. You can begin with a hosted option such as Fly.io or Cloudflare R2, and switch to your own server later without rebuilding your Vault files.

#### Backend comparison and decision guide

| Backend / Environment | LiveSync Mode<br>(Real-time continuous) | Sync while others offline | Mobile support<br>(iOS and Android) | Maintenance effort | Monthly cost example | Recommended for |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **CouchDB (Self-hosted)**<br>*(Own VPS, NAS, Docker, or Raspberry Pi)* | ✅ Full | ✅ Yes | ⚠️ Requires HTTPS (public or private endpoint)[^private-https] | High (manage OS, Docker, and backups) | Free (on existing hardware) | Users with home servers or private infrastructure |
| **CouchDB (Fly.io)**<br>*(Cloud container PaaS)* | ✅ Full | ✅ Yes | ✅ Out of the box (HTTPS included) | Low (scripted setup via notebook) | USD 0.00 within the Free plan's USD 5 monthly allowance (example usage ~USD 2.34 / mo in Ashburn)[^fly-pricing]<br>*(see [cost details](docs/setup_flyio.md#costs-before-deployment))* | Users wanting real-time sync without managing hardware |
| **Object Storage (S3 / R2)**<br>*(Cloudflare R2, AWS S3, or MinIO)* | ❌ Periodic or on-save only | ✅ Yes | Managed services: HTTPS included<br>Self-hosted: configure HTTPS | Managed services: bucket configuration<br>Self-hosted: manage the server and backups | USD 0.00 within R2 free allowances[^r2-pricing]<br>*(see [cost guide](docs/setup_object_storage_costs.md))* | Users who prefer Object Storage without server maintenance |
| **WebRTC Peer-to-Peer**<br>*(Direct device-to-device)* | ✅ Full *(while connected)* | ❌ Both devices must be online | ⚠️ Limited by OS background tasks | None (free public signalling relay) | Free (no server required) | Users who prefer no central storage server |

> [!NOTE]
> **How Object Storage request counts affect costs**:
> Unlike traditional file-synchronisation tools that scan every single file on each sync (generating thousands of `LIST` or `HEAD` operations), the plug-in uses **Journal Sync**. It packages only recent changes into compressed delta journals.
> **Routine checks do not inspect each Vault file**. Whether your Vault contains 100 or 50,000 files, the journal listing step of an idle check uses one LIST request. Synchronisation also checks the bucket and reads or updates synchronisation parameters and device records. Metadata and Chunks travel together in journal packages, so initial and incremental transfer counts depend on those packages. See [Object Storage transfers, request scaling, and service costs](docs/setup_object_storage_costs.md) for a calculation example covering journal listing and transfers, with control requests identified separately.[^r2-pricing]

The figures above are calculation examples. Prices and free allowances may change. Check the linked official pricing pages and recalculate costs for your chosen configuration before deploying.

[^fly-pricing]: December 2026 ([Fly.io resource pricing](https://docs.fly.io/about/pricing); [Free plan](https://docs.fly.io/about/free-plan)); Fly.io introduced a Free plan in November 2026, and new personal organisations created on or after 1 December 2026 start on it (existing personal organisations created before 1 December 2026 remain on the Developer plan separately). With a valid payment card accepted by Fly.io on file, the Free plan includes a USD 5 monthly usage allowance; exhausting it moves the organisation to pay-as-you-go Developer billing for the entire month. The example calculates one `shared-cpu-1x` Machine with 256 MB RAM and a 1 GB persistent volume in Ashburn (`iad`), running continuously for 30 days; eligible outbound data transfer counts towards the same allowance, while optional paid features are separate.
[^r2-pricing]: November 2026 ([Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/)); Standard storage. Free allowances apply to the account's combined usage.
[^private-https]: A private HTTPS endpoint accessible only to your devices can be provided by services such as [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve). See the [Docker stack](docker/README.md#profile-details) for setup options.

<a id="prepare-your-chosen-backend"></a>

### 2. Prepare your chosen backend

If we host our own server, we are responsible for maintaining it and keeping it secure.

- For **CouchDB**, choose a hosting option.
  - **Self-hosted**: deploy using the [Docker stack](docker/README.md) or follow [Your own server](docs/setup_own_server.md).
  - **Fly.io**: follow [Setup CouchDB on Fly.io](docs/setup_flyio.md) for a scripted cloud deployment.
  - **IBM Cloudant**: follow [IBM Cloudant setup](docs/setup_cloudant.md) for managed CouchDB hosting.
- For **Object Storage**, prepare a bucket and access credentials using the [Object Storage checklist](docs/setup_object_storage.md#before-starting).
- For **Peer-to-Peer**, choose a [signalling relay](docs/p2p.md) that both devices can reach. If you use the public relay, go straight to Step 3 without setting up a server.

<a id="3-minute-setup---couchdb-on-flyio"></a>

For the Fly.io video walkthrough, see [automated setup](docs/setup_flyio.md#a-very-automated-setup).

If you would like to test WebRTC connectivity between your devices before setting up P2P, try the experimental [WebPeer browser utility](https://vrtmrz.github.io/obsidian-livesync/webpeer/) ([documentation](src/apps/webpeer/README.md)).

<a id="start-synchronising"></a>

### 3. Connect your devices and verify synchronisation

1. **Set up your first device**. Start with the Vault that contains the notes you want to sync. Follow the guide for [CouchDB](docs/quick_setup.md), [Object Storage](docs/setup_object_storage.md), or [Peer-to-Peer](docs/setup_p2p.md) to install and configure Self-hosted LiveSync.
2. **Connect a second device**. On the first device, run `Copy settings as a new Setup URI` from the command palette. Use the new URI and its passphrase to set up the second device. Keep the URI and passphrase separate.
3. **Verify two-way synchronisation**. Create a test note on the first device and check that it appears on the second. Edit it on the second device and check that the change reaches the first. Enable optional features such as Customisation Sync or Hidden File Sync only after this check succeeds.

<a id="third-party-managed-couchdb-hosting"></a>

### Hosting services proposed by the community

> [!NOTE]
> The services below are operated by third parties. They are not official Self-hosted LiveSync services, and this project neither endorses nor recommends them. The providers proposed the listings in the table.

If you would rather not set up and maintain a server yourself, the following providers offer managed CouchDB servers which this plug-in can be configured to connect to:

| Provider | Offering |
| --- | --- |
| [Zenith Hosting](https://zenith.hosting/host/obsidian-livesync) | Managed CouchDB hosting. |

Your synchronisation data will reside on a server operated by the provider. Consider whether that is acceptable for your Vault, and review the provider's current terms, pricing, and data-handling policies before using the service.

> [!NOTE]
> The following is a third-party hosting option proposed by Pethost. It is not an official Self-hosted LiveSync service, and it is neither endorsed nor recommended by this project.

Pethost offers a one-click template that runs CouchDB with the settings this plug-in needs, on a server of your own plan: [Pethost](https://pethost.dev/templates/obsidian-livesync/). As with any hosted service, your data will reside on a server operated by a third party, so please consider whether that is acceptable for your vault before using it.

## Information in the Status Bar

By default, the status bar and editor show synchronisation progress. Read the indicators from left to right. In a narrow editor, each group may wrap onto the next line.

### Sync mode, uploads, and conflicts

For CouchDB and S3-compatible Object Storage, the first badge shows when the plug-in syncs. The next icon shows whether this device has changes to send. P2P shows progress for each peer instead. Conflicts can appear in either case.

| Sync mode | Meaning |
| --- | --- |
| 🔗 | LiveSync mode (continuous sync) is enabled. |
| ⏰ | Periodic sync is enabled. |
| ✨ | Events such as saving a file trigger sync. |
| 🛎 | Sync is manual. |

| Change tracking | Meaning |
| --- | --- |
| 🛏️ | This device has yet to check for changes. |
| 📤 | There are changes waiting to be sent. |
| ☕ | This device has sent all known changes. |
| 💭 | Something needs attention. Try syncing again and watch for a message. |

| Status | Meaning |
| --- | --- |
| 🪢 | Number of files with unresolved conflicts. |
| 📲 | The plug-in is communicating with the server. |
| 🌐 | Approximate number of requests in progress. |

To resolve a conflict, run **Pick a file to resolve conflict** from the command palette.

### Syncing changes

The next group shows transfer progress. For example, if we edit a note after a manual sync, we may see `🛎 📤 │ ⚓ ↑ 12 ↓ 8`. The transfer has finished, but the new edit still needs to be sent.

| Transfer status | Meaning |
| --- | --- |
| ⚓ | No transfer is in progress. |
| ⛵ | The plug-in is starting to sync changes. |
| ⚡ | The plug-in is sending or receiving changes. |
| 💤 | LiveSync mode (continuous sync) is waiting for changes, or a P2P peer is idle. |
| ⏹ | Synchronisation has stopped. |
| ⏩ | The plug-in is checking the change history in CouchDB. |
| ⚠ | Something went wrong during sync. |
| ↑ | Number of revisions sent by this device. |
| ↓ | Number of revisions received by this device. |

### Saving local edits and applying changes to the Vault

Selecting which changes to sync and applying them to files in the Vault are separate steps. For example, ⚓ and 💾 can appear together while the plug-in is still updating files after a transfer.

The last group shows local edits being saved to the plug-in’s database, followed by incoming changes being applied to the Vault.

| From the Vault | What the number means |
| --- | --- |
| ⏳ | File changes being processed. |
| 🛫 | Files waiting to be processed. |
| 📬 | Files waiting for the next batch. |

| To the Vault | What the number means |
| --- | --- |
| 📥 | Incoming changes still in the queue or in progress. |
| 📄 | Changes being processed in the local database. |
| 💾 | Changes being applied to files in the Vault. |

Before closing Obsidian, allow pending file operations to finish, especially after deleting or renaming files.

<a id="customising-status-items-with-css-snippets"></a>

See the [status display guide](docs/tips/status-display.md) for detailed progress counters and [CSS customisation](docs/tips/status-display.md#customising-status-items-with-css-snippets).

## Tips and Troubleshooting
- If you want a faster and simpler initial replication when setting up subsequent devices, see the [Fast Setup Guide](docs/tips/fast-setup.md).
- Configure [Hidden File Sync](docs/tips/hidden-file-sync.md) only after ordinary note synchronisation works.
- If Obsidian or the plug-in cannot start normally, use [Recovery and flag files](docs/recovery.md) before changing or resetting a remote database.
- Self-hosted LiveSync 1.0 requires Obsidian 1.7.2 or later. If you need to use 1.0 on an earlier Obsidian version, please [open an issue](https://github.com/vrtmrz/obsidian-livesync/issues/new?template=issue-report.md) with your version, platform, and reason for remaining on it so that we can assess whether extending support is practical. The standard Community Plugins installer otherwise selects an older compatible plug-in release.
- If you are having problems getting the plug-in working, see [Tips and Troubleshooting](docs/troubleshooting.md).

## Acknowledgements
The project has been in continual progress and harmony thanks to the following:  
- Many [Contributors](https://github.com/vrtmrz/obsidian-livesync/graphs/contributors).  
- Many [GitHub Sponsors](https://github.com/sponsors/vrtmrz#sponsors).  
- JetBrains Community Programs / Support for Open-Source Projects. <img src="https://resources.jetbrains.com/storage/products/company/brand/logos/jetbrains.png" alt="JetBrains logo" height="24">  

May those who have contributed be honoured and remembered for their kindness and generosity.

## Development Guide
Please refer to the [Development Guide](devs.md) for development setup, testing infrastructure, code conventions, and more.

## License

Licensed under the MIT License.
