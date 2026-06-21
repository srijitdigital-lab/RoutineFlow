# Product Requirements Document
## RoutineFlow — Real-Time Multitasking & Routine Assistant

**Version:** 1.0
**Owner:** Srijit
**Date:** June 21, 2026
**Status:** Draft for build

---

## 1. Overview

RoutineFlow is a no-login, browser-based web app that helps a person stay on top of their daily routine. The person checks in, logs or reviews their tasks, gets nudged in real time about what's pending, and receives AI-generated suggestions (ideas, next steps, optimizations) based on their current routine. No account creation — open the URL and it just works, with push notifications surviving even after the tab is closed.

**One-line pitch:** A minimalist, login-free task companion that watches your routine, reminds you what's slipping, and thinks of ideas you haven't.

---

## 2. Problem Statement

Most task/routine apps require sign-up, are visually cluttered, and are purely passive checklists — they store what you type but don't actively help you think or remind you in real time. People want something they can open instantly (zero friction), that:
- Tracks today's routine/tasks without setup overhead
- Proactively reminds them of what's pending, even if the tab is closed
- Occasionally suggests something useful (an idea, a missing task, a better way to sequence the day)

---

## 3. Goals & Non-Goals

### Goals
- Zero-friction entry: open the app, start using it, no sign-up screen
- Real-time pending-task awareness (live countdowns, live status, instant updates)
- Push notifications that work even when the browser/tab is closed
- AI-generated suggestions that feel relevant, not generic
- Minimalist UI — calm, fast, no visual noise

### Non-Goals (v1)
- Multi-device sync (no login means no cross-device identity — this is intentionally a single-device experience for v1)
- Team/collaboration features
- Calendar/external integrations (Google Calendar, etc.) — future phase
- Native mobile app — this is PWA-first, installable but web-based

---

## 4. Target Users

Since there's no login wall, this app needs to work well for **one person on one device**, opened repeatedly over time (browser remembers them via a local anonymous ID — not an account, just persistence). Two audiences this design should hold up for:
- **You personally** — daily driver for your own routine
- **Anyone who lands on the URL** — should feel usable solo within 5 seconds, no onboarding friction

---

## 5. Core Features

### 5.1 Routine Check-In
- On open, the app shows "today's view" — a clean list of routine items/tasks for the day
- One-tap check-in: mark a task done, snooze it, or skip it
- Recurring routine items (e.g., "drink water", "study DBMS") auto-populate daily

### 5.2 Pending Task Awareness (Real-Time)
- Live-updating status: tasks flip from "upcoming" → "due now" → "overdue" without a page refresh (via WebSocket push from server, not client polling)
- Visual urgency cues (color/weight shift) as a task's time approaches — minimalist, not alarming
- A persistent small counter/badge: "3 pending"

### 5.3 Push Reminders (Works When Tab Is Closed)
- Browser push notifications (PWA + Web Push API) fire even if the app isn't open
- Reminder fires once per pending task at its scheduled time, plus one "still pending" nudge later if untouched
- User can mute/snooze per-task or globally from the notification itself (action buttons)

### 5.4 AI-Powered Idea Suggestions
- Periodically (or on-demand via a "Suggest something" button), the app sends the current routine/task context to an LLM and surfaces 1–3 short, actionable suggestions
- Examples: a missing task ("You usually log water intake — want to add it?"), a sequencing tip ("Your gym slot overlaps with your call — move one?"), or a genuinely fresh idea unrelated to logistics
- Suggestions are dismissible and non-intrusive — they sit in a small card, never a popup/modal
- Lightweight caching so the same context doesn't re-trigger the LLM repeatedly (cost & latency control)

### 5.5 No-Login Anonymous Identity
- On first visit, the app generates a random device ID, stores it in `localStorage`, and uses it as a pseudonymous key on the backend (needed because push notifications and the AI context require *some* server-side state — "no login" means no email/password/profile, not "no persistence")
- This ID is never shown to the user, never tied to any personal info, and is wiped if they clear browser storage

---

## 6. User Flow (Primary)

1. User opens the URL → app loads instantly, generates/reads local device ID
2. App shows today's routine/task list (empty state prompts "Add your first task")
3. User adds tasks/routine items inline (no forms, just type-and-enter)
4. Browser asks for notification permission (soft-prompted, not on load — triggered after first task is added, with a clear one-line reason)
5. Throughout the day: task statuses update live in the open tab; push notifications fire even if closed
6. User checks tasks off; occasionally an AI suggestion card appears
7. Next day: recurring items repopulate automatically

---

## 7. Information Architecture / Screens

| Screen | Purpose |
|---|---|
| **Today (Home)** | Primary view — task list, live status, suggestion card |
| **Add/Edit Task** | Inline, not a separate page — minimal modal or expandable row |
| **Settings** | Notification preferences, mute hours, clear local data |
| **(Optional) History** | Past days' completion — light, collapsible, not a core focus in v1 |

Single-page app feel — most interaction happens inline on the Today screen without navigation.

---

## 8. Technical Architecture

```
┌─────────────────────┐        WebSocket (Socket.io)        ┌──────────────────────┐
│   React Frontend     │ ◄──────────────────────────────────► │   Node.js Backend     │
│   (Vite + PWA)        │        REST (task CRUD)              │   (Express)           │
│   Service Worker      │ ◄──────────────────────────────────► │   Socket.io server    │
│   (push + offline)    │                                       │   node-cron scheduler │
└─────────┬─────────────┘                                       │   web-push (VAPID)    │
          │ Web Push                                            │   LLM API client      │
          ▼                                                     └──────────┬────────────┘
   Browser Push Service                                                    │
   (FCM / Mozilla push)                                                    ▼
                                                                   Lightweight DB
                                                                   (SQLite / MongoDB)
                                                                   keyed by deviceId
```

**Frontend**
- React + Vite
- PWA setup (manifest + service worker) — required for push notifications to survive tab closure
- Socket.io client for live task status
- State: React Context or Zustand (lightweight, no Redux needed)

**Backend**
- Node.js + Express for REST endpoints (task CRUD, settings)
- Socket.io server for real-time status push to open tabs
- `node-cron` or `agenda` for scheduling reminder checks (every minute, scan due tasks per deviceId)
- `web-push` npm package for Web Push API (VAPID keys)
- LLM API integration for suggestions (server-side call, never expose API key to client)

**Database**
- Lightweight: SQLite (simplest, file-based, fine for single-device-per-user scale) or MongoDB if you want easier hosting/scaling later
- No user table — just `deviceId` as the partition key

---

## 9. Data Model (Simplified)

```
Device
 - deviceId (string, generated client-side, primary key)
 - pushSubscription (object, from browser)
 - createdAt

Task
 - id
 - deviceId (foreign key)
 - title
 - scheduledTime (optional)
 - recurring (boolean, pattern: daily/weekly/none)
 - status (pending | done | snoozed | overdue)
 - createdAt / updatedAt

Suggestion (cache)
 - deviceId
 - contextHash (hash of current task list, for cache lookup)
 - suggestionText
 - generatedAt
```

---

## 10. API Surface (Draft)

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/device` | Register device, get/confirm deviceId |
| GET | `/api/tasks` | Fetch today's tasks for a device |
| POST | `/api/tasks` | Create task |
| PATCH | `/api/tasks/:id` | Update status (done/snooze/skip) |
| DELETE | `/api/tasks/:id` | Remove task |
| POST | `/api/push/subscribe` | Save push subscription |
| GET | `/api/suggestions` | Get current AI suggestion (cached or fresh) |
| WS | `task:update` | Server → client live status push |

---

## 11. AI Suggestion Engine — Design Notes

- **Trigger:** on task list change, on-demand button, or every N hours (not on every keystroke — cost control)
- **Context sent to LLM:** today's task titles, statuses, times, and completion history pattern (no personal/identifying data — it's a device, not a person)
- **Prompt strategy:** ask for 1–3 short, concrete suggestions tied directly to what's visible — explicitly instruct the model to avoid generic productivity platitudes
- **Caching:** hash the task context; if unchanged since last call, serve cached suggestion instead of re-calling the LLM
- **Cost control:** rate-limit per device (e.g., max 1 fresh AI call per 2 hours unless manually triggered)

---

## 12. Design Style — Minimalist

- **Palette:** 1 neutral base (off-white/near-black for dark mode), 1 accent color used sparingly (for "due now" state and primary actions only)
- **Typography:** one typeface, 2–3 weights max. Generous line height. No decorative fonts.
- **Layout:** single-column on mobile, max single comfortable reading width on desktop. Lots of whitespace — no card-heavy dashboards.
- **Motion:** subtle only — status changes fade/slide, no bouncy animations
- **Iconography:** minimal, line-style icons, used only where they replace text, never decorative
- **No:** gradients, drop shadows stacked on shadows, multiple accent colors, dense grids

---

## 13. Non-Functional Requirements

- **Performance:** first load under 2s on average mobile connection; task list updates feel instant (<300ms perceived)
- **Offline tolerance:** app shell loads offline (PWA cache); task actions taken offline sync once back online
- **Privacy:** no PII collected; deviceId is the only identifier; clear-data option in Settings wipes everything server-side too
- **Notification reliability:** push delivery via standard Web Push (best-effort, browser/OS dependent — this is a known platform limitation, not a bug to "fix")
- **Accessibility:** sufficient color contrast even in minimalist palette, keyboard-navigable task list

---

## 14. Tech Stack Summary

| Layer | Choice |
|---|---|
| Frontend | React + Vite |
| Real-time | Socket.io |
| Backend | Node.js + Express |
| Scheduler | node-cron / agenda |
| Push | web-push (VAPID) + Service Worker |
| DB | SQLite (or MongoDB) |
| AI | LLM API (server-side call) |
| Hosting (suggestion) | Frontend: Vercel/Netlify · Backend: Render/Railway (both support Node + WebSocket + cron) |

---

## 15. MVP Scope (Phase 1)

- Today view with add/check-off/snooze tasks
- Recurring daily tasks
- Live status updates via Socket.io
- Push notifications for due/overdue tasks
- One AI suggestion slot per session, manually triggered
- Minimalist UI, light + dark mode
- Settings: notification toggle, clear local data

## Phase 2 (Post-MVP)
- Automatic periodic AI suggestions (not just manual trigger)
- Lightweight history/streak view
- Snooze patterns learning ("you always snooze this — reschedule it?")
- Installable PWA polish (icons, splash screens)

## Phase 3 (Future)
- Optional account/login for multi-device sync (opt-in, not required)
- Calendar integration
- Voice check-in

---

## 16. Success Metrics

- **Activation:** % of first-time visitors who add at least one task
- **Retention proxy:** % of devices with a push subscription still active after 7 days
- **Engagement:** average tasks checked off per active day
- **AI value:** % of AI suggestions acted on (task added/edited after a suggestion) vs dismissed

---

## 17. Risks & Mitigations

| Risk | Mitigation |
|---|---|
| Push notifications unreliable across browsers (esp. iOS Safari limitations) | Set expectation in-app; in-tab reminders as fallback |
| No login = no cross-device continuity, user frustration if they switch devices | Clear, friendly copy explaining this is intentional/local; Phase 3 opt-in login solves it later |
| LLM suggestion costs scale with usage | Caching + rate limiting per device from day one |
| Anonymous deviceId lost on cache clear = data loss | Add an optional "export/backup my data" feature early |

---

## 18. Open Questions

- Should "Clear local data" also be reachable from the notification itself, or only in-app?
- Do recurring tasks need custom recurrence rules (e.g., "every weekday") in v1, or is daily-only enough to start?
- Single AI provider, or should the backend be provider-agnostic from day one (in case of switching later)?
