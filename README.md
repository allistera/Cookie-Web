# Cookie-Web

Cookie is a private, AI-assisted email application. The Vue frontend, served from Vercel, and Auth0-protected Cloudflare Workers provide inbox browsing, search, labels, AI compose, mailbox Q&A, and outbound mail. Vercel runs only one residual function, `api/health.js`.

System-wide architecture, component, data-model, AI, and operations guides live in [Cookie Documentation](https://allistera.github.io/Cookie-Docs/).

![Cookie’s AI Today dashboard with suggested to-dos, email triage, and daily news](docs/images/ai-today.png)

The shared top bar opens **Today**, **Mail**, **Plan**, **Docs** and **Automations**. The grid button opens Spaces. Use your account initial for Settings and logout. Outside Settings, the same menu shows mail notifications, the current Bucket, AI chat and the optional task and calendar panels where available. The keyboard shortcuts `[` and `]` still toggle the task and calendar panels.

A red dot at the top left of **Mail** means there is unread mail in your inbox. During Inbox Pause, only unread Important mail lights the dot.

Search for **Documents**, **Tasks**, **Calendar**, **Daily briefing**, **Habits**, **Blocked** or **New senders** to open those views. Existing links to the inbox, tasks, calendar and automation dashboard keep working. Cookie Desktop uses `Cmd+1` to `Cmd+5` to switch between Today, Mail, Plan, Docs and Automations.

The full inbox and search results have **Folders and labels** for folders, saved views and labels. Open **Projects and filters** in Tasks or **Folders and tags** in Documents to use the trees, including drag and drop. Use **Calendars** to choose visible calendars and **Automation options** on automation detail pages. These controls expand above the page and can be closed with Escape.

Cookie opens on **Today** (`/today`). Old `/ai-today` links go there too. The list combines gathered tasks, actionable mail and open commitments. Select a title for details and actions. The circle marks the item done. You have six seconds to choose **Undo** before Cookie saves the change. The timeline opens at **Now** with today's remaining events and the gaps between them. Scroll up in the timeline to see earlier events and open them in the calendar.

**Catch up on time away** appears on Today when you return after 12 or more hours away, and opens a personal briefing at `/today/away`. Choose **Since yesterday**, **Since Friday**, **While I was away** or **Choose dates**. Ranges include both dates in your local time. Cookie looks for recent all-day leave entries in the Plan calendar and checks out-of-office dates. If no absence is available, choose your dates.

The briefing combines Timeline activity, outstanding tasks, commitments, saved summaries and email previews. It identifies decisions, meeting notices and deadlines from explicit wording. Follow the links to check the originals. Conversations appear under **Resolved without you** only when the latest message signals a resolution and the available thread shows no reply from you during the absence. Missing or ambiguous evidence can leave items out. No new AI request is made to prepare the briefing.

When you return to the tab, Today keeps the previous list and calendar visible while it checks for changes. If the list was empty, “You're all caught up.” stays visible until something needs your attention.

**Daily briefing** opens grouped mail, full scheduling options, the day's events and news. **Commitments** opens the full list, including completed and dismissed promises.

**Mail** (`/mail`) opens **Needs you**, using the Inbox’s Important items and reminders. **Feed** includes today's newsletters and followed posts. **Paper trail** lists receipts and confirmations. **Inbox** opens the full Inbox at `/mail/inbox`. Each email shows **Key points** above the full message by default. Automatic previews leave unread mail unread and hide remote images. Open the conversation for all thread actions and attachments. Saved replies are editable. Only **Send reply** starts the send checks.

In **Needs you**, press the up or down arrow to move between messages while reading key points or the full email. Press `d` to mark the current message done and move on, or `b` to pin or unpin it in the Bucket. These shortcuts stay inactive while you type a reply.

**More mail options** opens the full Inbox by category, Drafts, Feed as posts and Read later. The old `/inbox` address opens the full Inbox at `/mail/inbox` and keeps message links and folder filters. Choose **All mail** in search or search results to run the existing `in:all` mail search, including archived messages.

**Plan** (`/plan`) shows tasks without a time alongside the week. The weekend appears when it contains today, a task or an event. Type a task with an optional date in **Add a task** and press Enter. **All tasks** and **Full calendar** open the detailed views. Existing links to `/tasks`, `/tasks/habits` and `/calendar` keep their destination under `/plan`.

Drag a task onto a free time in the week to schedule it in 15-minute steps. Drop on a day heading or a stacked day to use its first free slot. Select the grip beside a task to choose a day and time with the keyboard or on a touch screen. Cookie checks availability again before booking and keeps the original deadline. **Undo** removes the booking.

**Find a time** checks the displayed week and the next one, on weekdays from 09:00 to 17:00 local time. It uses the task estimate, or 30 minutes, and leaves room for timed tasks, events, preparation and travel. Days with all-day appointments are skipped. It adds an event with a link to the task on the usual calendar for new events. The task keeps its deadline. Choose **Undo** within ten seconds to remove the new event.

**Automations** (`/automations`) lists personal automations. Use a switch to turn one on or off. Select the text for its details, settings and available actions. **More automation options** opens recent activity, advanced setup, templates, connections, the MCP server, Chat and ChatGPT.

Start with a schedule followed by a comma and an instruction. **Create automation** opens a preview. Check the trigger and action, then select **Confirm and turn on** to save. For an instruction without a schedule, **Review with an email trigger** previews an automation that runs for every new email that passes screening. Use **Advanced setup** for narrower sender, subject or label filters and external connections.

Create and manage email rules in **Settings → Rules** (`/settings/rules`). They are separate from the Automations list and its running count.

The four-square **Spaces** button lists your saved spaces. Choose **New space**, enter a name and select **Create space** to start empty. You can also turn a Bucket into a space. Escape, clicking outside or choosing a link closes the menu.

Click the search field or press **Cmd+K** on Mac or **Ctrl+K** on Windows to open **Find or create anything**. Choose a shortcut under **Create**, **Go to** or **Do**. **Pause inbox** keeps important mail and notifications visible on this device. Open search again to resume.

Choose **Create → Documents** to open the new document picker or **Go to → Documents** to browse your library. Typing **Documents** and pressing Enter opens the library.

Type to filter actions. From two characters, Cookie also looks up mail, documents, open tasks, calendar events and files. Use Tab or the up and down arrows to move, Enter to open the selection and Escape to return. An exact shortcut name in the field opens that shortcut, except pause and resume which need explicit selection. Choose **View all results** for the full search page with filters, saved searches and a shareable URL. The **/** command palette still supports action previews.
Choose **Files** to search the text of PDF and Word uploads and email attachments.
A result opens the original message or uploaded file. The assistant can also
cite a matching passage. Indexing runs in the background, including English
text recognition for scanned PDF pages.
Choose **Events** to search titles, locations and descriptions. Use
`after:2026-01-01 before:2027-01-01 dentist` for appointments in 2026, or ask
the assistant “When did I last see the dentist?” Select a result or dated
source to open that occurrence. Live Google Calendar overlays are excluded.
Mail search includes archived messages by default; use `in:inbox`, `in:sent`,
or `in:done` to restrict folders. Deleted messages remain excluded. Quote a
term or phrase for exact keyword matching, using `mode=keyword` in a search
URL when you want keyword-only results.
A mail result opens in the reading panel over the results, which stay in place
behind it; document and task results open on their own pages.

## Repository map

| Repository                                                  | Responsibility                                                                       |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Cookie-Web                                                  | Vue browser client and one residual Vercel function                                  |
| [Cookie-Worker](https://github.com/allistera/Cookie-Worker) | Cloudflare Workers for the API, inbound mail and scheduled jobs; database migrations |
| [Cookie-iOS](https://github.com/allistera/Cookie-iOS)       | Native SwiftUI client of the Cookie-Web API                                          |
| [Cookie-Docs](https://github.com/allistera/Cookie-Docs)     | Blume/MDX documentation site for the whole system                                    |

## Architecture

Source layout under `src/`:

| Folder                                                  | What lives there                                                                                                                                                                               |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `views/`, `components/`, `composables/`                 | Routes, components and the composables they share                                                                                                                                              |
| `stores/`                                               | Pinia stores                                                                                                                                                                                   |
| `features/{mail,tasks,calendar,documents,automations}/` | Each app's own logic, with its tests beside it                                                                                                                                                 |
| `lib/`                                                  | What every app shares: the Worker API client (`api.js`, `jsonRequest.js`, `authHeaders.js`), the offline cache and outbox, connectivity, Sentry, the service worker and the stale-chunk reload |
| `utils/`                                                | Calendar date and layout arithmetic                                                                                                                                                            |

`src/stores/inbox.js` exposes the mail store and coordinates account changes.
Folder loading, search, labels, reading, message actions, compose, drafts and
scheduled mail each have a separate action module in `src/stores/`. Shared row
mapping lives in `mailboxModel.js`. Components continue to use `useInboxStore()`.
Calls to the Workers go through `api()` in `src/lib/api.js`, or through
`jsonRequest` where the caller signs the request itself.

![Inbound mail flows from Cloudflare Email Routing to Cookie-Worker for attachment storage, message persistence, forwarding, classification, and indexing.](docs/images/inbound-mail.svg)

![The Vue client calls the protected API for database, search, AI, and delivery services and receives inbox changes through Supabase Realtime.](docs/images/browser-api.svg)

Cookie-Worker lives in the separate [Cookie-Worker repository](https://github.com/allistera/Cookie-Worker). The migrations for the database both runtimes share live there too, under [`migrations/`](https://github.com/allistera/Cookie-Worker/tree/main/migrations).

## Features

- Open a received email and choose **Snooze → Smart Snooze** to wait for
  a specific address to reply in the conversation, a timed Cookie calendar
  meeting to end, or a task to be completed. Smart Snooze requires a connection.
  Open **Snoozed** to see the condition, change it or choose **Unsnooze**.

- Expand the tools in the full inbox, Tasks, Calendar, Documents or an automation detail page and choose **Customise order**.
  Drag sections or built-in links within their lists, or use the arrow buttons,
  then **Save**. Each app remembers its order in this browser. In the full inbox, move
  folders above **More** to keep them in view. **Reset order** followed by
  **Save** restores the defaults. On wide screens, drag the divider between groups or focus it and use the arrow keys to adjust column widths for this visit. Double-click or press Escape on the divider to reset.
- Open **Commitments** in Search or choose **Go to Commitments** in the command
  palette. Cookie looks for promises you made and promises from others.
  **Check mail** checks another batch of recent mail (last 30 days). AI Today
  also checks automatically for the mailbox owner. A reply alone leaves a
  promise open. Cookie looks for evidence that the work was done.
  **Potentially overdue** shows open promises after their due day in
  Europe/London. Undated promises stay open without an overdue warning.
  Open the subject to read the conversation. **Draft follow-up** prepares
  an editable reply when you're waiting on someone, and **Write update**
  opens a reply for your own promise. You decide whether to send it.
  **Mark done** and **Dismiss** only change tracking. Use **History → Reopen**
  to correct mistakes. Requires Cookie-Worker migration `0128_commitments.sql`
  and the updated `cookie-web-messages` and `data-enricher` Workers.

  Dated open promises appear on their due day in **Today**, **Upcoming** and
  Calendar under **Tasks**. Select **Turn into task** to put the quote and
  due date in your Tasks Inbox. The task replaces the promise on the schedule
  and links back to the email. Completing it closes the promise.
  This requires `0147_task_source_commitment.sql` and the corresponding
  `cookie-web-tasks` and `cookie-web-messages` Workers.

- Settings → Calendars → **Private calendar feeds** generates a read-only
  subscription URL for each native Cookie calendar. Copy it into another app's
  calendar-subscription field. Links are shown only when generated; replacing
  a link invalidates the previous one, and revoking it stops further downloads.
  Anyone holding a link can read that calendar's full event details. Imported
  and Google calendars are excluded. Refresh timing belongs to the subscriber;
  previously downloaded events may remain after revocation. Native event times
  retain Cookie's floating local-time behaviour.

- Inbox, Starred, Sent, Snoozed, Spam, Done, and label views.
- The inbox Important tab combines high-priority and due mail with mail assigned
  to a category named Important (ignoring case and surrounding spaces). Each email
  is counted once, and the command menu offers the same combined tab. Inbox tabs
  appear only when they contain loaded emails; when the selected tab becomes
  empty, the first populated tab opens automatically.
- The Mail inbox tabs show a compact chip for today's next timed calendar event,
  including its start time, title, and live countdown. Clicking the chip opens
  Calendar on that date with the event details showing. It is hidden when no
  upcoming timed event remains; all-day events are excluded. Events refresh
  every five minutes while visible and when returning to the tab.
- When an open email describes an event (or carries a calendar invite), the
  reader offers to add it to Calendar with the details prefilled. Once that
  entry exists, the reader shows "Already on your calendar" with a "Go to
  event" button that opens it in Calendar instead of offering it again. An
  entry counts when Calendar created it from that email (remembered in this
  browser, so it still matches after being renamed or moved) or when an event
  on the same day has the same start time and title, such as an invite Google
  Calendar added by itself.
- An email carrying a calendar invitation to the mailbox opens with an
  invitation card: who invited, the event, its time on your clock, and Accept,
  Maybe and Decline. Nothing is sent until one is pressed; the organiser is then
  mailed a calendar reply, and the answer is kept with the mailbox and shown on
  the card. Accepting or answering maybe puts the event on the calendar (one
  entry per invitation, with "Go to event"), and declining takes it off. An
  updated invitation moves that entry and, when the time changed, asks for an
  answer again; a cancellation removes it. Cookie answers only for the address
  it sends mail as. An invitation sent to another of your addresses is
  explained on the card instead, with the plain "Add to calendar" offer kept.
  Needs migration `0113_calendar_invitations.sql` and the `cookie-web-messages`
  and `cookie-web-send` Workers from Cookie-Worker.
- Open **Travel time** in the advanced editor for a timed Cookie event. Enter
  minutes for **Preparation**, **Travel there** and **Travel back**. The preview
  shows the full busy window. Day, Week and the calendar panel show the
  buffers, which count towards conflicts, Daily Capacity and shared availability.
  Select a buffer to edit its appointment. Set a value to zero to remove it.
  Requires `0150_calendar_travel_time.sql` and the updated `cookie-web-calendar`.

- In Calendar, choose **New event → Advanced**. Weekly events can repeat every
  1–12 weeks, with weeks starting on Monday. Monthly events can use a date
  or the first, second, third, fourth or last weekday of your choice.
  Dragging a repeating Cookie event or saving **This occurrence** makes it a
  separate event and skips its old slot. Choose **Entire series** to change
  the remaining series from its start. Separate events stay independent.
- Settings → Calendars → Add subscription accepts public `https://` and
  `webcal://` calendar feeds from supported providers, including Apple iCloud.
  Enable Public Calendar sharing in iCloud and paste its link here. Webcal links
  are fetched over HTTPS; subscribed events are read-only and can be refreshed
  with Sync.
- Settings → Calendars → Google Calendar signs the account into Google and lists
  the Google calendars it can see; tick the ones to show in Cookie. Their events
  appear in the Calendar view (and the Mail next-event chip and daily-note
  panel) under Google Calendar, and can be opened, edited, moved
  between the account's writable Google calendars, created and deleted from the
  event dialog like Cookie's own. Google-side details Cookie does not model
  (repeat rules, attendees) stay in Google Calendar; a repeating event is edited
  one occurrence at a time, and each dialog links to the event in Google
  Calendar. Calendars the account can only read open read-only. The
  `cookie-web-calendar` Worker holds the tokens and talks to Google; the browser
  never does. Linking finishes only in the tab that started it and under the
  same signed-in Cookie account. Apply migrations `0091_google_calendar.sql`
  and `0102_google_calendar_browser_binding.sql` and set that Worker's
  Google secrets (Cookie-Worker README, "Google Calendar") before deploying.
- Auth0 authentication and per-user mailbox queries.
- The email list opens its first available date group by default, including
  Yesterday when there is no mail from Today. Dated reminder groups and Today also default
  to open. Click a group header to expand or collapse it.
- Press `?` (or pick Keyboard Shortcuts in the `/` command palette) for a list of
  every keyboard shortcut.
- In the People directory, choose People for individuals or Companies for
  organisations and shared mailboxes. Cookie infers the type from the sender's
  name and address. Search narrows the selected list.
- The bucket collects emails, documents, tasks and calendar events for a piece
  of work in hand. Press `b` on an open email, document, task or event (or pick
  Pin to Bucket in the `/` palette) to pin it; the first pin makes the bucket and
  its button in the account menu. The button opens a panel listing
  the pinned items, each of which opens where it lives (an email goes back to
  the folder it was pinned from, so it must still be listed there); typing on
  the panel's title names the bucket and clicking its icon changes it. Pressing `b` on an
  item already in the bucket takes it out again, as does the item's remove
  button. The bucket is temporary: it clears itself three days after it is
  made, which the panel's "Clears in" control restarts at one day, three days
  or a week; Done removes it and everything in it at once (with Undo, which
  keeps anything pinned in the meantime). The panel's close button, Escape or
  a click outside close it with the bucket kept. There is one bucket per
  account, kept in this browser's localStorage, so it does not follow the
  account to other devices. The event dialog also has a pin button, since a
  plain `b` there types into the title. Pin an uploaded file from its preview
  with `b` or use the pin beside a downloadable email attachment.
- **Turn into Space** saves a named Bucket to your account without an expiry.
  Reopen it from the **Spaces** grid button or **Open Spaces** in the command palette.
  Search Cookie, accept individual suggestions or add pins from a new Bucket.
  **Ask this Space** uses excerpts from saved items only. Removing a link or
  deleting a Space keeps the original items. Spaces require the search Worker's
  `/spaces` routes and migration `0163_spaces.sql`.
- Manage sender acceptance and blocking in Settings → Senders. In New senders,
  select one held email and choose **Restore this message only** to release it
  without accepting its sender. With screening enabled, future mail stays held.
  Accept and Block apply
  to the sender's domain (or exact address for public email providers). Accepting
  marks the approved email read, so it reaches the inbox as mail already seen.
- Debounced hybrid search over stored mail, served by Meilisearch, with filters such as
  `tag:Personal`, `sender:foo@bar.com`, `to:`, `has:attachment`, `before:`, and `after:`.
- Mailbox Q&A with retrieved email sources.
- The daily briefing includes gathered to-dos (built-in Tasks due today or overdue plus action items
  extracted from important mail), Reply Needed/Review/Noise triage over the last 24 hours
  of Inbox mail excluding Done emails, and a personalised news round-up.
  Reply Needed and Review are visible priority groups. Mark all emails as Done
  completes every email in a group, including read emails. Done rows disappear immediately;
  Noise is summarized by category without archiving or
  deleting anything. The `data-enricher` Worker produces these records and
  Cookie-Web's browser SPA reads them directly from the `cookie-web-tasks`
  Cloudflare Worker (Cookie-Worker repo), not this app's own API.
- **Evening edition** shows on Today from 18:00 local time.
  It reviews task completions, mail marked Done, meetings that ended and open
  commitments, and surfaces one upcoming deadline. **Plan Tomorrow** previews
  free slots from 09:00 to 17:00 around events, travel, preparation and timed
  tasks. **Schedule** moves only the chosen task to its suggested date and time.
- Settings → Personalisation edits the topics the news round-up is ranked
  against. Stored server-side in `users.prefs` rather than the browser, since
  the Worker reads them on its schedule with no browser open.
- Settings → AI Today edits the data-enricher model and its Europe/London
  schedule. It defaults to GPT-5 nano every day, hourly from 09:00 through
  19:00 inclusive; the hourly Cloudflare trigger skips AI work outside the
  stored slots.
- AI Compose with an explicit review-and-insert step; it never sends automatically.
- The composer and the reader's reply box take Cc and Bcc recipients. In the
  composer, `+ cc` and `+ bcc` appear under the title while the subject or a
  recipient field has the focus; in the reply box they sit beside the heading.
  A line left empty goes away again. Reply all keeps the original message's Cc
  list on Cc. To, Cc and Bcc share the limit of 20 recipients, and drafts and
  Send Later keep all three lines. Needs migration `0114_cc_bcc_recipients.sql`
  and the `cookie-web-send` and `cookie-web-drafts` Workers from Cookie-Worker;
  deploy those Workers first.
- Select **Pause** at the top right of the inbox to show only **Important**.
  Unread badges count unread mail in the loaded Important tab. Browser
  and desktop alerts are limited to Important mail. New senders prompts and
  counts of hidden mail stay silent. Server-side ntfy alerts are unchanged.
  Search and folders still work. **Resume** restores the other tabs, unread
  total and prompts. The pause is saved per account in this browser
  (`src/features/mail/inboxPause.js`).
- Private notes: **Add private note** in the reader keeps plain-text notes on an
  email or its whole conversation. They sync with the account, and no reply,
  forward, search or AI feature reads them, so recipients never see them
  (`src/components/PrivateNotes.vue`). Needs migration `0129_private_notes.sql` and
  the `cookie-web-messages` Worker from Cookie-Worker; until that Worker is
  deployed the section stays hidden.
- Thread Changes: a conversation you have read before opens on just the messages
  that arrived since, each expanded, under a line that counts them. **Show all**
  brings back the whole conversation. How far you have read syncs with the
  account, and a conversation counts as read once it has been opened with this
  in place (`src/composables/useThreadChanges.js`). Needs migration
  `0130_thread_read_through.sql` and the `cookie-web-messages` Worker from
  Cookie-Worker; until that Worker is deployed conversations open in full.
- Impersonation Guard warns above received mail in the reader, expanded threads
  and The Feed. It compares familiar names and domains with the sender and
  checks visible links against their destination sites without visiting them
  (`src/features/mail/impersonationGuard.js`). Deploy `cookie-web-messages` first
  for the `familiar` flag on contacts. Links and common provider domains can
  still be checked without contact history.
- Smart Send Checks look over a message when Send or Schedule send is pressed, in
  the composer and the reply box. They warn about a mentioned attachment that is
  missing, a greeting that names nobody on the message, dates that contradict
  themselves, and addresses that look mistyped or out of place. **Send anyway**
  sends it; **Keep editing** goes back. The checks run in the browser
  (`src/features/mail/sendChecks.js`) and stay quiet when unsure.
- **Attach** in the composer and the reply box opens a menu. **From this
  device** picks files as before; **From Cookie** opens a picker over what is
  already in Cookie, so nothing has to be downloaded first. Its tabs are
  **Files** (files uploaded to Documents, in the folder tree), **Email
  attachments** (every file received or sent, as in the Email attachments
  folder) and **Documents** (attached as a PDF of the document as it is at
  that moment). The search box searches the whole of the open tab on the
  server. An email attachment is attached where it is, so removing it from the
  message leaves its email alone; a file and a PDF are copied in through the
  ordinary upload. One email carries 20 files and 17 MB, and the picker greys
  out what will not fit (`src/components/AttachMenu.vue`,
  `src/components/AttachFromCookieDialog.vue`, `src/features/mail/cookieAttachments.js`).
  Searching files and email attachments needs the `cookie-web-tasks` and
  `cookie-web-messages` Workers from Cookie-Worker with `q` on `GET /files`
  and `GET /messages/attachments`; until they are deployed the search box does
  not narrow those two lists.
- A draft that is not starred is deleted 30 days after its last edit, and the
  deletion is permanent. The star on a row in Drafts keeps a draft; removing it
  starts the 30 days again. Needs migration `0119_draft_retention.sql` and the
  `cookie-web-drafts` and `mail-app-ingest` Workers from Cookie-Worker; deploy
  those Workers first.
- Oversized email threads show a clear summary size-limit message. During the
  current session, reopening or refreshing the same thread version does not
  repeat a rejected summary request; a new latest message allows another attempt.
- AI Document: the New document dialog's "AI document" option turns a prompt into
  a titled, block-formatted page (via `cookie-web-ai`'s `POST /document`).
- Per-label auto-tag controls and conservative spam classification.
- Settings → Rules starts with a plain-English description and **Generate Rule**.
  Review and edit the suggested name, matching details, action and tag, then select
  **Create Rule** to save it. Generation never activates a rule or changes mail.
  Cookie uses exact conditions when appropriate or an editable AI matching prompt
  for semantic requests. Existing rules remain editable. Supported actions are
  applying an existing user tag or marking mail done (archive and mark read).
  Unsupported requests explain the limitation; missing tags must be selected before
  saving. The authenticated `cookie-web-ai` `POST /rule-draft` endpoint shares the
  existing AI quota and compose model; deploy that Worker before the frontend.
- **Rule simulator** in Settings → Rules lets you **Preview matches** while
  creating or editing a rule. It shows which messages would change and which
  already have the label or are already done. Condition rules count all eligible
  received mail. AI rules estimate matches in batches of up to five on request.
  Turn off **Enable when created** to save a disabled rule for later. Previewing
  leaves rules and messages unchanged. Enabling only affects incoming mail.
  Deploy `cookie-web-labels` and `cookie-web-ai` before the updated frontend.
- Outbound delivery through Cloudflare Email Sending with stored sent copies.
- Best-effort sent-mail read receipts using opaque tracking tokens.
- Supabase Realtime pings for inbox refreshes.
- Opt-in browser notifications for new mail while Cookie is open in a background tab.
- Settings → Notifications → Reminders lets you choose how early to alert before
  timed Cookie events and turn on alerts for incomplete tasks with a due time.
  Both start off. Enabled reminders include titles and open the matching item.
  Browser alerts need Cookie open with Realtime connected and notifications
  allowed. An enabled ntfy subscription also works with Cookie closed. Deploy
  Cookie-Worker migration `0146_reminders.sql` and `cookie-web-notifications` first.
- Optional ntfy push notifications for new mail when Cookie is not open. In
  Settings → Notifications, enter the ntfy server (ntfy.sh or your own, as an
  `https://` address) and the topic you subscribe to in the ntfy app, add an
  access token if the topic is reserved or the server requires sign-in, and save.
  The token is stored encrypted and never shown again. Turning the switch off
  pauses alerts and keeps the settings, so turning it back on needs no
  resubscribing. Apply migration `0110_ntfy_user_servers.sql` and deploy the
  `cookie-web-notifications` Worker (Cookie-Worker README, "ntfy notifications")
  before deploying this form.
- Mute or unmute a conversation from the reader's notification button. Muted
  replies still arrive and update the inbox, but do not raise browser notifications;
  muting persists across sessions and clears queued alerts for that thread.

See [AI capabilities: decision and implementation](docs/AI-CAPABILITIES-REPORT.md) for the detailed AI design and [Cookie Documentation](https://allistera.github.io/Cookie-Docs/) for the deployed system guide.

## Offline use

Cookie keeps working, read-mostly, without a connection. The service worker
(`public/sw.js`) serves the app shell, its fonts and icons, and the last
twenty opened message bodies. On top of that the stores keep the last
response the Workers served for the inbox and each folder's first page,
labels and categories, the task list per project, the project list, the
documents workspace and the last twenty opened documents, all in an
IndexedDB database keyed by the signed-in account (`src/lib/offlineCache.js`).
A load that fails at the network layer shows the saved copy without a banner.
A request that gets no answer in time counts as such a failure, for loads and for
the changes below.

Changes that cannot be sent wait in a persistent outbox
(`src/lib/outbox.js`): message flags (star, read, done, snooze), task edits
and completions, and document edits (shown as "Saved on this device" in the
editor). They stay on screen, survive a reload, and go out in order when the
browser reports being online again, when the tab becomes visible, and at the
next start. Later changes to the same item merge into the earlier queued one.
The version 2 database indexes queued entries by owner, resource, kind and
failure. Task replay and interactive edits share a queue for each task.
A live edit includes unsent fields and supersedes the earlier revision only
when the server accepts it.
Sync runs in the background without a review prompt. While changes remain,
automatic retries back off from five seconds to five minutes. A server refusal
such as a missing resource stays on the device and waits an hour before the
next attempt. A new edit clears that delay. Expired sessions still need a
valid sign-in. A failed mail request does not prevent task or document replay.

A recurring task completion applies only to the occurrence it targeted. If the
schedule has moved on, sync preserves the new occurrence and sends the other
queued fields. Document conflicts use the latest server version as a condition
on the next write. When the original document and stable block IDs are available,
sync combines edits to separate blocks and keeps additions from both clients.
Local edits take precedence for the same field or block. Without a common
version or stable IDs, the queued body takes precedence as a whole.
Sending mail, search and AI features need a connection and the Send buttons wait for one.

Composer and inline reply edits also keep account-scoped recovery copies in
IndexedDB before remote autosave. Drafts lists local copies after a failed save
or a conflict; opening one creates a separate draft so it cannot overwrite
another tab's newer version. The composer shows no save status while the
account or this device holds the draft; it warns, with **Retry save**, only when
neither does. Unconfirmed delivery identities stay with the
local copy until sending is confirmed, so retrying after reload reuses the same
request. If local storage is unavailable, keep the tab open until remote saving
succeeds.

Signing out deletes the offline cache, outbox, and local draft recovery copies;
unsynced drafts trigger a warning before this deletion. Chromium runs
`e2e/offline.spec.js`, which cuts the Workers off and checks the cached
inbox, a queued star and its replay.

## Technology

| Area            | Technology                                          |
| --------------- | --------------------------------------------------- |
| UI              | Vue 3, Pinia, Vue Router, Vite                      |
| Hosting and API | Vercel (static + `/api/health`), Cloudflare Workers |
| Authentication  | Auth0                                               |
| Database        | Supabase Postgres                                   |
| Realtime        | Supabase Realtime broadcast                         |
| Search          | Meilisearch, self-hosted (hybrid)                   |
| AI              | OpenAI Responses API                                |
| Outbound email  | Cloudflare Email Sending                            |

## Local development

Use Vue's Composition API with `<script setup>` for new components. Vite excludes the Options API runtime to keep the startup bundle within budget.

Requirements:

- Node.js `^22.22.2` or `^24.15.0`.
- npm.
- Playwright browsers for end-to-end tests.

Install dependencies and start Vite:

```sh
npm install
npm run dev
```

Without `DATABASE_URL`, the local API middleware uses fixture data. Add the required values to `.env.local` only when testing authenticated APIs against a development database.

Never commit `.env.local` or use the production database for routine local development.

## Health monitoring

`GET /api/health` is a public readiness endpoint; `HEAD` returns the same status
without a body. It returns `200` with `status: "ok"` when all checks pass, or
`503` with `status: "degraded"` and an error status for each failed dependency.
Responses use `Cache-Control: no-store` and contain only component statuses.

Each check has a ten-second deadline. Set the external monitor's timeout above
ten seconds to allow for network latency. The checks run in parallel and cover
a read-only Postgres `SELECT 1`, Meilisearch `/health`, and the `/health` routes
on the twelve `cookie-web-*` API Workers and `cookie-mcp`. Worker probes check
HTTP liveness. They do not authenticate users, send mail, call AI providers, or
verify scheduled jobs. These probes do not validate external provider
credentials, schema migrations, or worker-specific Hyperdrive connections.

Deploy the updated API Workers and `cookie-mcp` before this web release. Older
Workers without `/health` cause readiness to return `503`. Configure
`DATABASE_URL` in Vercel for the database check; no new secret is needed.
The same endpoint runs in Vite dev/preview using real checks, so missing local
configuration is reported as unhealthy rather than hidden by fixture data.
Use a development database for local monitoring.

```sh
curl -i https://mail.infinitywave.online/api/health
```

## Configuration

The main runtime variables are:

| Name                   | Purpose                                                                        |
| ---------------------- | ------------------------------------------------------------------------------ |
| `DATABASE_URL`         | Supabase Postgres connection used by health checks and local tooling.          |
| `OPENAI_API_KEY`       | Mailbox Q&A and AI Compose. Needs the `/v1/responses` scope only.              |
| `OPENAI_COMPOSE_MODEL` | Optional AI Compose model override.                                            |
| `VITE_AUTH0_DOMAIN`    | Auth0 domain exposed to the browser: `auth.infinitywave.online` in production. |
| `VITE_AUTH0_CLIENT_ID` | Auth0 SPA client ID exposed to the browser.                                    |
| `VITE_AUTH0_AUDIENCE`  | Auth0 API audience exposed to the browser.                                     |

`ENRICHER_RUN_URL` and `ENRICHER_TRIGGER_TOKEN` used to live here (read by this app's own `/api/tasks`). That handler and its `_lib` dependents were removed once the browser SPA started calling the `cookie-web-tasks` Cloudflare Worker directly instead — those two now belong to that Worker's own Cloudflare config (Cookie-Worker repo), not Vercel's.

The browser calls `cookie-web-send` directly, the same calls the iOS app makes: `POST /send` sends or schedules a message, `GET` and `DELETE /send/scheduled` list and cancel Send Later mail, `PATCH /send/follow-up` sets a reminder, and composer attachments are posted to `POST /send/attachments` and removed with `DELETE /send/attachments/:id`. Vercel has no send function and needs no Blob storage or delivery settings. Set delivery credentials and the flush token on that Worker. A send that gets no answer within 25 seconds is reported as `DELIVERY_PENDING` and keeps its request ID, so a retry of the unchanged message is safe. Web request IDs survive failed sends and are renewed after successful delivery. Migration `0065_task_subtree_projects.sql` repairs task descendants left in old projects and adds a parent lookup index.

Browser build values are build variables in Cloudflare Workers Builds, and are also stored in Vercel.

### Browser monitoring and Vercel configuration

The page Content Security Policy does not allow the Vercel Toolbar's origins:
scripts load only from the app's own origin, which is what the decision to keep
Auth0 refresh tokens in localStorage relies on. Keep the toolbar switched off
for this project in Vercel, or it logs CSP errors where Vercel injects it.

The browser uses [`@sentry/vue`](https://docs.sentry.io/platforms/javascript/guides/vue/)
for errors, page-load/navigation performance, request timings, Web Vitals, and
Session Replay.
Vercel's Sentry integration variables are read at **build time**; redeploy after
changing them. Only the public DSN, environment, and release are embedded in the
browser bundle.

| Variable                       | Use                                                                                          |
| ------------------------------ | -------------------------------------------------------------------------------------------- |
| `SENTRY_DSN`                   | Enables browser reporting in production builds.                                              |
| `VERCEL_ENV`                   | Environment label (`production` or `preview`); defaults to `production` outside Vercel.      |
| `VERCEL_GIT_COMMIT_SHA`        | Release identifier shared by events and source-map uploads.                                  |
| `SENTRY_AUTH_TOKEN`            | Build-only credential for source-map upload. Never expose through `VITE_`.                   |
| `SENTRY_ORG`, `SENTRY_PROJECT` | Source-map upload destination.                                                               |
| `SENTRY_PUBLIC_KEY`            | Not needed separately; the browser DSN already contains its public key.                      |
| `SENTRY_OTLP_TRACES_URL`       | Server-side OpenTelemetry endpoint; not used by this browser SDK.                            |
| `SENTRY_VERCEL_LOG_DRAIN_URL`  | Used by Vercel log-drain configuration, not the browser; this PR does not provision a drain. |

Existing `VITE_SENTRY_DSN`, `VITE_SENTRY_ENVIRONMENT`, and `VITE_SENTRY_RELEASE`
overrides remain supported. `SENTRY_ENVIRONMENT` and `SENTRY_RELEASE` also take
precedence over Vercel's environment/commit defaults. An explicitly empty
`VITE_SENTRY_DSN` disables monitoring even if `SENTRY_DSN` is present.

Browser tracing samples 10% of traces and uses Vue router names for navigation.
It records numeric Web Vitals and timing data, with URLs, query strings,
DOM selectors/text, arbitrary span attributes, and span links removed before
sending. Only the app's known route names and standard operation names survive.
Browser profiling is off. Sentry sells UI profile hours only through a
pay-as-you-go budget, so with none configured every profile chunk came back as
`429 Too Many Requests` on `/monitoring`. Turning it back on means adding that
budget first, then restoring `browserProfilingIntegration`, the profiling
options, the `Document-Policy: js-profiling` header, and the profiler span
attributes removed in the same change.

The SDK posts envelopes to the same-origin `/monitoring` path (`tunnel`), which
`vercel.json` rewrites to the project's Sentry envelope endpoint. Browsers with
ad or privacy blockers cancel direct requests to `*.ingest.sentry.io`, so
without the tunnel their errors and traces never arrive. Update the
rewrite destination if the Sentry organisation or project changes.
Request tracing headers are not propagated to APIs. This covers browser
performance, not backend tracing or custom business metrics. Application log
collection remains disabled.

Session Replay records a masked copy of the page: every text node and input is
replaced with asterisks, images and other media are blocked, the `alt`,
`title`, `placeholder` and `aria-label` attributes are masked, and the
sandboxed email iframe is recorded as a blank box. Request and response bodies
and headers are never captured. Page, navigation and API URLs are removed from
the recording and from each replay segment before upload; what remains is
click targets, timings, status codes, Web Vitals and the identifiers that link
the replay to its errors and traces. 10% of sessions are recorded, and every
session with an error is kept from its buffered start. The Sentry Developer
plan includes 50 replays a month and drops the rest without charge, so a busy
month runs out of replays rather than adding cost. The recording compresses in
an inline worker, which the CSP's `worker-src 'self' blob:` already permits.

The SDK loads in the background without delaying app mount or service-worker
registration. A temporary Vue handler buffers up to 20 errors until it is ready;
existing error handlers still run. Browser errors outside Vue during this
loading window are not captured, and early request spans can be missed.
Development and E2E runs skip initialization even when a DSN is present.
SDK loading or initialization failures do not prevent mounting.

Error events exclude user identity, request metadata, breadcrumbs, Vue props,
free-form messages, and arbitrary diagnostic context. They retain standard
error types and same-origin `/assets/*.js` stack locations without query strings
or fragments, plus validated source-map debug IDs, configured release metadata
and the replay session id that links the issue to its recording.
This trades error-message detail for mailbox privacy. Performance spans have
separate filtering because Sentry v11 streams them independently of errors.

When the DSN, auth token, organization, and project are all present for a build,
the Sentry Vite plugin creates hidden source maps, uploads them, and deletes
`dist/**/*.map` before deployment. Shared modules already needed at startup are
bundled together to avoid paying Sentry's debug-ID bootstrap overhead in many
small chunks; the existing entry and feature size budgets remain unchanged.
The build uses native module preloads without the legacy preload polyfill;
browsers without module-preload support still load ES modules normally, but
without that preload optimization. Missing credentials leave source maps off;
invalid credentials cause the upload/build to fail so an unsuccessful upload is
visible. Fix any **Needs Attention** token status in the Vercel integration
before deploying with uploads enabled. No token is needed for browser reporting.

The CSP allows Sentry's default, US, and EU ingestion domains. A self-hosted or
custom ingestion domain must also be added to `connect-src` in `vercel.json` and
`public/_headers`.
After deploying, trigger a temporary asynchronous uncaught error and check the
Sentry project's Issues view for `service: cookie-web` and the expected release.
Browse several routes and check performance traces and Web Vitals; sampling
means not every visit appears. Source-map upload and live ingestion require valid
Sentry configuration and cannot be verified by the credential-free CI build.

### Auth0 user provisioning

API authorization binds the token's verified Auth0 issuer and immutable `sub`
to `users.auth0_sub`; token email claims never select a mailbox. When moving a
user between Auth0 connections, verify ownership in Auth0 and explicitly update
that user's `auth0_sub` before switching the login. Reusing the email address is
not sufficient account linking.

### Live inbox sign-in

The live inbox joins a private Supabase Realtime channel with the user's Auth0
ID token. Supabase accepts that token only when both of these are in place:

- Supabase has Auth0 added as a third-party auth provider for the tenant, under
  Authentication, Sign In / Providers, Third-Party Auth.
- An Auth0 Post Login Action sets the ID token claim `role` to `authenticated`
  with `api.idToken.setCustomClaim('role', 'authenticated')`, and is bound to the
  post-login trigger. Auth0 strips that claim from access tokens.

Until both are in place the channel stays unjoined, and the inbox refreshes every
three minutes instead. After changing the Action, sign out and back in, because a
session keeps the ID token it was issued with. If the channel still does not join,
compare the token's `iss` with the issuer Supabase trusts. Production uses the
custom domain `auth.infinitywave.online`, so tokens carry that domain as their
`iss`.

## Database migrations

The schema this client reads is defined by the append-only migrations in the Cookie-Worker repository, under [`migrations/`](https://github.com/allistera/Cookie-Worker/tree/main/migrations). They lived here until November 2026. Its `Migrate Database` workflow applies them when they reach that repository's `main`; see its [migrations/README.md](https://github.com/allistera/Cookie-Worker/blob/main/migrations/README.md) for conventions and per-migration notes.

Migration numbers mentioned in this README (`0113_calendar_invitations.sql` and so on) are files in that directory. A change that needs a new migration lands it in Cookie-Worker first.

## Validation

```sh
npm run format:check
npm run lint
npm run knip
npm run test:unit -- --run
npm run test:coverage
npm run build
npm run test:e2e
```

The browser tests run against the stand-in API in `scripts/localApi/`, which
answers in place of the Workers (`e2e/workerFixtures.js` routes their origins
to it). The unit tests cannot reach the network at all (`vitest.setup.js`).

The unit suite checks the stand-in against a copy of Cookie-Worker's response
contracts (`contracts/api.schema.json`), so a Worker change cannot leave the
browser tests passing against a stale copy. See
[docs/api-contracts.md](docs/api-contracts.md) for how to refresh the copy.

`npm run knip` fails on unused files, dependencies and exports. Its second,
production-mode pass leaves tests out, so code that only its own tests import is
reported. A helper that is used in its own file and also tested directly carries
a `/** @internal */` tag, which that pass ignores.

CI measures all JavaScript and Vue application source under `src/` and `api/`,
including files not imported by tests. Test files are excluded. Coverage is
reported without a minimum percentage requirement. CI uploads detailed JSON,
JSON summary, and LCOV reports as the `unit-coverage` artifact so gaps remain
traceable to the tested revision.

Install Playwright browsers once if required:

```sh
npx playwright install chromium
```

`npm run test:e2e` runs Chromium, as CI does. Pass a specific file path to narrow a run when iterating.

`e2e/console-errors.spec.js` fails on console errors or uncaught exceptions during
main-route startup and app switching. These checks use fixture APIs; browser extensions and live Sentry delivery are outside their
scope. Run the file with `npm run test:e2e -- e2e/console-errors.spec.js`.

## Delivery and operations

Pushes to `main` run CI, which then has Cloudflare build and publish the app. They also trigger the linked Vercel deployment, kept for rolling back. Database migrations are applied from the Cookie-Worker repository.

A tab left open across a deployment still runs the old code, and the lazy chunks it would fetch next no longer exist. A view that fails to load for that reason reloads the page once (`src/lib/staleChunkReload.js`). Code that a write needs (sending mail, uploading an attachment, saving a setting, making a document into a PDF) is fetched before the write can be asked for where possible, and never reloads the page: if it cannot be fetched, the person is told Cookie was updated and offered a Reload that keeps the message.

### Releasing after the Worker

This app publishes by itself after a merge, but Cookie-Worker is deployed by hand. `needed-worker.json` names the Cookie-Worker commit this app needs, and the `deploy` job publishes only once every Worker in `src/lib/apiWorkers.js` runs that commit or a later one. It waits ten minutes for a deploy that is under way, then fails and says which Workers are behind. Deploy them, then re-run the job.

When a change here needs a change there, merge the Worker's pull request first and put its merge commit on Cookie-Worker's `main` in `needed-worker.json`, in the pull request that needs it. Nothing can tell that this was forgotten. The check also stops releases after a Worker is rolled back past that commit, and after a Worker is published without the `Deploy` workflow. It does not cover publishing by hand or the Vercel copy.

### Cloudflare Workers Static Assets

The `cookie-web` Cloudflare Worker (`wrangler.jsonc`, `worker/`) serves `mail.infinitywave.online`. After the checks and E2E tests pass on `main`, the `deploy` job in `ci.yml` asks Cloudflare Workers Builds to build and publish that commit, and fails if the build does. Automatic builds on push stay off in Cloudflare, because they would not wait for the tests. Sign-in works only on that domain, not on the Worker's `workers.dev` address, because Auth0 and the API Workers accept only the production origin.

The build settings live in Cloudflare, under the Worker's **Settings > Build**:

- Build command, which stops if a value is missing, since Vite would build without it and nobody could sign in:

  ```sh
  : "${VITE_AUTH0_DOMAIN:?}" "${VITE_AUTH0_CLIENT_ID:?}" "${VITE_AUTH0_AUDIENCE:?}" "${SENTRY_DSN:?}" "${SENTRY_ORG:?}" "${SENTRY_PROJECT:?}" "${SENTRY_AUTH_TOKEN:?}" && SENTRY_RELEASE=$(git rev-parse HEAD) npm run build
  ```

- Deploy command: `npx wrangler deploy`
- Build variables: `VITE_AUTH0_DOMAIN`, `VITE_AUTH0_CLIENT_ID`, `VITE_AUTH0_AUDIENCE`, `SENTRY_DSN`, `SENTRY_ORG`, `SENTRY_PROJECT` and `SENTRY_ENVIRONMENT` (`production`)
- Build secret: `SENTRY_AUTH_TOKEN`. The Worker's own **Variables and Secrets** are not available to builds.

The `deploy` job needs the repository secrets `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`; the token must be allowed to edit Workers Builds.

Rocket Loader is off for the `infinitywave.online` zone. Email obfuscation is on and rewrites HTML, so a Configuration Rule turns it off for `mail.infinitywave.online`, along with Rocket Loader and Cloudflare Web Analytics.

To undo a bad release, run `npx wrangler rollback`. Vercel still builds every push to `main`, so the whole site can go back to it: remove `routes` from `wrangler.jsonc`, delete the Worker's custom domain in Cloudflare, and restore the DNS-only CNAME from `mail` to `a26f598932bc650d.vercel-dns-017.com`.

Cloudflare serves the files in `dist/`, with `index.html` for client routes. The Worker script handles `/assets/*` (a missing chunk is a 404, not `index.html`), the `/monitoring` Sentry tunnel, the old `/api/read-receipts` redirect and `/api/health`. The health check reaches the database through Hyperdrive and the API Workers through service bindings, so it needs no `DATABASE_URL`. It uses postgres.js v3 (`postgres-v3`) because v4 hangs inside Workers.

Response headers live in `public/_headers`. `/` and `/inbox` repeat the resource hints of `index.html` in a `Link` header, which Cloudflare sends as 103 Early Hints; change both together. Until Vercel is removed, change them there and in `vercel.json` together; `worker/__tests__/config.test.js` compares the two.

To deploy by hand, build with the production `VITE_*` values set, then publish `dist/`:

```sh
npm run build
npm run deploy:cloudflare
```

For browser monitoring, also set the Sentry variables above, with `SENTRY_ENVIRONMENT` and `SENTRY_RELEASE` in place of the ones Vercel provides. This publishes to production.

Search reindexing and drift repair run from the Cookie-Worker repository (`search-reindex.yml` and `search-drift-repair.yml`). Cloudflare Worker deployment and email-routing operations are documented in the Cookie-Worker runbook.

### Recurring tasks

Use **Repeat** in Add Task or the task detail panel. Supported schedules include
`every Monday`, `every 2nd Tuesday` (the second Tuesday of each month),
`every last Friday`, `every 3 days`, and `every 2 weeks`. `daily` and `weekly`
are also accepted. Day/week intervals accept 1–365; monthly ordinal weekdays
accept `1st` through `5th` and `last`. A fifth weekday skips months without one.

The first occurrence is on or after the task's due date, or today in the
browser's local calendar if no date is set. Intervals start on that date.
Completing a recurring task keeps the same task open and advances its due date
to the next occurrence after both its current due date and the local completion
date. Overdue intervals retain their original cadence and skip missed dates.
Future occurrences leave Today but remain in their project. Subtask completion
states are preserved. This does not create separate tasks or a completion history.

Clear Repeat and save to stop repetition while keeping the current date;
clearing the due date also stops repetition. Unsupported phrases are rejected.
Repeat remains a separate field in the inline task editor and detail panel.
The manual task dialog can also parse it from natural-language quick add.

Apply migration `0066_task_items_recurrence.sql` before deploying the updated
`cookie-web-tasks` Worker, then deploy the web client. No background job or new
dependency is needed.

### Natural-language task quick add

Open **Create task** in the full task list and choose the manual form for quick add. A request
such as `Call plumber Friday 3pm p1 #Work @home` resolves the task title, local
due date and time, priority, existing project, and labels in one submit.
`p1`–`p4`, `#Project`, and `@label` are parsed exactly before the remaining
text is sent to the AI interpreter. Project matching is case-insensitive and
never creates a project; an unknown or duplicate project name is returned for
correction.

Choose **Advanced** to parse the text without creating the task, then review or
edit the full form. A request containing only scheduling metadata opens this
form and asks for a task name while keeping the parsed fields. Due times are
stored with the browser's IANA time zone, so the original local time remains
explicit.

Apply migration `0067_task_items_time_and_labels.sql` before deploying the
updated `cookie-web-tasks` Worker, then deploy the web client. The Worker uses
the existing `OPENAI_API_KEY` and rate-limits interpretation to 10 requests per
user per minute.

### Ask ChatGPT

The reader's **Ask ChatGPT** button, beside Reply and Forward, opens
chatgpt.com in a new tab with the open email prefilled: sender, date,
subject, recipients, and the plain-text body (or the text of the HTML body
when there is no plain part). Nothing is submitted until you add your own
question and send it. Very long bodies are cut off with an "[Email
truncated]" marker so the link stays within what ChatGPT accepts, and
attachments are not included. The button is disabled until the full body has
loaded, so a list preview is never sent in place of the message. This sends
the email's content to OpenAI, and because it travels in the link itself it
also lands in your browser history.

### Automatic priority replies

When Cookie classifies an incoming email as high priority, it prepares a reply
using the existing AI key and saves it in Drafts. Open the email to see the
editable **AI draft** above the conversation, with **Send** and **Discard**.
Only clicking Send sends the reply. Edits are saved when switching emails and
can be resumed after reloading.

Existing drafts, answered threads, scheduled replies, archived/deleted mail,
spam, and no-reply senders are skipped. Discarding or sending a generated draft
does not cause it to be recreated. The background recovery job also picks up
unanswered priority mail from the last 30 days, three emails every 15 minutes,
with at most three generation attempts per email.

Apply migration `0069_priority_reply_drafts.sql` before deploying Cookie-Worker's
`mail-app-ingest` and `cookie-web-drafts`. Initial draft creation emits the
existing content-free inbox refresh signal, allowing an open reader to show
the draft as soon as it becomes available.

### Writing a reply with Cookie AI

Choose **Write with Cookie AI** on the right of the reply toolbar. Type what
you want to say in **Describe your reply** and press Enter. Cookie uses the
open email and your existing reply as context. Change the prompt and press
Enter again for another version. Escape brings back the send options.

Choose **Insert** to replace the reply text with the preview. Only inserted
text becomes part of the editable, autosaved reply. Closing the preview or
editing the original reply drops the suggestion. **Send** remains a separate
step. The `/generate` shortcut still opens the full composer.

### AI Task

In Tasks, select **Create task**. Describe an idea such as “Plan day trip to
London” and press Enter or the submit arrow. **Generate Sub-Tasks** is checked
by default. Clear it inside the prompt to create just the main task. Cookie
generates a title and description, saves the task in Inbox and opens it. The centered prompt blurs the background, supports Escape to close,
and keeps your text if generation fails. The Tasks Worker must provide
`POST /task-items/generate`; it uses the existing server-side AI credentials.

### Upcoming tasks

**Upcoming**, under **Projects and filters** in Tasks, shows the week ahead: today and
the next six days, one section per day, with the open tasks due that day from
every project (timed tasks first). Drag a task by its grip onto another day to
reschedule it; a Shift-click selection moves together. From the keyboard,
Alt+Up or Alt+Down on the grip moves the task a day earlier or later within the
week. **Display → Board** lays the same week out as a column per day. The view
needs no Worker change: it reads `GET /task-items?view=calendar&from=…&to=…`,
the same window read Cookie Calendar uses, and reschedules with the usual
`PATCH /task-items`.

### Habit tracking

**Tasks → Habits** (`/tasks/habits`) lists every habit under Due today, Not today and Paused. Choose **Add habit** there. Pick a start date and repeat every day, on weekdays, on weekends or on individual days. Check in next to the habit or open its name to review the monthly calendar, correct past dates and see current and best streaks. **Today** lists only the habits due that day, for checking in, and links back with **Manage habits**.

Streaks count consecutive scheduled check-ins. Missed days break the streak at local midnight. Rest days and pauses are skipped. The authenticated Tasks Worker saves habits separately from tasks, so check-ins leave task counts, capacity and completion goals unchanged. Saving requires a connection.

### Task templates

Open **Tasks → Templates → New template** to outline a process, or select tasks and choose **Save as template** to start with their current subtasks. Use **+ Subtask** to nest a step. Open its **…** menu to set the description, priority, estimate, labels or days after the start, or to move the step with its children. Each template holds up to 50 tasks across five levels.

Saving only stores the outline. Open it, choose Inbox or a project, review the dates and press **Create tasks** to make a fresh copy. A blank offset leaves a task undated. Zero means the start date. Changes to a template never alter earlier copies. Templates are stored per account by `cookie-web-tasks` and require a connection.

### Saved task filters

Saved filters appear under **Projects and filters** in **Favourites**, ahead of any favourite projects. Press the section's **+** to
build a filter from rules on due date (overdue, today, tomorrow, the next 7
days, any date, no date), project (including Inbox), priority, and label. Each rule reads as a sentence (`Due is Today`,
`Project is not Work`); a filter matches **all** or **any** of its rules, and
holds up to ten. A saved filter lists the open tasks it fits from every
project, by due date with undated tasks last, and each row names the project
it lives in. Open one from **Projects and filters**, double-click it to rename, hover for
edit and delete (delete offers Undo), or change its rules with **Edit filter**
under the title. A filter view has no compose row, dividers or re-arranging:
drag a row onto a project to move it.

A filter can instead be written as a **query**, which is what the editor opens
on for a new filter; the **Query / Rules** switch at the top of the editor
changes between the two, and a filter is saved as one or the other.

| Term                                     | Lists tasks that                                                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `p1` … `p4`, `no priority`               | have that priority (`no priority` is `p4`)                                                                                      |
| `today`, `tomorrow`, `overdue` (or `od`) | are due then, on your own calendar day                                                                                          |
| `no date`                                | have no due date                                                                                                                |
| `7 days`, `next 7 days`                  | are due today or in the six days after (any count from 1 to 365)                                                                |
| `due before: 2026-12-24`                 | are due before that day; also `due after:` and `due:` (on that day). A date is `YYYY-MM-DD`, `today`, `tomorrow` or `yesterday` |
| `#Work`                                  | are in the project named Work                                                                                                   |
| `##Work`                                 | are in Work or any project beneath it                                                                                           |
| `%errand`                                | carry the label (`@errand` reads the same)                                                                                      |
| `no label`                               | carry no labels                                                                                                                 |
| `subtask`                                | are sub-tasks                                                                                                                   |
| `recurring`                              | repeat                                                                                                                          |
| `search: milk`                           | have the text in their name, whatever its case                                                                                  |

Join terms with `&` (and), `|` (or) and `!` (not), and group them with
parentheses: `(p1 | overdue) & ##Work & !%waiting`. `!` binds tighter than
`&`, which binds tighter than `|`. A term runs to the next operator, so a
project name may contain spaces (`##Home Renovation & p1`); put a backslash
before an operator character that belongs to a name (`#R\&D`), and
parentheses that pair up inside a term stay part of it (`search: call (mum)`).
Project names are matched whatever their case; `#Inbox` is the tasks with no
project, and a name shared by several projects takes all of them.

The editor names what is wrong with a query under the field as you type, and
points out a project or label the query names that does not exist (it can
still be saved, and lists nothing for that name until it does). A query
filter lists sub-tasks as rows of their own beside top-level tasks, which is
what `subtask` and `!subtask` choose between; a sub-task of a completed task
is not listed. Renaming a label rewrites it in saved queries; a query names a
project by its name, so renaming a project means editing the queries that
name it.

Filters are saved per account as one revisioned document in `users.prefs`
through the `cookie-web-tasks` Worker (`GET/PUT /task-filters`); the list is
served by `GET /task-items?view=page&project=filter:<id>&date=YYYY-MM-DD`.
A rule filter is stored as `{ id, name, match, rules }` and a query filter as
`{ id, name, query }`. The query parser in `src/features/tasks/taskFilterQuery.js`
mirrors the Worker's `taskFilterQuery.js`; change the two together.
No migration is needed; deploy the Worker before the web client.

GitHub news shows all repositories returned by the daily top-repository feed by default. Enable **Settings → Personalisation → Personalise GitHub repositories** to rank and select repositories against your interests on the next AI Today refresh; Product Hunt continues to use your interests independently.

**Picked for you**, the last section of The World Today, holds technology stories scored against the same interests. The News Picks automation builds it. It is the only automation Cookie sets up itself that the Automations page lists, because it starts switched off: switch it on, change its time or use Run now there. Cookie-Worker's README describes its sources and scoring.

### Task comments and attachments

Every task has a discussion thread, shown as **Comments** under the sub-tasks
in the task panel. Entries read oldest first and hold text, one attached
file, or both. Write in the composer at the foot (Enter sends, Shift+Enter
makes a newline), choose a file with **Attach file** (any type up to 25 MB;
the chosen file shows as a chip you can remove before sending) and press
**Comment**. Each entry names its author and time and is marked "(edited)"
once changed. Hover your own entries for **Edit** (in place; Enter saves,
Escape cancels) and **Delete** (asks first). An entry that keeps its text can
have its attachment removed from the chip's close button; an entry that is
only its attachment is deleted whole. Clicking an attachment opens images and
PDFs in a new tab and downloads anything else.

Threads are served by the `cookie-web-tasks` Worker under `/task-comments`
(`GET ?task=`, multipart `POST`, `PATCH`/`DELETE /:id`,
`GET /:id/attachment`); attachment bytes live in the same private R2 bucket
as uploaded files. Apply migration `0096_task_comments.sql` and deploy the
Worker before the web client. A deleted task takes its thread with it.

### Files and the folder browser

The Documents dashboard shows one folder at a time: subfolders first, then documents and uploaded files by name, as cards or rows (toggle in the toolbar; the choice is remembered in this browser). Click a folder under **Folders and tags** or double-click its card to open it; the breadcrumb goes back up. The folder tree follows along, opening the current folder (or the folder holding the open document) and its parents. **Upload**, or drag files in from the desktop and drop them anywhere on the dashboard, to add any file type up to 25 MB to the current folder; drop them onto a folder card or a folder in the tree to add them there instead. Image files show a thumbnail in place of the icon, loaded as they scroll into view. Images and PDFs open in an inline preview; other types download. Each item's menu offers open, rename, move, star (documents), download (files), and delete. Files live in a private R2 bucket. Type `[[` followed by at least two characters to find an upload by name and link it on the page. The Starred, tag, and search views keep the flat table.

### Document icons

Open a document and click its icon to the left of the title to choose one. The **Icons** tab offers a searchable set of Material Symbols icons that look the same on every device; the **Emoji** tab keeps the OS emoji. A Material Symbols icon is stored in the document's `emoji` field as `ms:<icon_name>` (the list lives in `src/features/documents/documentIcons.js`; run `npm run fetch:icon-font` after changing it so the self-hosted font subset includes the new glyphs). Icons autosave with other edits and appear in the folder tree and document list. If saving fails, the selection stays open for **Retry save** or **Save a copy**.

The AI button beside the document back arrow opens a panel on the right. Close it with the close button or Escape; the chat layout shows the document context, a scrollable conversation area, and a message composer. Drafts stay while the panel is closed and reset when switching documents. Send an instruction to Document AI with the latest document snapshot and recent conversation. Review the response and use **Apply changes** to update the document, or **Create document** when starting from the dashboard. Newer local edits prevent stale suggestions from being applied; images, drawings and other non-text blocks are preserved. Failed requests keep the draft message for retry.

**Include page images and linked files** starts checked when opening a page. The AI Worker resolves up to six distinct references (6 MiB total, including at most 100,000 bytes of UTF-8 text). The browser sends the draft and this preference, never a separate upload. Each reply lists the images and files included or skipped. Clearing the checkbox omits the files on subsequent requests.

Document AI uses the authenticated `/document-chat` route on `cookie-web-ai`; the OpenAI key stays in the Worker. Enter sends, Shift+Enter inserts a newline, and switching documents cancels the pending response and clears the conversation. Full document context is limited to 500 blocks / 250,000 characters; oversized requests show an error rather than sending a truncated draft.

## Document tables and review fixes

New plain tables use a lightweight cell editor with Add row and Add column controls. Choose **Open spreadsheet** for formulas and advanced spreadsheet tools. Existing formula tables and workbook snapshots keep the full spreadsheet editor, with offscreen activation deferred until needed. Plain-table edits keep the existing content-grid storage/export format.

Document blocks become interactive only after Editor.js has installed its change observer. Task deep links wait for their detail lookup; temporary failures remain retryable. AI document creation completes its save without replacing a document opened while the request was pending.

### Estimated task duration

Use **Estimated time** in the task detail sidebar to choose 15, 30 or 45 minutes,
1 hour or 2 hours. Select the active preset again to clear it, or choose **Custom**
to enter 1–1440 minutes and clear that input to remove the estimate. The
**Advanced** Add Task form also accepts an estimated duration. A new task is
estimated at 30 minutes unless another value is given; clear the field in the
Advanced form to create a task with no estimate. Estimates can
be saved before scheduling a task and are preserved when duplicating a task or
completing a recurring occurrence. In Calendar, a task with a due time occupies
its estimated duration, defaulting to 30 minutes when no estimate is set. Tasks
without a due time remain in the all-day area.

Roll out migration `0098_task_duration.sql` before the updated task Worker, then
the web client. Duration changes appear in the task's Activity tab.

### Project favourites

Project rows in My projects and Favourites show a muted count of unfinished
top-level tasks at the right edge. Zero counts are hidden. Counts
exclude subtasks, dividers, completed tasks, and tasks in nested projects.
They refresh after task changes. Deploy the updated task Worker before the
web client to supply `taskCount` on `GET /projects`; no migration is needed.

In Tasks, hover over a project and open its **…** menu, then choose **Add to
favourites**. Favourite projects appear in the **Favourites** section after
any saved filters and remain in the project tree. The same
menu offers **Remove from favourites**. Favourites are saved per owned project
and are available across devices, including nested projects whose parents are
collapsed.

Apply migration `0099_project_favorites.sql` before the task Worker,
then the web client. `GET /projects` and project write responses include the
boolean `isFavorite`; `PATCH /projects` accepts it to add or remove a favorite.

Mail processing stays inside the Worker. The web app has no Processing folder,
count, or classification status; old Processing links open the normal inbox.

Document AI sends a random conversation UUID to the AI Worker, reusing it across
turns and retries and resetting it when switching documents. The Worker uses this
for Sentry Conversations without capturing prompts, document contents, or replies.

### Application metrics

The browser emits `web.operations` (counter) and `web.operation.duration`
(distribution, milliseconds) using the existing production `VITE_SENTRY_DSN`.
Sentry v11 enables metrics by default, independently of tracing sampling. Shared
application timers cover route readiness, reader readiness, message-body loading,
search, and `jsonRequest` operations across stores. The fixed `operation` label
identifies these timings; counts include both completed and failed attempts.
These are operation timings, not a count of every network fetch or user action.
The API Workers independently measure their HTTP and background handler calls.

Up to 100 early timing observations are buffered while the lazy SDK loads.
Development, E2E, and builds without a DSN do not collect metrics. The metric
filter allows only fixed metric names, operation labels, the `cookie-web`
service, and SDK environment/release labels so dashboard filters work. It strips
user identity and arbitrary SDK attributes. No mail content,
URLs, document IDs, or search terms are included.

After deployment, navigate, search, and open a message, then verify both metric
names in Sentry's Application Metrics view. CI verifies instrumentation and
privacy behavior; live ingestion requires authenticated access to Sentry.
When investigating missing metrics from older releases, clear the environment
filter: those releases stripped the SDK environment/release labels. Successful
envelope responses verify transport acceptance, not dashboard visibility.
