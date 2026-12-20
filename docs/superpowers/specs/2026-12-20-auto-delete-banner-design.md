# Auto-delete banner and list marker

Status: approved 2026-12-20.

## Intent

An email that Email Expiry will delete should be impossible to miss. Today the reader shows one line of small grey text ("Will be deleted in 3 days · Promotion" + Keep) that reads like metadata.

## Changes

1. **Banner in the reader (Cookie-Web).** `ExpiryNotice.vue` becomes a full-width tinted banner at the top of the open email, in both inbox layouts (it is already mounted in `ThreadMessage.vue` and `TraditionalInboxView.vue`):
   - Line 1: "This email will be deleted automatically in N days." / "…will be deleted automatically today."
   - Line 2: type name (e.g. "Promotion") · "Change in Settings" link to the Email Expiry settings section.
   - **Keep** button on the right, same behaviour as now (hides the banner; never auto-deleted).
   - Warning tint normally; the stronger danger tint when it's due today. Theme tokens only, readable in light and dark. `role="status"` is not needed (it's not a live change); the clock icon stays `aria-hidden`.
   - Starred or kept emails: no banner, as now.
2. **Marker in the inbox list (Cookie-Worker + Cookie-Web).**
   - `cookie-web-emails` `GET /emails` adds `expires_at` to each row: `message_expires_at(m.id)` only when `ai.expiry_type IS NOT NULL`, else NULL. Starred/kept/sent mail already returns NULL from the function.
   - `EmailRow.vue` shows a small clock icon when the row's `expires_at` is set and the email isn't starred or kept this session, with a tooltip and accessible label "Will be deleted in N days" / "Will be deleted today". Used by the inbox list and search results.
   - Pressing Keep in the reader removes the marker from that row right away.

## Not changed

Email Expiry rules, settings and the deletion sweep.

## Approaches

The marker needs the date in the list. We considered computing the date in the browser from the expiry type and settings. We rejected that because the server function `message_expires_at` is the one definition the sweep uses, so the server sends it.

## Constraints

- Deploy order: Worker (`cookie-web-emails`) first. The Web change must work when `expires_at` is missing (old Worker → no marker).
- Bundle budgets, measured the Vercel way: TraditionalInboxView 709,942 / 711,000. Keep list-marker code tiny; reuse `expiryLabel` from `src/lib/emailExpiry.js` only if that doesn't pull more into the inbox chunk.
- Before pushing Cookie-Web: `npm run format:check && npm run lint && npm run knip && npm run test:coverage && npm run build`, plus the affected e2e specs.
- Worker: `npm test`, `npm run lint`, `npm run typecheck`, `npm run format:check`.
