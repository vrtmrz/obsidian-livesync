<!-- For translation: 20240209r0 -->
# Setup CouchDB on fly.io

This is how to configure fly.io and CouchDB on it for Self-hosted LiveSync.

The CouchDB instance is yours to manage, including its updates, credentials, and backups.

This guide prepares hosted CouchDB, then leads to [first-device setup](quick_setup.md#configure-couchdb-manually-on-the-first-device), [a Setup URI from that working device](quick_setup.md#create-a-setup-uri-for-another-device), and [additional-device setup with a two-way check](quick_setup.md#add-another-device). Review the costs below before deploying an application.

## Costs before deployment

Fly.io provides cloud infrastructure on which you run your own CouchDB container. In November 2026, Fly.io introduced a **Free plan** for personal organisations; new personal organisations created on or after 1 December 2026 start on it. With a valid payment card accepted by Fly.io on file, a personal organisation on the Free plan receives a **USD 5** monthly usage allowance covering eligible resources such as Machines, persistent volumes, volume snapshots, and outbound data transfer; exhausting that allowance moves the organisation to pay-as-you-go Developer billing for the entire month from the first cent.[^fly-pricing]

For an example calculation, assume one Machine and a 1 GB persistent volume in Ashburn (`iad`), running continuously for 30 days (~**USD 2.34 / month**, which fits within the Free plan's USD 5 monthly allowance when your personal organisation's combined usage stays within that allowance):[^fly-pricing]

| Resource | Basis of calculation | Monthly cost in this example |
| --- | --- | --- |
| One `shared-cpu-1x` Machine (256 MB RAM) | Running continuously for 30 days (720 hours) | ~USD 2.19 |
| One 1 GB persistent volume | Provisioned storage (~USD 0.15/GB-month) | ~USD 0.15 |
| **Calculated subtotal** | Compute and persistent storage | **~USD 2.34 / month** |

> [!NOTE]
> **Free plan limits, billing transitions, and cost notes**
>
> - **Free plan limits and trial without a card**: The Free plan covers eligible resources within plan limits (including up to 3 shared-CPU Machines and volumes up to 5 GB each; optional paid resources such as dedicated IPv4 addresses are unavailable on the Free plan). Without a payment card on file, only a one-time USD 1 trial credit lasting 7 days is available, and Machines stop after 5 minutes of continuous runtime.
> - **Older personal organisations**: Personal organisations created before 1 December 2026 remain on the Developer plan unless switched (check Fly.io's [legacy under-USD 5 waiver](https://docs.fly.io/about/free-waiver) documentation for eligibility). Adding a payment card alone does not change an existing Developer organisation's plan.
> - **Switching back from Developer to Free**: According to Fly.io's documentation, a personal organisation on the Developer plan can switch back to the Free plan from the **Billing** page in the Fly.io Dashboard once its resources fit within Free plan limits (for example, volumes of 5 GB or less, a single member, and no unsupported extensions). *(Note: the maintainer uses an older personal organisation on the Developer plan and has not verified switching back to the Free plan after an automatic move to Developer first-hand; feedback from users who have tried this is welcome.)*
> - **Regions and egress**: Rates vary depending on the chosen Fly.io region (for example, the template defaults to Tokyo `nrt`, where compute rates are higher than Ashburn), outbound network bandwidth, and optional resources. Eligible outbound data transfer counts towards the same USD 5 allowance, while optional paid resources are counted separately. For outbound data transfer (egress), choosing a region close to where you use your devices may reduce cross-region data transfer charges; see [Fly.io Resource Pricing](https://docs.fly.io/about/pricing) for details.
> - **Automatic Machine stopping**: The template configuration enables automatic Machine stopping (`auto_stop_machines = true`), which may reduce running hours and compute usage when synchronisation is idle, though stopped Machines still incur root filesystem storage charges (USD 0.15/GB-month, prorated) and provisioned persistent volumes continue to count towards monthly usage.
>
> These details reflect Fly.io's published terms at the time of writing and may change. Please check the current official pricing and Free plan terms and recalculate costs for your chosen configuration before deploying.

[^fly-pricing]: December 2026 ([Fly.io resource pricing](https://docs.fly.io/about/pricing); [Free plan](https://docs.fly.io/about/free-plan)); Ashburn (`iad`), with 30 days of continuous Machine operation, and the Free plan terms for personal organisations.

> [!WARNING]
> Before replacing or deleting an existing CouchDB instance, back up every available Vault and the remote database, then [choose the authoritative copy](recovery.md#first-choose-the-authoritative-copy). Stop or suspend synchronisation on other devices while reviewing recovery options. Local files alone do not establish that every needed edit or revision has been preserved.

> [!NOTE] 
> **What and why is the Fly.io?**  
> Fly.io hosts the Machine and persistent volume while you administer CouchDB. For other environments, see [your own server](setup_own_server.md), the [Docker stack](../docker/README.md), or [IBM Cloudant](setup_cloudant.md).

## Required materials

- A valid payment card accepted by Fly.io to receive the Free plan's recurring USD 5 monthly allowance (prepaid cards cannot be saved as the default payment method; without a card, Fly.io provides only a 7-day USD 1 trial credit with a 5-minute continuous runtime limit, while paid hosting also supports purchased credits).

## Setup CouchDB instance

### A. Very automated setup

[![LiveSync Setup onto Fly.io SpeedRun 2024 using Google Colab](https://img.youtube.com/vi/7sa_I1832Xc/0.jpg)](https://www.youtube.com/watch?v=7sa_I1832Xc)

1. Open [setup-flyio-on-the-fly-v2.ipynb](../setup-flyio-on-the-fly-v2.ipynb).
2. Press the `Open in Colab` button.
3. Choose a region and run all blocks (Refer to video).
   1. If you do not have the account yet, the sign-up page will be shown, please follow the instructions. The [Official document is here](https://fly.io/docs/hands-on/sign-up/).
4. Copy the Setup-URI and Use it in the Obsidian.
5. You have been synchronised. Use the Setup-URI in subsequent devices.

For steps 4 and 5, see [Set up the first device](./quick_setup.md#set-up-the-first-device), then [Add another device](./quick_setup.md#add-another-device) for subsequent devices.

> [!NOTE]
> Save your own generated connection details and Setup URI securely. This is a historical Colab output example from 2024; its values are illustrative and will differ for each deployment. Replace all example credentials before deployment.
> ```
> -- YOUR CONFIGURATION --
> URL     : https://billowing-dawn-6619.fly.dev
> username: billowing-cherry-22580
> password: misty-dew-13571
> region  : nrt
> ```

### B. Scripted Setup

Please refer to the document of [deploy-server.sh](../utils/readme.md#flyio-deployment).

### C. Manual Setup

| Used in the text | Meaning and where to use    | Memo                                                                     |
| ---------------- | --------------------------- | ------------------------------------------------------------------------ |
| `<YOUR UNIQUE COUCHDB USERNAME>` | Username                    | Choose a unique value using only letters and numbers.                     |
| `<YOUR UNIQUE COUCHDB PASSWORD>` | Password                    | Generate a strong, unique password for this instance.                     |
| nrt              | Region to make the instance | We can use any [region](https://fly.io/docs/reference/regions/) near us. |

Choose an available, unique Fly.io application name and replace both credential placeholders before deployment. Historical output below illustrates the command responses; use your own application name, hostname, and credentials.

Steps 3 to 5 use stock `couchdb:latest`, then apply Self-hosted LiveSync settings by hand. [D. Customised CouchDB image](#d-customised-couchdb-image) is an alternative that deploys those settings in the image.

#### 1. Install flyctl

- Mac or Linux

```sh
$ curl -L https://fly.io/install.sh | sh
```

- Windows

```powershell
$ iwr https://fly.io/install.ps1 -useb | iex
```

#### 2. Sign up or Sign in to fly.io

- Sign up

```bash
$ fly auth signup
```

- Sign in

```bash
$ fly auth login
```

For more information, please refer to [Sign up](https://fly.io/docs/hands-on/sign-up/) and [Sign in](https://fly.io/docs/hands-on/sign-in/).

#### 3. Make a configuration file

1. Make `fly.toml` from template `fly.template.toml`.  
   We can simply copy and rename the file. The template is on [utils/flyio/fly.template.toml](../utils/flyio/fly.template.toml)
2. Decide the instance name, initialize the App, and set credentials.

>[!TIP]
> - The name `billowing-dawn-6619` is randomly decided name, and it will be a part of the CouchDB URL. It should be globally unique. Therefore, it is recommended to use something random for this name.
> - Explicit naming is very good for humans. However, we do not often get the chance to actually enter this manually (have designed so). This database may contain important information for you. The needle should be hidden in the haystack.


```bash
$ fly launch --name='<YOUR UNIQUE APP NAME>' --env="COUCHDB_USER=<YOUR UNIQUE COUCHDB USERNAME>" --copy-config=true --detach --no-deploy --region nrt --yes
$ fly secrets set COUCHDB_PASSWORD='<YOUR UNIQUE COUCHDB PASSWORD>'
```

#### 4. Deploy

```
$ flyctl deploy 
An existing fly.toml file was found
Using build strategies '[the "couchdb:latest" docker image]'. Remove [build] from fly.toml to force a rescan
Creating app in /home/vorotamoroz/dev/obsidian-livesync/utils/flyio
We're about to launch your app on Fly.io. Here's what you're getting:

Organization: vorotamoroz              (fly launch defaults to the personal org)
Name:         billowing-dawn-6619     (specified on the command line)
Region:       Tokyo, Japan             (specified on the command line)
App Machines: shared-cpu-1x, 256MB RAM (specified on the command line)
Postgres:     <none>                   (not requested)
Redis:        <none>                   (not requested)

Created app 'billowing-dawn-6619' in organization 'personal'
Admin URL: https://fly.io/apps/billowing-dawn-6619
Hostname: billowing-dawn-6619.fly.dev
Wrote config file fly.toml
Validating /home/vorotamoroz/dev/obsidian-livesync/utils/flyio/fly.toml
Platform: machines
✓ Configuration is valid
Your app is ready! Deploy with `flyctl deploy`
Secrets are staged for the first deployment
==> Verifying app config
Validating /home/vorotamoroz/dev/obsidian-livesync/utils/flyio/fly.toml
Platform: machines
✓ Configuration is valid
--> Verified app config
==> Building image
Searching for image 'couchdb:latest' remotely...
image found: img_ox20prk63084j1zq

Watch your deployment at https://fly.io/apps/billowing-dawn-6619/monitoring

Provisioning ips for billowing-dawn-6619
  Dedicated ipv6: 2a09:8280:1::37:fde9
  Shared ipv4: 66.241.124.163
  Add a dedicated ipv4 with: fly ips allocate-v4

Creating a 1 GB volume named 'couchdata' for process group 'app'. Use 'fly vol extend' to increase its size
This deployment will:
 * create 1 "app" machine

No machines in group app, launching a new machine

WARNING The app is not listening on the expected address and will not be reachable by fly-proxy.
You can fix this by configuring your app to listen on the following addresses:
  - 0.0.0.0:5984
Found these processes inside the machine with open listening sockets:
  PROCESS        | ADDRESSES                             
-----------------*---------------------------------------
  /.fly/hallpass | [fdaa:0:73b9:a7b:22e:3851:7f28:2]:22  

Finished launching new machines

NOTE: The machines for [app] have services with 'auto_stop_machines = true' that will be stopped when idling

-------
Checking DNS configuration for billowing-dawn-6619.fly.dev

Visit your newly deployed app at https://billowing-dawn-6619.fly.dev/
```

#### 5. Apply CouchDB configuration

After the initial setup, CouchDB needs some more customisations to be used from Self-hosted LiveSync. It can be configured in browsers or by HTTP-REST APIs.

This section uses the REST API. The macOS and Linux commands require [jq](https://jqlang.org/download/) to encode credentials as JSON. Windows uses PowerShell's built-in `ConvertTo-Json`.

1. Prepare environment variables.

- Mac or Linux:

```bash
export couchHost='https://<YOUR APP HOSTNAME>'
export couchUser='<YOUR UNIQUE COUCHDB USERNAME>'
export couchPwd='<YOUR UNIQUE COUCHDB PASSWORD>'
```

- Windows

```powershell
set couchHost 'https://<YOUR APP HOSTNAME>'
set couchUser '<YOUR UNIQUE COUCHDB USERNAME>'
set couchPwd '<YOUR UNIQUE COUCHDB PASSWORD>'
$creds = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes("${couchUser}:${couchPwd}"))
```

2. Perform cluster setup

- Mac or Linux

```bash
clusterSetupJSON=$(jq -n \
  --arg username "$couchUser" \
  --arg password "$couchPwd" \
  '{
    action: "enable_single_node",
    username: $username,
    password: $password,
    bind_address: "0.0.0.0",
    port: 5984,
    singlenode: true
  }') &&
curl -X POST "${couchHost}/_cluster_setup" \
  -H "Content-Type: application/json" \
  --data-binary "$clusterSetupJSON" \
  --user "${couchUser}:${couchPwd}"
```

- Windows

```powershell
$clusterSetupJSON = @{
    action = 'enable_single_node'
    username = $couchUser
    password = $couchPwd
    bind_address = '0.0.0.0'
    port = 5984
    singlenode = $true
} | ConvertTo-Json -Compress

iwr -UseBasicParsing -Method 'POST' -ContentType 'application/json; charset=utf-8' -Headers @{ 'Authorization' = 'Basic ' + $creds } "${couchHost}/_cluster_setup" -Body $clusterSetupJSON
```

Note: if the response code is not 200. We have to retry the request once again.
If you run the request several times and it does not result in 200, something is wrong. Please report it.

3. Configure parameters

- Mac or Linux

```bash
curl -X PUT "${couchHost}/_node/nonode@nohost/_config/chttpd/require_valid_user" -H "Content-Type: application/json" -d '"true"' --user "${couchUser}:${couchPwd}"
curl -X PUT "${couchHost}/_node/nonode@nohost/_config/chttpd_auth/require_valid_user" -H "Content-Type: application/json" -d '"true"' --user "${couchUser}:${couchPwd}"
curl -X PUT "${couchHost}/_node/nonode@nohost/_config/httpd/WWW-Authenticate" -H "Content-Type: application/json" -d '"Basic realm=\"couchdb\""' --user "${couchUser}:${couchPwd}"
curl -X PUT "${couchHost}/_node/nonode@nohost/_config/httpd/enable_cors" -H "Content-Type: application/json" -d '"true"' --user "${couchUser}:${couchPwd}"
curl -X PUT "${couchHost}/_node/nonode@nohost/_config/chttpd/enable_cors" -H "Content-Type: application/json" -d '"true"' --user "${couchUser}:${couchPwd}"
curl -X PUT "${couchHost}/_node/nonode@nohost/_config/chttpd/max_http_request_size" -H "Content-Type: application/json" -d '"4294967296"' --user "${couchUser}:${couchPwd}"
curl -X PUT "${couchHost}/_node/nonode@nohost/_config/couchdb/max_document_size" -H "Content-Type: application/json" -d '"50000000"' --user "${couchUser}:${couchPwd}"
curl -X PUT "${couchHost}/_node/nonode@nohost/_config/cors/credentials" -H "Content-Type: application/json" -d '"true"' --user "${couchUser}:${couchPwd}"
curl -X PUT "${couchHost}/_node/nonode@nohost/_config/cors/origins" -H "Content-Type: application/json" -d '"app://obsidian.md,capacitor://localhost,http://localhost"' --user "${couchUser}:${couchPwd}"
```

- Windows

```powershell
iwr -UseBasicParsing -Method 'PUT' -ContentType 'application/json; charset=utf-8' -Headers @{ 'Authorization' = 'Basic ' + $creds }  "${couchHost}/_node/nonode@nohost/_config/chttpd/require_valid_user" -Body  '"true"'
iwr -UseBasicParsing -Method 'PUT' -ContentType 'application/json; charset=utf-8' -Headers @{ 'Authorization' = 'Basic ' + $creds }  "${couchHost}/_node/nonode@nohost/_config/chttpd_auth/require_valid_user" -Body  '"true"'
iwr -UseBasicParsing -Method 'PUT' -ContentType 'application/json; charset=utf-8' -Headers @{ 'Authorization' = 'Basic ' + $creds }  "${couchHost}/_node/nonode@nohost/_config/httpd/WWW-Authenticate" -Body  '"Basic realm=\"couchdb\""'
iwr -UseBasicParsing -Method 'PUT' -ContentType 'application/json; charset=utf-8' -Headers @{ 'Authorization' = 'Basic ' + $creds }  "${couchHost}/_node/nonode@nohost/_config/httpd/enable_cors" -Body  '"true"'
iwr -UseBasicParsing -Method 'PUT' -ContentType 'application/json; charset=utf-8' -Headers @{ 'Authorization' = 'Basic ' + $creds }  "${couchHost}/_node/nonode@nohost/_config/chttpd/enable_cors" -Body  '"true"'
iwr -UseBasicParsing -Method 'PUT' -ContentType 'application/json; charset=utf-8' -Headers @{ 'Authorization' = 'Basic ' + $creds }  "${couchHost}/_node/nonode@nohost/_config/chttpd/max_http_request_size" -Body  '"4294967296"'
iwr -UseBasicParsing -Method 'PUT' -ContentType 'application/json; charset=utf-8' -Headers @{ 'Authorization' = 'Basic ' + $creds }  "${couchHost}/_node/nonode@nohost/_config/couchdb/max_document_size" -Body  '"50000000"'
iwr -UseBasicParsing -Method 'PUT' -ContentType 'application/json; charset=utf-8' -Headers @{ 'Authorization' = 'Basic ' + $creds }  "${couchHost}/_node/nonode@nohost/_config/cors/credentials" -Body  '"true"'
iwr -UseBasicParsing -Method 'PUT' -ContentType 'application/json; charset=utf-8' -Headers @{ 'Authorization' = 'Basic ' + $creds }  "${couchHost}/_node/nonode@nohost/_config/cors/origins" -Body  '"app://obsidian.md,capacitor://localhost,http://localhost"'
```

Note: Each of these should also be repeated until finished in 200.

#### 6. Use it from Self-hosted LiveSync

Now CouchDB is ready for Self-hosted LiveSync. Use these values during manual setup:

| Prepared value | Setup dialogue field |
| --- | --- |
| `https://<your-app>.fly.dev` | `URL` |
| Your configured `COUCHDB_USER` | `Username` |
| Your configured `COUCHDB_PASSWORD` secret | `Password` |
| Your chosen database name, such as `obsidiannotes` | `Database Name` |

Please refer to [Configure CouchDB manually on the first device](./quick_setup.md#configure-couchdb-manually-on-the-first-device). After your first device synchronises a test note, generate a new Setup URI on that device and follow the additional-device steps in Quick setup. Confirm that a note created on each device reaches the other unchanged.

### D. Customised CouchDB image

Deploy [`ghcr.io/suzaku/couchdb-livesync:3.5`](https://github.com/suzaku/couchdb-livesync). It is CouchDB 3.5 with single-node mode, required authentication, CORS for Obsidian, and the document and request size limits already set. Install [flyctl](#1-install-flyctl) and [sign in](#2-sign-up-or-sign-in-to-flyio) first.

Create `fly.toml` in a new directory. Replace the application name, region, and username before launching. The username uses only letters and numbers. The application name is part of the CouchDB URL, `https://<YOUR UNIQUE APP NAME>.fly.dev`, and must be globally unique. `nrt` is an example region; choose one [near you](https://fly.io/docs/reference/regions/). The `3.5` tag follows CouchDB 3.5 rebuilds of this image.

>[!TIP]
> A random application name, such as `billowing-dawn-6619`, is harder to guess than a name that identifies you. This database may contain important information. Self-hosted LiveSync stores the URL, so the name does not need to be easy to type.

```toml
app = '<YOUR UNIQUE APP NAME>'
primary_region = 'nrt'
swap_size_mb = 512

[build]
  image = 'ghcr.io/suzaku/couchdb-livesync:3.5'

[env]
  COUCHDB_USER = '<YOUR UNIQUE COUCHDB USERNAME>'

[[mounts]]
  source = 'couchdata'
  destination = '/opt/couchdb/data'
  initial_size = '1GB'
  auto_extend_size_threshold = 90
  auto_extend_size_increment = '1GB'
  auto_extend_size_limit = '4GB'

[http_service]
  internal_port = 5984
  force_https = true
  auto_stop_machines = 'stop'
  auto_start_machines = true
  min_machines_running = 0
  processes = ['app']

[[vm]]
  cpu_kind = 'shared'
  cpus = 1
  memory_mb = 256
```

`--copy-config` keeps this file. Set the password before the first deployment.

```bash
$ fly launch --copy-config --no-deploy --yes
$ fly secrets set COUCHDB_PASSWORD='<YOUR UNIQUE COUCHDB PASSWORD>'
$ fly deploy
```

After `fly launch`, confirm that `image` is still `ghcr.io/suzaku/couchdb-livesync:3.5`. If Fly appends a suffix because the name is taken, use the hostname it prints. Changing `COUCHDB_PASSWORD` after the first successful boot does not replace the admin password hash stored on the volume. Change the password in CouchDB first, then update the secret.

Continue at [Use it from Self-hosted LiveSync](#6-use-it-from-self-hosted-livesync).

## Delete the Instance

Before deleting the instance, preserve the data you still need and follow [Recovery and flag files](recovery.md#first-choose-the-authoritative-copy).

If you want to delete the CouchDB instance, you can do that in [fly.io Dashboard](https://fly.io/dashboard/personal)

If you have done with [B. Scripted Setup](#b-scripted-setup), we can use [delete-server.sh](../utils/readme.md#flyio-deployment).
