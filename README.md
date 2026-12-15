# Technavia Pipeline CRM (Google Sheets Edition)

A simple, mobile-friendly Kanban lead pipeline built with Next.js App Router and MySQL for Hostinger. It pulls Meta Instant Form leads from your **Google Sheet** and writes lead stage updates back to that same sheet so Meta's native Google Sheets CRM integration can optimize your ad campaigns.

## Meta-Recommended Funnel Stages

The board implements 7 stages aligned with Meta Conversion Leads best practices:

1. **New** (`New`) — Fresh Instant Form lead imported from Google Sheets.
2. **Contacted** (`Contacted`) — Initial call, WhatsApp, or email sent.
3. **Qualified** (`Qualified`) ★ — Verified lead with real need & fit (recommended primary Meta optimization goal).
4. **Meeting Booked** (`Meeting Booked`) ★ — Discovery call or demo scheduled (recommended lower-funnel Meta goal once booking volume grows).
5. **Converted** (`Converted`) — Deal closed / client onboarded.
6. **Not Converted** (`Not Converted`) — Qualified or met, but declined proposal / did not close.
7. **Not Qualified** (`Not Qualified`) — Invalid contact, spam, or poor fit (disqualified signal so Meta avoids similar profiles).

## Features

- **Drag-and-drop on laptop & phone:** Native drag-and-drop across columns on desktop, plus touch drag-and-drop using the `⋮⋮` card grip handle (with a bottom stage drop bar) and single-stage mobile tabs.
- **Lead detail slide-over:** One-tap **Call**, **WhatsApp**, and **Email** buttons, stage switcher, deal value (`₹`), follow-up reminder, notes, activity timeline, and full Google Sheet form answers.
- **Two-way Google Sheet sync:** Reads new rows from your sheet (matching by `lead_id`), updates the `lead_status` column immediately when you drag a card, and retries pending sheet writes safely.
- **Hostinger-ready:** Uses Node.js 22, MySQL (`mysql2`), and built-in Node `crypto` for Google Service Account JWT auth (no heavy Google SDK dependency).

## Setup

1. Copy `.env.example` to `.env.local`.
2. Set `DATABASE_URL` (or Hostinger's `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`).
3. Generate an admin password hash with `npm run admin:hash` and set `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH`, and a 32+ char `SESSION_SECRET`.
4. In Google Cloud Console, enable the **Google Sheets API**, create a **Service Account** + JSON key, and share your Google Sheet (as **Editor**) with that service account email.
5. Set `GOOGLE_SHEET_ID` and either `GOOGLE_SERVICE_ACCOUNT_JSON` (or `GOOGLE_SERVICE_ACCOUNT_EMAIL` + `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`).
6. Ensure your Google Sheet has `lead_id` and `lead_status` columns (if `lead_status` is missing, the CRM will create it on first write).
7. Optional: Schedule a Hostinger cron job calling `GET https://your-domain/api/cron/sync-sheets` with header `Authorization: Bearer <CRON_SECRET>` every 1–5 minutes to pull new leads automatically.
