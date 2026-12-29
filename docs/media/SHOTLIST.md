# Shot list

Screenshots and clips the README references (and the website reuses). Each is captured
from the macOS app in demo mode, so only made-up data is visible: instances `eu-prod`,
`us-prod` and `staging`, links to example.com. Never capture a real server.

## General rules

- **Start the demo:** `make demo` follows the system's appearance, and
  `macos/scripts/demo.sh -NSRequiresAquaSystemAppearance YES` is light whatever the
  system's. The app has no dark switch of its own (`-AppleInterfaceStyle Dark` and
  `-NSAppearanceName` don't work), so dark shots need the system in dark mode. The demo's
  read state and notification state are written fresh each run and removed on quit, so
  every run starts the same way. A new critical alert (`CheckoutLatencyHigh`, us-prod)
  fires 45 s in, and `CardAuthorisationsFailing` resolves after 2.5 minutes.
- **Make things happen now** (from another terminal while the demo runs):
  - `curl -X POST 'http://127.0.0.1:8790/demo/fire?count=1'`: new critical alerts
    (`count=4` for a summary notification).
  - `curl -X POST http://127.0.0.1:8790/demo/resend`: resend the newest firing alert.
  - `curl -X POST http://127.0.0.1:8790/demo/resolve`: resolve the newest firing alert;
    `/demo/flap`: add one that fired and resolved four times in the last hour. To watch
    resolved cards leave Live, start with `macos/scripts/demo.sh -liveGraceSeconds 30`.
  - `curl -X POST http://127.0.0.1:8790/demo/remind`: every pending reminder comes due.
    Without it, the reminder on `CertificateExpiringSoon` (eu-prod) comes due 90 s in, and
    `BackupJobFailed` (eu-prod) keeps one pending.
- **Appearance: both.** Every still is taken twice, light as `<name>.png` and dark as
  `<name>-dark.png`, in the same state: same steps, size, view, selection and data. With
  the system in dark mode, run a shot's steps from a fresh demo once with
  `-NSRequiresAquaSystemAppearance YES` (light) and once without it (dark). The website
  shows the dark one in a dark page, and the light one when there is no twin. Clips stay
  light; a dark page shows the clip's dark still instead. The hero tour
  (`achtung-demo.gif`) was recorded in dark mode and stays as recorded. The stills only
  the README uses (`account`, `reminded`, `sign-in`, `update`, `pod-memory-oom`) have no
  dark twin yet.
- **Window:** 1440 × 795 points for the main window, stills at 2× (2880 × 1590 pixels):
  as high as the Mac mini's screen allows. Shots taken over a palette or a help panel
  are 796 points (1592 pixels). Nothing else on screen: hide the Dock and other windows,
  use a plain desktop. Capture the window with its shadow off (`⇧⌘4`, Space, ⌥-click),
  except the notification shot, which needs a region of the screen.
- **Stills:** PNG, at most 1 MB each (`pngquant` or `oxipng` if larger).
- **Clips:** 5 to 15 s, one action each. Record an MP4 (H.264, 30 fps), and make the GIF
  from it at 960 px wide, 12 to 15 fps, at most 3 MB. The README embeds the GIF; keep the
  MP4 beside it under the same name.
  ```bash
  ffmpeg -i search.mp4 -vf "fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer" search.gif
  ```
- Animated features also get a PNG still under the same name (`search.png` next to
  `search.gif`) for the website.

## Shots

| File | Shows | Steps |
|---|---|---|
| `achtung-demo.gif`, `.mp4` | The 43 s tour. **Exists**, keep. | — |
| `home.png` | Home: the three Alertmanager tiles (eu-prod with a delivery warning and a healthy IRM heart, us-prod with the IRM heart missing, staging without IRM), then silences ending soon, noisiest and longest firing. | `make demo`, wait until the tiles load. Home opens first. |
| `alert-detail.png` | A channel's list with one alert open: summary, description, link buttons, labels one per row, and on the right the events and the alert's other occurrences. Copy for Agent visible. | Sidebar: eu-prod › platform, open `KubePodCrashLooping` (it has a description and an earlier occurrence two days ago). |
| `resent.png` | A resent alert: circular arrow in the list row, "Resent 14:05" pill in the header. | The scenario already has resent alerts (anything firing for over an hour, e.g. eu-prod › payments › `PaymentsQueueBacklog`). For a fresh one, `curl -X POST http://127.0.0.1:8790/demo/resend` resends the newest firing alert; wait up to 30 s and open it. |
| `live.png` | Live: a queue of collapsed one-line cards from several channels with one card expanded: `IngressRequestVolumeHigh`, an alert that flaps, with its earlier occurrences and "5× since …" under its buttons, then its annotations, beside the 24-hour timeline with markers and severity bars. The coffee break is **not** showing (there are unread cards). | Sidebar: Live, about a minute in (after `CheckoutLatencyHigh` fires). Click the third card to expand it, so two collapsed ones stay above it, then scroll to the top. Hover nothing. |
| `live-resolved.png` | Resolved alerts stepping back in Live: two critical alerts firing on top, then the "Resolved" line and two grey cards, `ProbeSuccessRateLow` with "4× since …" and one resolved just now. | Fresh demo, straight to Live, Mark All as Read (⇧⌘K), then before `CheckoutLatencyHigh` fires at 45 s: `/demo/fire?count=3`, `/demo/resolve`, `/demo/flap`. Pointer outside the window. **Both are 1× (1440 × 795 pixels):** the Mac mini's display had no 2× mode on when they were taken; retake them at 2×. |
| `silence.gif` (+ `.png`, `.mp4`) | Silence button's menu → pick 4h → header shows "Silenced until …" → the Silenced menu with Change and End Silence. Still: the open menu. | Open us-prod › platform › `TargetDown`, click the silence button's arrow, pick 4h, then open the Silenced menu. |
| `home-silence.gif` (+ `.mp4`) | A Home tile → the Alertmanager's alerts by severity → tick two → "Silence 2 Selected…" → confirmation → result above the list. | Home, click the eu-prod tile, tick two warnings, click Silence 2 Selected…, confirm. |
| `search.gif` (+ `.png`, `.mp4`) | ⌘F, typing `api`, then `namespace=prod` turning into a token, results from several channels (eu-prod › payments, us-prod › checkout) with their channel; Return opens one. Still: results with the token. | Live or any channel, ⌘F, type `api `, then `namespace=prod ` (the space finishes the token). |
| `shortcuts.png` | The keyboard shortcuts help over Home: the dimmed window and the panel with Navigation, Command Palette, Search, Alerts and App. | Home, then ⌥? (Option and the key that types `?`), or Help › Keyboard Shortcuts. |
| `command-palette.png` | The command palette over a channel: `plat` typed, the `platform` channels of eu-prod and us-prod with the matched letters in bold and their unread counts. | Sidebar: eu-prod › payments. ⌘P, type `plat`. |
| `notification.gif` (+ `.png`, `.mp4`) | A banner for a new critical alert, hover → Options → Mark as Read / Silence 1h … 1w, then clicking the banner opens the alert. Still: the banner with Options open. | Make sure notifications are on in Settings (allow when macOS asks). Close the window (app stays in the menu bar), then `curl -X POST 'http://127.0.0.1:8790/demo/fire?count=1'`. Capture the top-right screen region. **No dark twin yet:** on the Mac mini a system notification (new iCloud terms) holds the banner's place and isn't ours to dismiss. |
| `menu-bar.png` | The bell menu: unread critical count, newest critical alerts, Mark Critical Alerts as Read, Pause Notifications. | Start the demo with `-simulateUpdate up-to-date` too (a Debug build's menu otherwise says it can't update itself), fire five, wait a minute (`CheckoutLatencyHigh` too), click the bell. The menu follows the system's appearance, not the app's, so the light shot needs the system in light mode. Capture the menu's window (`screencapture -o -l <its window id>`) and crop its shadow off. **The light still is stale:** it predates Check for Updates; retake it when the screen behind the menu is clear (a window capture renders the light menu flat grey). |
| `remind-me.png` | An alert's details with the Remind Me popover open under its button: the presets with the time each means, the date and time picker. The presets depend on the hour (Later Today and This Evening are gone late in the evening). | `macos/scripts/demo.sh -NSRequiresAquaSystemAppearance YES`, wait 90 s, Home › Longest firing › `CertificateExpiringSoon`. For the second reminder in its history: ⇧⌘R, Tomorrow Morning, then `curl -X POST http://127.0.0.1:8790/demo/remind`. Then ⇧⌘R again (or the Remind Me button) for the popover, which is a window of its own: `screencapture -o -l <its window id>` captures the main window with it. |
| `pod-graphs.png` | An alert about a pod with its CPU and memory graphs side by side under the summary and the buttons: CPU over the last 3 hours climbing to the limit, memory steady under its limit, the requests and limits as dashed lines, "Fired" marked at the right of both. | `macos/scripts/demo.sh -NSRequiresAquaSystemAppearance YES`, wait until `CheckoutLatencyHigh` fires (45 s), open us-prod › checkout, then hide the sidebar (the graphs go side by side once each gets 340 points). Hover nothing. Other graphs in the demo: eu-prod › payments › `PaymentsQueueBacklog` (two containers with a legend). |
| `disk-space.png` | An alert about a node's filesystem with its space graph under the summary and the buttons: the used space over the last day climbing steadily toward the size line, "Fired" marked near the right, "/var/lib/containerd on worker-07:9100 · last day" and "85% used · 27.8 GiB free · Full in about 13 hours at this rate" under the title, "Used" and "Size 197 GiB" in the legend. | Demo as above, eu-prod › platform › `NodeFilesystemSpaceFillingUp`, then hide the sidebar. Hover nothing. The other disk graph: us-prod › platform › `KubePersistentVolumeFillingUp`, a PVC's sawtooth of compactions, nearly full, with no estimate. |
| `pod-memory-oom.png` | A crash-looping pod's graphs one under the other: memory climbing to its 256 MiB limit three times, a cross at each OOM kill, "OOM-killed 3×" in the legend, "No data after …" where the pod was replaced. 2880 × 1590. | Demo as above, eu-prod › platform › `KubePodCrashLooping` (turn off Unread only to find it), then scroll the detail so both graphs show. Hover nothing; hovering a cross shows "OOM-killed" in both graphs' readouts. |
| `reminded.png` | An alert whose reminder came due: unread again, "Reminder 22:21" pill in the header, "Reminder set" and "Reminder" in its history. | The demo's `CertificateExpiringSoon` (eu-prod › platform) has a reminder that comes due 90 s in; open it from Home › Longest firing after that. |
| `sign-in.png` | The sign-in screen in the main window: "Sign in to Achtung", the server's address, how to get an invite code, the code and name filled in (made up), Sign In enabled. In the README's "Who did it, and signing in". 2880 × 1590. | `macos/scripts/demo.sh -signedOut -NSRequiresAquaSystemAppearance YES`. Type any 16-character code (`7KQ2-M9XD-4TPA-W3HN`) and the name `Alex Example`; the name is prefilled with the Mac account's, so replace it. Don't press Sign In. |
| `account.png` | Settings › Account: name and this Mac, the devices (Alex's MacBook Air with Revoke, Alex's iMac as this Mac), an "Add a Device" code with Copy, Sign Out of This Mac. | `macos/scripts/demo.sh -NSRequiresAquaSystemAppearance YES` (starts signed in as Alex Example), Settings (⌘,) › Account, Add a Device…. The Settings window alone: `screencapture -o -l <its window id>`. |
| `who-did-it.png` | An alert's history naming who silenced it: "Silenced …, Until …, By Alex Example" under the resends, the header "Silenced until …". 2880 × 1590. | Demo as above, eu-prod › payments › `PaymentsQueueBacklog`, Silence 1h. (`BackupJobFailed` in eu-prod › databases has one by Grace Example from the scenario.) |
| `update.png` | The toolbar's "Update Available" pill with its popover open: version, published, size, What Changed, Skip / Later / Install and Relaunch. In the README's Updates section. 2880 × 1592: the window as high as the Mac mini's screen allows. | `macos/scripts/demo.sh -NSRequiresAquaSystemAppearance YES -simulateUpdate available`: the made-up update is found a second after launch and the popover opens by itself. Nothing is downloaded; Install and Relaunch only plays the progress. The popover is a window of its own: `screencapture -o -l <its window id>` captures the main window with it. |
| `notification-routing.png` | The Notification Routing window (Window menu): destinations with a green (payments-oncall), yellow (platform-alerts, "Held until …") and red (ci-builds, HTTP 404) dot, the six routes with their weekly counts (route 5 "matched 7, all taken by an earlier route", route 6 off), the formats, the history (two versions), and route 1 "Payments on call" open as a sentence with the five latest alerts it would have posted. A window of its own, 1200 × 760 points (2400 × 1520 pixels). | `macos/scripts/demo.sh -NSRequiresAquaSystemAppearance YES` (dark: without it, the system in dark), Window › Notification Routing, size the window to 1200 × 760, click route 1. `curl -X POST http://127.0.0.1:8790/demo/notifications-invalid` (again to undo) shows the invalid-file banner after a Refresh (⌘R). Capture that window: `screencapture -o -l <its window id>`. |
| `notification-routing-editor.png` | The same window editing (ADR 0031): the routes with their switches and Add Route, and route 2 "Database replication" as a sentence of fields (channel databases, no severity, `alertname` matches `Postgres.*`, payments-oncall, default card), the two alerts it would have posted, and the card its latest alert would get. 1200 × 760 points. | As above, then Edit in the toolbar and click route 2. Keep the window below the top-right corner, where a notification banner can take the clicks. |
| `notification-routing-review.png` | The Review & Save sheet over the editing window: payments-oncall 9 → 6, the others unchanged, and the file's diff (route 1's severity loses warning) with the unchanged lines folded. Capture the sheet's window: the capture includes the window behind it. | As the editor shot, then click route 1, untick warning, Review & Save…. Cancel afterwards; the demo keeps a save until it stops. |
| `send-alerts-like-this.png` | An alert row's context menu in #payments (eu-prod): Copy for Agent, Remind Me, Silence, and Send Alerts Like This to… (ADR 0031) on `CardAuthorisationsFailing`. The top-left of the main window only, 1000 × 440 points (2000 × 880 pixels), so the menu reads at README width. | Fresh demo (close the Notification Routing window if it reopens), click #payments in eu-prod, right-click `CardAuthorisationsFailing`. A menu is a window of its own, so capture the screen's region: `screencapture -R0,30,1000,440` with the main window at the screen's top-left. Choosing the item opens the editor with route 7 for that alert. |
| `handover.png` **(missing)** | An alert's details with the plugin buttons under the others (Investigate with Agent, and Explain with a Model disabled) and a finished handover's card: summary, findings as text, the Memory dashboard button, "By Demo agent …". | `macos/scripts/demo.sh -NSRequiresAquaSystemAppearance YES`, eu-prod › payments › `CardAuthorisationsFailing`, whose handover ended before the start. Not captured yet: when it was built, system dialogs on the Mac mini covered the window. |
| `handover.gif` (+ `.mp4`) **(missing)** | Clicking Investigate with Agent → "Waiting for Demo agent…" → the spinner with progress lines and Cancel → the result. About 12 s. | Any alert, click Investigate with Agent. `curl -X POST http://127.0.0.1:8790/demo/handover-fail` first makes the next one fail, for the failure line. |
| `handover-note.png` **(missing)** | The sheet for a handover's note over an alert's details: "Investigate with Agent", the line saying who reads it, a note typed in, Cancel and Hand Over. | `macos/scripts/demo.sh -NSRequiresAquaSystemAppearance YES`, any alert, the menu next to Investigate with Agent › Hand Over with a Note…, type "The api was deployed an hour ago. Start with its rollout." The first alert's ended handover (eu-prod › payments › `CardAuthorisationsFailing`) shows a note on its card. Not captured yet. |

The coffee-break animation in the README reuses `macos/Icon/coffee-break/*-small.gif`
(`macos/scripts/render-coffee-break.sh`), so it needs no capture.
