# My LinkedIn Feed for Feeder

An experimental browser extension that saves posts from selected LinkedIn sources locally and displays them in a two-column workspace on the Feeder reader page.

> [!WARNING]
> LinkedIn prohibits extensions that scrape or automate activity on its site, and using this extension may lead to account restrictions. See [LinkedIn's policy](https://www.linkedin.com/help/linkedin/answer/a1341543).
>
> The main risk is the checks, which open LinkedIn pages on your behalf. The author's account received a LinkedIn warning about accessing a large amount of profile data. That happened on an earlier version, which checked every source once a day — 32 pages per check for 10 profiles and a group — and ran in two browsers.
>
> Since 0.9.7 the checks are much smaller. **Automatic checks are off until you turn them on.** Once on, each source is checked about every three days, a session opens at most 6 pages and a day at most 12, only between 08:00 and 23:00, with 30 to 90 seconds between pages and one or two screens of scrolling per page. If LinkedIn answers with a sign-in, CAPTCHA or checkpoint page, the extension stops checking for 72 hours.
>
> Lower volume is not permission. LinkedIn's [User Agreement](https://www.linkedin.com/legal/user-agreement) (section 8.2) still prohibits this, and an account that has already been warned can be restricted further. Follow few sources, use the extension in one browser only, and after any warning start slowly: one session a day, profile `posts` pages only and no home feed, for a week or two. Stop altogether at any new warning. Opening an activity page and scrolling through it yourself opens no additional pages.

![The LinkedIn panel on the Feeder reader page, showing example posts](docs/screenshot.png)

## Install

### Firefox

1. Download the `.xpi` file of the [latest release](https://github.com/Spyro7883/linkedin-feeder/releases/latest). It is signed by Mozilla.
2. In Firefox 140 or later, open `about:addons`, select the gear icon, then **Install Add-on From File**, and choose the downloaded file.
3. Open the extensions menu and select **My LinkedIn Feed for Feeder**.

The add-on stays installed when Firefox restarts. It does not update automatically: to update, install the `.xpi` of a newer release over it. Sources, saved posts, read state and stars are kept.

### Firefox, from this folder

To try changes to the code, load the folder as a temporary add-on:

1. Open `about:debugging#/runtime/this-firefox`.
2. Select **Load Temporary Add-on**, then choose `manifest.json` from this folder.
3. Open the extensions menu and select **My LinkedIn Feed for Feeder**.

Firefox removes temporary add-ons, together with their saved sources and posts, when it closes. After restarting Firefox, load the extension again and import the latest automatic backup; see Backups below. **Reload** in `about:debugging` keeps the saved data.

Before moving from the temporary add-on to the signed add-on, export the source list and verify the backup file exists. Import that file into the signed add-on: they use different IDs and do not share storage automatically. Do not remove the temporary add-on until you have confirmed the imported list.

### Signing your own Firefox package

Release Firefox requires an add-on signed by Mozilla. To prepare an unlisted package for self-distribution, run `python build_firefox.py` from this folder. It creates a ZIP in the `outputs` folder two levels above this one. Submit the ZIP to the Mozilla Add-ons Developer Hub using the **On your own / unlisted** distribution option, then download and install the signed `.xpi` after Mozilla approves it. The unsigned ZIP is not directly installable as a permanent Firefox add-on. An unlisted submission is not publicly listed, but Mozilla receives the extension source for review.

The build assigns a stable Firefox add-on ID in the package, without changing the temporary add-on's manifest. Keep that ID stable for future signed versions. The ID in `build_firefox.py` (`FIREFOX_ID`) belongs to this project's own signed add-on, and Mozilla accepts each ID from one account only. To sign your own copy, first replace it with a new ID, such as a new UUID in braces, and keep that one for your later versions. Update the version before rebuilding and signing a subsequent release. An unlisted version has no automatic update service configured; future versions must be signed and installed again.

### Chrome or Edge

1. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge.
2. Turn on **Developer mode** and select **Load unpacked**.
3. Select this extension folder and open it from the extensions menu.

The extension is used in Firefox and Chrome. An unpacked extension stays installed when the browser restarts. Edge uses the same steps, but the extension has not been tested end-to-end there.

## Use

1. Sign in to LinkedIn in the same browser.
2. Open the extension and add a LinkedIn URL, such as a profile (`https://www.linkedin.com/in/example/`), a group (`https://www.linkedin.com/groups/123/`), or a company (`https://www.linkedin.com/company/example/`). The extension uses the name from the page title when available; otherwise it shows a label derived from the URL.
3. Select **Check now**. **Check automatically** is off until you turn it on; leave it off and check by hand if you prefer, as explained in the warning above.
4. Open or reload `https://feeder.co/reader` and select **LinkedIn** in the sidebar. If the sidebar cannot be detected, a floating LinkedIn button appears instead.

![The extension menu with example sources](docs/menu.png)

You can also open a selected person's LinkedIn activity page and scroll through it to collect recognized posts.

## Backups

In Firefox, changes to sources, saved posts, read status or stars are grouped and saved at most once per hour in `Downloads/linkedin-feeder-backups`, in one file for each day of the week: `automatic-backup-1-monday.json` to `automatic-backup-7-sunday.json`. During a day, each save replaces that day's file; a week later, the same day replaces it again. The folder therefore holds the last seven days of use, and the extension never deletes a file. The first automatic backup is scheduled within an hour of loading the extension with data. Firefox may still show each hourly save in its download history. The popup reports success or failure and the file name. Files include source URLs, post text, read state and stars, so keep them private. Files named `automatic-backup-<date and time>.json` were written by earlier versions, one per installation; delete them once you no longer need them.

Changes since the last backup may be lost if the temporary extension is removed or Firefox closes before the next backup. Use **Export backup** for an immediate copy before closing Firefox.

A new installation starts without data and saves no backup until it has sources or posts. Import your backup before adding sources: otherwise the next save replaces that day's file with the shorter list. The files of the other six days are kept.

After reinstalling, select **Import backup** and choose the most recent file, usually today's or yesterday's. Imports merge sources and posts. Existing posts keep their current read or unread state and star; newly imported posts use the backed-up ones. Up to 500 posts are retained; when there are more, the oldest by estimated publication date are dropped, except starred posts. A reaction or comment counts from when it was found, if that is later: a followed person may react today to an older post. Backups with up to 2000 posts, written by versions 0.9.1 to 0.9.4, can still be imported; only the newest 500 are kept. Source-only version 1 backups remain importable. **Export backup** also provides a manual copy. This is not cloud sync. Automatic backup starts only after the updated extension is loaded and Firefox grants its downloads permission. In Chrome and Edge, automatic backups work too: the background service worker cannot create the backup file itself, so a hidden extension page (`offscreen.html`) creates it, and closes once the file is downloaded. Chrome writes its own files, `automatic-backup-chrome-1-monday.json` to `automatic-backup-chrome-7-sunday.json`, so with the extension in both browsers, one never replaces the other's backup of the day. That page and its `offscreen` permission are Chrome-only and are left out of the Firefox package.

## Automatic checks

Automatic checks are off until you turn on **Check automatically** in the extension menu. Nothing is checked on its own before that, on a new installation or after an update.

Once they are on, checks run in small sessions rather than going through the whole list at once:

- **One source about every three days**, give or take twelve hours. A profile is three pages (posts, reactions and comments), a group or company one page.
- **At most 6 pages per session** and **at most 12 pages per day**, counted on the local day. These limits are absolute: a longer list is not checked faster, the sources simply stay due and the cycle gets longer by itself. The sources waiting longest go first.
- Sessions run **between 08:00 and 23:00** local time, two to five hours apart, so about two a day.
- **30 to 90 seconds between pages** and 3 to 6 seconds between scrolls. A source page is scrolled one or two screens after its first posts appear.
- A session does not start while you have a LinkedIn tab open, or within ten minutes of your own use of LinkedIn. Only one check runs at a time.
- When a list has no schedule yet — a new installation, an update, or a restored backup — it is spread over one cycle instead of being checked all at once.

**If LinkedIn asks for a sign-in or a security check**, the extension stops. A check tab that reaches a checkpoint, authwall, sign-in or security address, or a page titled as unusual activity or a CAPTCHA, cancels the rest of the session and stops all checks for **72 hours**. The extension menu shows the reason and the time it ends, and **Check now** is turned off until then. There is no way to cut the stop short.

**Check now** starts one ordinary session: the sources waiting longest, at most 6 pages, counted against the same 12 per day. It works while automatic checks are off, and it is refused while the checks are stopped or once the day is full. If nothing is strictly due it checks the sources waiting longest anyway, but never one already checked within the last day. The home feed stays a session of its own.

**Missed checks are not made up for in a burst.** Nothing runs while the browser is closed or the laptop asleep; a source stays due, because it is only marked checked once its pages have been opened. After the browser starts, the extension waits two to ten minutes before anything runs. A backlog drains at the same 12 pages a day, so catching up can take several days, and the cycle stretches from three days to four or more. A missed home feed runs on its own at the next opportunity, never doubled up.

The extension opens one inactive tab at a time and closes it when done. A page with no recognizable posts is closed after about 30 seconds; once posts appear, a source page is given about a minute and the home feed two minutes. Pages that do not load recognizable posts, including pages requesting sign-in, are reported as unconfirmed. If you select a tab opened by the extension, it stays open. If the browser interrupts a session, the page being checked counts as unconfirmed; if the browser restores that page's tab after a restart, the extension leaves it open, as by then its ID may belong to another tab. The time of the last check is included in backups; the per-source schedule is not, which is why a restored backup is spread over a cycle again.

When at least one profile is followed, the LinkedIn home feed is checked **every three to four days, in a session of its own**, and scrolled two or three screens. Recognized feed items where a followed person commented, reacted, or reposted are labeled with that action. This only includes activity LinkedIn actually displays to the signed-in user and that the extension recognizes; it does not guarantee every reaction or comment. The date shown is the estimated date of the underlying post, not the time of the interaction, which may be unavailable. With only groups or companies followed, the feed is not opened at all.

The extension menu shows how many pages the day has used out of 12, when the next session is due, and the reason and end time when checks are stopped.

In Firefox, the extension requests `tabHide` when it is loaded. Allow that permission, then turn on **Hide check tabs** in the extension menu. Checking tabs are briefly created and then hidden; Firefox may show its own notification the first time. Chrome cannot hide tabs: there, **Hide check tabs** puts each checking tab into a collapsed tab group named **LinkedIn check**, so the tab bar shows only the group's title; select the title to see the tab. If hiding or grouping is unavailable or fails, checks continue with visible inactive tabs. The extension closes its own checking tabs when finished, including tabs LinkedIn redirected to a sign-in or other page. If you selected or unhid a checking tab, it is retained, shown and taken out of the group.

## Limitations and privacy

- The LinkedIn workspace is injected locally into the Feeder page. It is not a native Feeder feed and does not sync to the Feeder mobile app or other browsers. It shows the 50 newest distinct saved posts; **Show older posts** below the list adds 50 more each time, and reopening the panel starts again with the newest. Above the list, **All**, **Unread** and **Starred** choose which posts it shows, as in Feeder; **Unread** shows the number of unread posts, and a post opened from that list stays in it until another tab is chosen. The unread count includes every saved post, shown or not. The panel combines matching post links with their interaction labels, marks a post read when opened, and stores read status locally. Previously saved posts are initially unread.
- The panel takes the colors of the Feeder theme in use, such as Light, Orange, Sand, Dark or Grey, including the theme's own color for links, buttons and the unread dot (orange in Orange, white in Dark and Grey). The extension menu and backup page use the same colors once Feeder has been open in the current light or dark system theme, and follow a theme changed in Feeder; until then, they follow the system theme.
- LinkedIn can change its interface, so detection may fail or miss posts. Checks read posts loaded on an activity page; they scroll only a few screens and do not collect older posts or extract images. Recognized posts and interactions with no visible post identifier can be saved using a local text-based marker. When available, a relative date in the post header is converted into an approximate publication time; otherwise the publication date is marked unavailable and the item is placed after dated posts. Post identifiers are also read from the data LinkedIn includes when a page first loads; for posts loaded later by scrolling, Firefox also lets the extension read them from the card itself. Other browsers do not, so there those posts may have no link. Items without an identifier have no direct post link until LinkedIn exposes a recognized one, and saved items receive their link when they are seen again. Copies without an identifier are matched by their text, including shortened versions. If the text is edited, duplicates can still occur.
- Posts are grouped by day and sorted by a timestamp estimated from their LinkedIn URL or an approximate relative date in the header, using the browser's local time zone. LinkedIn does not document this format; for reposts, the timestamp can refer to an activity rather than the original publication. Posts without a usable timestamp appear under “Date unavailable”.
- Group and company page support is experimental and has not been verified on live pages. A group must be accessible to the signed-in account; joining or following it is not performed by the extension.
- Up to 500 posts, including their visible text, are stored in the browser's extension storage. Removing the extension removes its stored data. Removing a person hides their posts but does not erase their stored copies. Individual posts cannot be deleted from the panel; opening a post marks it read and clears its notification, and the ✓ circle above the post, as in Feeder, marks it unread again. Hover over a post in the list, as in Feeder, to star it or to mark it read or unread with the ✓ button, without opening it. Above an opened post, as in Feeder, the arrows on the left open the post above or below it in the list shown, and the buttons on the right open it on LinkedIn, star it, or mark it read or unread. A starred post is listed under **Starred**, marked ★ in the list, and never dropped to make room for newer posts.
- The extension does not request your password or send extracted posts to a server operated by this project. It accesses LinkedIn using your existing browser session. Its reader adds post content to the Feeder page, so scripts running on that page can access the displayed content. The Firefox signing package declares browsing activity and website content conservatively; the extension opens selected LinkedIn URLs and displays their content on Feeder.
- Checks have been run with a real LinkedIn account in Firefox and Chrome, on versions up to 0.9.6. The smaller schedule introduced in 0.9.7 is covered by the automated tests below but has not yet been run against LinkedIn over a full three-day cycle. Neither guarantees that every post or interaction is found; see above.

## Interaction diagnostics

To troubleshoot a missing reaction or comment, open the LinkedIn feed with an example visible. Then open **Troubleshooting** at the bottom of the extension menu and select **Export interaction diagnostic**. The downloaded JSON contains element structure, counts, and boolean checks; it does not contain names, profile links, post text, or comments. It remains on the device unless you choose to share it.

For a missing regular post, bring it into view and use **Export visible post diagnostic**. It checks source matching, post identifier recognition, whether a matching record is saved, and whether it appears among the 50 newest posts, shown before **Show older posts**. It also reports where a post identifier could be found. It exports boolean values, counts and attribute names, not the contents of the post or profile.

## Tests

Run the background-check tests with Node.js:

```sh
node tests/scheduler.test.cjs
node tests/background.test.cjs
node tests/popup.test.cjs
node tests/capture.test.cjs
node tests/linkedin-page.test.cjs
node tests/post-date.test.cjs
node tests/post-view.test.cjs
node tests/reader-ui.test.cjs
node tests/interactions.test.cjs
node tests/diagnostic.test.cjs
node tests/backup.test.cjs
node tests/backup-page.test.cjs
node tests/auto-backup.test.cjs
node tests/store-lock.test.cjs
node tests/theme.test.cjs
node tests/concurrent-writes.test.cjs
```

## License

MIT. See [LICENSE](LICENSE).
