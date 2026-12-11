# CM News Tracker

Checks, on a fixed schedule, whether the day's Chief Minister news has been published on each
empanelled web portal. Shows which portal published it and when, with the link and a photo of the
article, lets an operator settle the doubtful cases, keeps a history of every day and every check,
and e-mails the results after the final run.

Engine: Node.js. Web page: React. Runs on Windows Server (and on Linux). No database to install.
No AI service and no API key: the matching is plain, fixed rules (see "How a result is decided").

## Install on the Windows server

The server needs three things:

- **Node.js 18.17 or newer** (the LTS installer from nodejs.org). Check with `node -v`.
- **Google Chrome or Microsoft Edge** (used for the photos, and for portals that refuse plain requests).
- **Outbound internet** to the news portals.

Everything else is inside the zip. Nothing is downloaded during installation.

1. Unzip to a folder such as `C:\cm-news-tracker`.
2. Double-click **`start.bat`**. A window opens and prints the address.
3. Open `http://localhost:8080/` and press **Sign in** on the login page. Typing a name is optional;
   it is recorded with the decisions you make. There is no password by default (see "Security").
4. Double-click **`doctor.bat`**. It checks Node, the browser and internet access, and says what to fix.
5. Right-click **`install-autostart.bat`** and choose *Run as administrator*. The tracker then runs in
   the background and starts with Windows; the `start.bat` window can be closed.
6. To open the page from other office computers, allow inbound port 8080 in Windows Firewall and use
   `http://<server-name>:8080/`.

Optional: `selftest.bat` runs the built-in tests on the server (a few minutes).

## Daily use

1. **News to track** – upload the day's news as an Excel sheet (**Upload Excel**), or add items one by one. The format is the
   department's own, with these five columns (**Download Excel format** gives an empty one):

   | Date | Topic/Subject | Link | Keywords | DPR ID |
   |---|---|---|---|---|
   | 02-12-2026 | the headline of the release, as sent | the dprcg.gov.in link | words separated by commas | DPR-530 |

   Every item has a tick box. **Search selected news** searches the portals for the ticked ones now; results already found for the
   others are kept. (The scheduled runs search for all of the day's news.)
2. Nothing else. The tracker runs at **10:00, 13:00 and 16:00**, with a **final run at 17:30**
   (India time, whatever the server clock says). If news is entered after a run time has passed,
   that run starts within a minute. The final run produces the final report and e-mails it.
3. **Results** – for each news item: status of every portal, when it was published, the link, and a
   photo. Rows marked **Not sure** have **Approve** and **Disapprove** buttons; the decision, the
   operator's name and the time are recorded and survive later runs.
4. When a check ends, the report is shown by itself and a green notice says it is ready. Nothing to
   refresh. The same notice appears on any section you are on.
5. **History** – every earlier day with its counts, the checks that were run on it (when, how long),
   and whether it was e-mailed. *Open* shows that day's report again; *Excel* downloads it.

## The Excel report

Every day has one workbook, `CM_news_tracking_<date>.xlsx` (the **Download Excel** button, or **History > Excel**):

| Sheet | What it holds |
|---|---|
| **Summary Overview** (first) | The figures of the Results page in one place: portals on the list, checked and not checked (with the reasons), and for every news item how many portals published it, did not, are not sure or were not checked, with a **pie chart for each news item** and one for checked / not checked. Also the checks that were run that day. Any number of news items works: the table and the charts grow with them |
| Summary | One row per portal, one column per news item, colour-coded, with counts by status |
| Details | One row per portal and news item: status, headline on the portal, link, time, keywords found, who decided, how it was checked, warnings |
| Photos | The photo of each matched article (the full report only) |

The counts on Summary Overview are formulas on the Summary sheet, so they follow any edit made there; the pie pictures are drawn when the report is made.
The same overview is a card at the top of the Results page, and **Excel overview, no photos** downloads the small version
(Summary Overview, Summary, Details: a few hundred KB). That small version is what is e-mailed after the final run; the full
report with photos can be tens of MB.

## The sections of the page

| Section | What it is for |
|---|---|
| Results | Published / Not sure / Not published / Not checked per portal, with link, time, photo and review. Shows a live panel while a check runs |
| History | Previous days and the checks run on each; reopen any day |
| News to track | Upload the news Excel or add items; tick which to search for; edit or remove them |
| Portals | The empanelled list: add, switch off, remove, or replace the whole list from Excel. Shows why a portal could not be read |
| Schedule & sharing | Run times, run now, retry unreachable portals, e-mail recipients and mail server, storage and automatic cleanup |

The page opens on today. Older days are reached from **History** or the **Day** box at the top.

## How a result is decided

Portals rewrite headlines but keep the names and places. For each news item the tracker looks for (no AI; `server/newsFields.js`):

- the **keywords** you gave, exactly as written. `गुमला / Gumla` gives one keyword two spellings;
- the **names and places in the topic**. A Hindi word that also appears in English letters in the title inside the DPR link
  (गुमला ~ Gumla, खरोरा ~ Kharora) is taken to be a name and looked for in both spellings;
- the other telling words of the topic, as supporting evidence.

An article has to carry the names (two of them when there are two or more), and when the topic names the Chief Minister it has to
name the Chief Minister too. A label such as `SPECIAL ARTICLE` or `FLAG HOSTING` never appears in a news story, so **keywords written the way
a news site would write them, preferably in Hindi, make results more accurate**. When an item has nothing but everyday words to go
by (no name, no Chief Minister), weaker matches are marked Not sure.

- **Published** – the headline itself names the news, or at least half the article is about it.
  A *partial* tag means the facts sit inside a longer article or roundup; it still counts as published.
- **Not sure** – a weak match (for example only two stray facts). An operator approves or disapproves.
- **Not published** – no article in the time window carries the news.
- **Not checked** – the portal could not be read. The reason is shown, and it is never counted as Not published:
  - *Unreachable* – no connection, or the portal blocks the server. Tried again at the end of the run; **Retry unreachable** tries again by hand.
  - *Domain not found* – the web address does not exist. Correct it under Portals.
  - *Manual check* – the site opens but has no feed or readable headlines (it may need JavaScript).
  - *App* – an app has no article pages.
- A portal marked ⚠ was only partly read (many pages did not open), so a Not published result may be incomplete.

## Speed and resilience

- Results are saved and shown **before** the photos are taken; photos are added afterwards, ten at a time.
- 40 portals are read at once; a portal gets at most 90 seconds, so one slow site cannot hold the run.
  Pages that look related (region, or a key fact in the headline or address) are read first; of the
  national, unrelated-looking pages only the newest 40 per portal are read.
- A site that does not answer is skipped after two failed attempts. A portal that cannot be reached is
  retried once at the end of the run.
- No internet at the start of a check: the tracker waits (up to ten minutes) and does not mark anything
  as failed. If it is still offline, nothing is recorded and the check is tried again ten minutes later.
- Measured on the real list of 592 portals (cold start, one broad news item): about 13 minutes until
  every result is on the page, about 27 minutes including 464 photos. Later runs of the same day are
  faster, because pages already found irrelevant and photos already taken are reused.

## Settings

- On the page (*Schedule & sharing*): run times, final run, e-mail sharing, how long to keep old days.
- `config.json`: `port`, `crawl.proxy` if the server reaches the internet through a proxy
  (for example `"http://10.1.2.3:8080"`), `crawl.concurrency` (default 40), `photos.enabled`
  (set `false` to skip photos), `auth.requirePassword`. Restart after changing it.
- All data is in the `data` folder (plain files). Back up that folder; to move servers, copy it.
- Log: `data\logs\tracker.log` (each run: time per step, unreachable portals, slowest portals).

## Automatic cleanup

Once a day (and at start-up) old days are deleted: photos after 30 days, Excel reports after 30 days,
caches after 7 days, results and news after 365 days. Today is never touched. Change the limits on the
*Schedule & sharing* page (0 keeps for ever) or under `retention` in `config.json`.

## Security

Built in:

- **Sign-in is a button** on the login page, with no password, by default. This suits a server that is
  reachable only inside the office network. Anyone who can open the page can change settings and start
  checks, so do not expose the port to the internet.
- To ask for a shared password instead, put `"auth": { "requirePassword": true }` in `config.json`.
  The password is created on first start (`data\FIRST-RUN-PASSWORD.txt`), stored only as a salted hash,
  can be changed on the page, and ten wrong attempts lock that computer out for ten minutes.
- The session is a signed cookie that the page's script cannot read. Changes are accepted only from the
  tracker's own page, not from other websites open in the browser.
- The crawler refuses addresses inside the office network and follows only a portal's own site.
- The browser that opens the portals runs in its sandbox, as long as the tracker runs under a normal
  Windows account. `doctor.bat` reports whether the sandbox is on.

For IT to do:

- Run it under a **standard Windows account created only for it** (`install-autostart.bat` asks for
  the account). Not SYSTEM, not an administrator.
- Keep Chrome / Edge and Node.js updated.
- Keep the page inside the office network. For HTTPS, add to `config.json`:
  `"tls": { "cert": "C:\\certs\\tracker.pem", "key": "C:\\certs\\tracker-key.pem" }` (or `"pfx"` and `"passphrase"`).
- The mail account's password sits in `data\settings.json` in readable form (it has to be sent to
  the mail server). Restrict the `data` folder to the tracker's account and administrators.
- It makes several thousand outbound web requests per run. Tell the network team, so the firewall
  does not flag it.

Not there: separate user accounts or roles. The operator's name is whatever is typed on the login page.

## What is tested and what is not

| Part | Status |
|---|---|
| Crawler, matching, photos, browser fallback, HTML-only sites, unreachable sites, Excel | Pass the self-test against fake portals on localhost |
| Operator review, schedule (with a test clock), no-internet handling, history, cleanup, e-mail (test mail server) | Pass the self-test |
| Sign-in, password mode and lock-out, internal-address guard, sandbox, HTTPS mode | Pass the self-test or a direct check |
| Web page | Pass a click-through test in headless Chrome: login, forms, run, report shown by itself, history, approve / undo / disapprove, phone drawer |
| Real portals | A full cold run of all 592 portals was done on a Windows PC (see "Speed"); accuracy was measured with one broad item only, not with a specific release |
| Microsoft Edge, the `.bat` files, Windows Server, the department's mail server | **Not tested** – `doctor.bat` and the first run will show it |

If photos fail when the tracker runs in the background, change the scheduled task *CM News Tracker*
to run under a normal Windows account instead of SYSTEM (Task Scheduler, task properties).

## Known limits

- Portals that publish only as images, e-paper or social posts will show Not published.
- Apps on the list (PhonePe, ShareChat, Public, Dailyhunt) cannot be crawled; they show Not checked.
- Sites that need JavaScript to show any headline show Not checked (Manual check).
- A portal that deletes the article later still shows Published.
- The words to search for are picked by rules, not by AI: an unusual topic can need a keyword or two typed by hand.
- National sites publish hundreds of pages a day; of those that do not look related only the newest 40 are read.
  A related story with a headline that mentions none of the region or keywords could be missed.
- No separate user accounts, and plain HTTP unless a certificate is configured.

## The online version (Vercel)

The same code also runs on Vercel, for use from any browser without installing anything.

### Setting it up

1. In Vercel, import this repository. Nothing to configure: `vercel.json` has the settings.
2. In the project, open **Storage → Create Storage → Blob**, choose **Private**, and create it. Vercel connects it to the project by itself.
3. Under **Settings → Environment Variables**, add `APP_PASSWORD` with a password of your choice (a long one).
4. **Redeploy** (Deployments → the latest one → Redeploy), so the new storage and password take effect.

With both 2 and 3 done, the news, results, decisions and portal list are saved in Vercel and **every computer that signs in sees
them**. If either is missing, the tracker still works, but each browser keeps its own copy (IndexedDB); if the store is connected
without a password the page says so. Shared storage is never switched on without a password, because anyone with the link could
then read and change the results.

Optional: `SESSION_SECRET` (any long random text) is mixed into the key that signs the sign-in cookie.

### How it differs from the server version

Vercel runs no schedule and keeps no ordinary files, so:

| | Server version (this PC or the department's server) | Online version (Vercel) |
|---|---|---|
| Starting a check | Schedule (10:00, 13:00, 16:00, final 17:30) or **Run check** | **Run check** only: the page sends the portals to the server in groups of 8, five groups at a time, and puts the results together. Keep the tab open until it finishes (about 5 to 10 minutes) |
| Where the news, results and decisions are kept | Files in the `data` folder | Vercel Blob (private), shared; or the browser, if Blob and a password are not set up |
| Excel report | Saved on the server; photos included | Made on request and **downloaded** to the computer; no photos |
| Photos, e-mail, automatic cleanup, schedule | Yes | Not available |
| Portals that block ordinary requests | Read through a browser | Marked Not checked (there is no Chrome on Vercel) |

How it works: `api/index.js` is the function (`server/serverless.js`), `vercel.json` sets its time limit (60 s), the Mumbai region
and the build (`web`, built with `vite build --mode serverless`). The matching, crawling and report code is the same as the server's.
A group of portals is limited to about 38 s, so it always finishes inside the limit; a portal that needs longer is marked
Not checked and is tried again at the end of the check. Stored files are gzipped JSON under `tracker/` (`server/cloudStore.js`).

### Limits to know

- Vercel's free (Hobby) plan is meant for personal, non-commercial use; check whether it fits your use.
- Free Blob allowance per month: 1 GB stored, 2,000 writes and listings, 10,000 reads, 10 GB transfer. If it is exceeded, Vercel
  blocks the storage for up to 30 days instead of charging. Normal daily use of one office is well inside it.
- If two people change the same day's news or decisions within a few seconds of each other, the later save wins.
- The portals are read from Vercel's servers, so a portal that blocks data-centre addresses shows as Not checked even though it
  opens from an office computer.
- Keep the browser tab open during a check: closing it stops the check, and the partial work is lost.
- Vercel's own Password Protection is not part of the free plan; `APP_PASSWORD` is the tracker's own password. Everyone shares it.

Test it with `npm run test:serverless` (builds the online page and clicks through it against the function, with browser storage and
with shared storage; the Blob store is imitated in memory).

## For developers

```
server\    engine and API (Node.js, CommonJS)      web\src\   React source (build: cd web && npm install && npm run build)
seed\      portal list and the 30 Nov pilot results, copied to data\ on first start
tests\     run-tests.js (engine + API), ui-test.js (browser click-through), fake-portals.js
```

### Getting the code from GitHub

The repository holds the source, the built web page (`web/dist`), the seed data and the tests. The libraries and the `data` folder
are not in it. After cloning:

```
npm install                       # the engine's libraries
node server/index.js              # starts the tracker on http://localhost:8080/  (sign in with the button)
cd web && npm install && npm run build    # only if you change the page (web/src); web/dist is already built
npm test                          # engine checks, then the browser click-through (needs Chrome or Edge)
```
