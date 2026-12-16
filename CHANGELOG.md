# Changelog

All notable changes to Beeldkrant. The admin panel shows this file under the Info button.

## 0.13.0 (2026-12-16)

### Added
- Four new layouts for the RSS feed element: **Split** (photo and full story side by side), **Featured** (a lead story with headlines beside it), **Headlines** (a numbered news board without photos) and **Scroll** (all items moving up slowly).
- RSS element options: transition between pages (fade, slide in, rise up, zoom, cut), photo on the left, right or alternating and its width, the date as "2 hours ago", date or time, feed name, author, category labels, a QR code to the full story with a caption, a progress bar, a slow zoom on photos, title lines, an accent colour, photo fit and centred text.
- **Filter and order** for every feed: only items with keywords, leave out items with keywords, not older than a number of hours, only items with a photo, newest first and skip items with the same title. *Save and test* shows how many items the filters left out.
- **Combined** feed type: several RSS and social feeds in one, newest first, each item with the name of its source.
- New placeholders for RSS scenes: `{{content}}`, `{{day}}`, `{{time}}`, `{{ago}}`, `{{author}}`, `{{category}}`, `{{categories}}` and `{{source}}`.
- Tickers fed by a feed can show the time or age of each headline, the feed name and the first sentence of the text.

### Changed
- RSS feeds give the largest picture they offer (media tags, enclosures, iTunes images, `srcset` and lazy-loaded pictures), made absolute, plus the author, categories and full text of each item.
- Duplicate titles in a feed show once (switch off under *Filter and order*).

### Fixed
- Character codes such as `&#8217;` and `&eacute;` in feed titles and texts show as the character, and a feed that escapes twice no longer shows `&lt;` as `<`.

### Security
- Feed pictures and links are only used when they are http(s) addresses; QR codes in RSS elements only point to http(s) links.
- RSS feeds are capped at 5 MB, 20 seconds and 500 items, and cleaning their HTML no longer slows down on texts full of unclosed tags.

## 0.12.0 (2026-12-16)

### Fixed
- **Stable video playback.** Videos recover by themselves from stalls, freezes and network or decode errors (play again, reload where they were, then give up so the scene moves on instead of hanging). A scene stays hidden until its videos can play (at most 4 s), so it no longer opens on black. Video carousels buffer the next video while the current one plays, so there is no black gap between videos. Background videos and finished players are released, so the renderer no longer runs out of video decoders after hours on air. A frozen live stream reconnects after 15 s.
- Uploaded MP4 and MOV videos are made web-ready in the background: a file with its index at the end is rearranged for streaming (no quality loss), and HEVC/H.265, 10-bit, 4:2:2, ProRes or PCM audio that Chromium cannot play are converted to H.264 with AAC. The original is kept when that fails. `BK_VIDEO_PREP=off` turns this off.
- Chromium no longer slows down timers and video of the renderer page, and gets a larger media cache. `BK_CHROMIUM_FLAGS` adds your own flags.

### Security
- Restoring a backup, downloading one, testing and changing the external backup location are now for admins only. Users with the *Backups* permission can still make, schedule, list and delete backups. A restore replaces the user accounts and the application itself, so it was a way to become admin.
- A saved password of the external backup location or of an IP camera is no longer sent along when the server address is changed without typing it again.
- The update service only takes a restored application from its own folder and installs packages without running their install scripts as root.
- Uploads are judged by their file extension only; an HTML page sent as an image was stored and served as a page. Media files are served with `nosniff` and a sandbox policy.
- Web page elements only accept `http://` and `https://` addresses; a `javascript:` address ran inside the admin panel. Saved items with such addresses are refused.
- Every answer has `X-Content-Type-Options`, `X-Frame-Options` and `Referrer-Policy` headers. The session cookie is `Secure` when the panel is reached over HTTPS.
- Stream keys and camera passwords are masked in the output and camera logs.
- Changing your password, or an admin setting a new one, signs out the other sessions of that account. The login brake also counts wrong passwords per address over all user names, and parallel attempts can no longer slip past it.
- `data.json` and the backups folder are only readable by the service user (existing installs too).
- Updated packages: Express 5, multer 2.5, basic-ftp 6.2.6 (fix advisories for multer, body-parser and basic-ftp), hls.js 1.7.5 and node-ical 0.27.7.

### Changed
- Faster under load: changes to the database are written together in one go instead of one write per change, password checks no longer block the server, the program check behind the stream status is cached and feeds that several players ask for at the same moment are fetched once. This keeps the stream relay steady while the panel is in use.
- A YouTube or Facebook output that keeps failing makes at most one new live broadcast per 10 minutes instead of one a minute, which used up the platform's API quota.
- The admin panel is sent compressed and pauses its status updates while its tab is in the background; the dashboard no longer fetches every playout every 3 seconds.
- A hanging camera connection is killed after 4 s, so the camera can start again.

## 0.11.0 (2026-11-21)

### Added
- **Proxmox CT template**: every release now has a Debian 13 container template with Beeldkrant installed, `beeldkrant-debian-13-amd64.tar.zst`. Add it in Proxmox under *CT Templates → Download from URL* with `https://github.com/rhisijmuiden/TV-Channel-Generator/releases/latest/download/beeldkrant-debian-13-amd64.tar.zst` and create containers from it. Each container makes its own one-time admin password on its first boot. Built and boot-tested by a GitHub Actions workflow when a release is published (`build/lxc/`).
- The **console login screen** shows the admin panel address, the user `admin` and the one-time password, so a new container shows them in the Proxmox console without logging in. The message after logging in on the shell shows them too, and the new `beeldkrant-info` command prints them at any time.
- **First-run setup** in the admin panel: after choosing a password, the admin of a new installation sets the panel name, server address and port, time zone, date language and release channel, with links to the next steps. It can be skipped.

### Changed
- The Debian 13 installer works on a physical machine, a VM and a system container (LXC, Incus), only shows its steps and ends with just the address, the user name and the one-time password. The full log is in `/var/log/beeldkrant-install.log`; `VERBOSE=1` shows everything. It refuses Docker-style containers without systemd with a clear message.
- Inside a container the installer installs the Intel and AMD VAAPI drivers when a GPU is passed through but `lspci` cannot tell which (`GPU=all`).

## 0.10.0 (2026-10-20)

### Added
- Six new elements for scenes, in a new *Live data* group of the editor toolbar and in *Media*:
  - **Agenda**: upcoming appointments from a calendar, as a list by day (Today, Tomorrow, …) or as *Now and next*, a room sign that shows whether a room is free or busy.
  - **Departures**: a live departure board for a train station or a bus, tram or metro stop, with delays, platform changes and cancelled trips. Search the stop by name in the editor; times come from [Transitous](https://transitous.org) (free, live times for the Netherlands and much of Europe), or from another MOTIS server under *Settings → Application → Data sources*.
  - **Social feed**: the newest Instagram or Facebook posts with their photos, one at a time, as a grid or as a list.
  - **Live stream**: a YouTube video or channel, a Twitch channel, an HLS stream (`.m3u8`) or a direct video address, live on air. It reconnects by itself.
  - **Countdown**: counts down to a date and time (then shows a closing text) or to a time every day, as blocks with units or as one line.
  - **QR code**: a scannable code for a link or text, in your own colours with a caption. In an RSS scene `{{link}}` gives a code for every feed item.
- *RSS feeds* is now **Feeds**, with a type per feed: RSS or Atom, an iCal calendar link (Google Calendar, Outlook and others, repeating appointments included), an Outlook / Exchange mailbox or room through Microsoft Graph (uses the Entra app; needs the `Calendars.Read` application permission), an Instagram professional account or a Facebook page of a linked Facebook account. Every type also works in tickers, RSS elements and scene templates.
- *Save and test* in the feed dialog also works for a new feed.
- Countdown, agenda and departure board texts follow the date language under *Settings → Application* (English, Dutch, German or French).

### Security
- Instagram access tokens never go back to the browser; Beeldkrant renews them by itself while the feed is in use. Private Outlook appointments show as "Private appointment", without their place or text.

## 0.9.0 (2026-10-18)

### Added
- Release channels under Info → Software update: **Stable** gets only published releases (GitHub releases with a `vX.Y.Z` tag) and is the default; **Test** gets every change as soon as it is merged. The update check, the update notice, *Update now* and the `update` command all follow the chosen channel. As long as no release has been published, Stable follows the latest changes.
- Switching from Test back to Stable never installs an older version: Beeldkrant stays on its version and moves over with the next stable release.
- Both installers install the newest release by default; the Debian installer takes `BEELDKRANT_CHANNEL=test` to install the latest changes instead. `BEELDKRANT_REF=<branch>` still pins a branch and overrides the channel.

## 0.8.0 (2026-10-17)

### Added
- Build My TV Station support (station contract version 1, all optional): `GET /healthz`, a service token for the API (`BK_SERVICE_TOKEN`, sent as `Authorization: Bearer`), serving everything under a base path (`BK_BASE_PATH`, e.g. `/channel1`), a public address for absolute links (`BK_PUBLIC_URL`) and trusted reverse proxies (`BK_TRUSTED_PROXIES`).
- The `beeldkrant-station` command sets these up, can give the user admin a new one-time password (`--reset-admin`) and writes `/var/lib/beeldkrant/station.json`. Both installers and `update` install it.
- Tests (`npm test`).

### Fixed
- A request that came through a reverse proxy on the same machine (it carries `X-Forwarded-For`) no longer counts as coming from the machine itself, so it cannot read the player data without a login.

## 0.7.1 (2026-10-17)

### Added
- Installer for a Debian 13 machine, VM or VPS (`install/debian.sh`): installs everything without questions, with optional Intel or AMD VAAPI drivers, and prints the admin address and one-time password. Build My TV Station uses it to put Beeldkrant in a virtual machine.

### Changed
- The systemd unit of Beeldkrant now lives in `deploy/beeldkrant.service`, shared by both installers.

## 0.7.0 (2026-10-17)

### Added
- Users and roles under Settings: add, edit, disable and remove users. Three roles: Admin (everything), User (only the parts you switch on: playouts, media, schedule, outputs, application settings, backups) and Read only (can look at everything, change nothing).
- Microsoft Entra SSO under Users and roles → Configure SSO: tenant, app and secret with a configuration test, the redirect URI to copy, sign-in with Microsoft per user, accounts created on first sign-in with a default role, role mapping from Entra app roles, and adding people straight from the Entra directory.
- Security under Settings: require MFA per user (or for everyone or all admins) with an authenticator app, a QR code to set it up and 8 recovery codes; reset a user's MFA. Users can turn MFA on under their account.
- Password policy: minimum length, special characters, upper and lower case and an expiry period. It does not apply to users who sign in with Entra SSO.
- Sign-in is paused for a while after 5 wrong passwords.

### Changed
- Existing editor accounts become User (everything except settings and backups) and viewer accounts become Read only.

## 0.6.0 (2026-10-17)

### Added
- IP cameras under Media management: add RTSP, RTMP, RTMPS and RTP cameras with a user name and password, RTSP over TCP or UDP, "Ignore SSL errors" for RTMPS, and an optional SDP description for RTP.
- Test connection: shows what the camera sends (codec, resolution, frame rate, audio) or a clear reason why it fails (refused, wrong password, unknown path, SSL error, no answer).
- Live preview of each camera with its state, frame rate and log; camera cards show a recent picture.
- IP camera element for scenes: the camera live on air, in any size and position (full screen or picture-in-picture). Cameras of the playout on air stay connected, so a camera scene starts with a picture straight away, and reconnect by themselves when a camera drops.

## 0.5.0 (2026-10-17)

### Added
- Photo carousel element: several photos in one place, one after another, with a time per photo, a transition (fade, slide, zoom or cut) and a fixed or random order. Add photos from the media folders and change the order by dragging or with the arrows.
- Video carousel element: several videos back to back, in a fixed or random order, with or without sound.
- RSS feed element: a whole feed on a scene with photos, titles, text and dates, as a list, a grid or one item at a time, page by page.
- Number of items per RSS feed (default 10), used by RSS elements, RSS scenes and tickers; the feed test shows the items with their photos.
- Upload panel under Media management: upload many files at once and follow each one with its progress, speed and time left, cancel or retry it, and keep working in the panel meanwhile.

### Changed
- The scene editor has a new look: a clear top bar with Scenes, Overlays and Playout settings, buttons with icons, scene thumbnails, a layer list with show/hide and lock, and an "Unsaved changes" marker.
- "Move on: when the media has played" also waits for a full round of a carousel and all pages of an RSS element.

## 0.4.0 (2026-10-17)

### Added
- Several outputs at the same time: RTMP/RTMPS/SRT servers, YouTube and Facebook, each with its own switch, state, bitrate, log and reconnect. The stream is encoded once per playout and copied to every output.
- YouTube and Facebook accounts connected with a code (google.com/device, facebook.com/device): Beeldkrant creates the live broadcast or live video when an output starts and ends it when it stops. Stream keys still work as an alternative.
- Outputs → Routing: choose per output whether it sends the schedule or a fixed playout, in a matrix of playouts and outputs, with an overview of the playouts on air. Each playout on air runs its own renderer and encoder.
- Clone a playout with all its scenes, overlays, ad blocks and music, from the playouts list or the editor, for example to make a clean feed.
- Screenshots of every part of the panel in the README.

### Changed
- An existing stream destination becomes the output "Main stream" after the update.

## 0.3.0 (2026-10-17)

### Added
- Menu in sections: Dashboard (with Statistics), Playouts, Media management, Schedule, Outputs and Settings (Application, Backups), with an Info button at the bottom left.
- Statistics page with load, CPU, memory, outgoing stream and network traffic in Mbit/s and free disk space, with charts of the last 15 minutes.
- Media management overview, Video, Audio and Ads views across all folders, and an Ad marker for files.
- Input streams page for Icecast/Shoutcast streams, with listening, editing and where each stream is used.
- Settings → Application with the server address and web port.
- The update asks to make a local backup of the application and database first, optionally with the media.

### Changed
- Theme and password moved to your account page (click your name at the bottom of the menu).

## 0.2.0 (2026-10-17)

### Added
- **System** menu in the admin panel with **Info** and **Backups**.
- Info shows the version, build, build date and this changelog, and lets you check for a new version by hand. When a new version is available it shows what that version brings.
- Backups of the application, the database and the media (all folders and files), in one archive or in a separate archive per part.
- Scheduled backups on chosen days and a time, and a Back up now button.
- External backup locations: FTP, FTPS and SCP/SFTP, with a connection test and a number of backups to keep.
- Restore a backup from this server or from the external location, choosing which parts to put back. Backups on this server can be downloaded.
- `update` command in the container shell and an update button with a daily check in the admin panel.
- Configurable panel name and a light, dark or automatic theme per user.
- Folders and subfolders in media management, also in the media pickers of the scene editor.

## 0.1.0 (2026-10-16)

### Added
- First release: playouts with a resolution, scenes with text, image, video, ticker, clock, weather, web page and box elements, overlays, transitions, RSS scenes, ad blocks, background music, a weekly schedule and RTMP/SRT output.
- Proxmox VE installer that creates a Debian 13 LXC container.
