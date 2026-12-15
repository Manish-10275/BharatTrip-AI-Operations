# AI Prompt History — BharatTrip AI Operations Task

This document records the sequence of AI prompts and workflows used to investigate `BharatTrip_Refund_Data_final (5).xlsx`, diagnose the root causes behind the escalation surge, design the no-new-headcount operating model, build the working GUI prototype, and produce the 2-page PDF write-up.

---

### Prompt 1 — Initial Data Extraction & Forensic Schema Audit
> "Inspect `BharatTrip_Refund_Data_final (5).xlsx` across all four tabs (`Read_Me`, `Support_Tracker`, `Finance_Tracker`, `Escalations`). Parse Excel serial dates vs. hand-typed text dates, normalize malformed Ticket IDs (`RF 1750`, `rf-1650`, `(revised)`) and free-typed Agent names, identify duplicate rows (exact vs. conflicting amounts), and compute an initial cross-tracker reconciliation."

**Key AI Findings:**
- Reconciled 755 Support rows (733 unique IDs) and 689 Finance rows (680 unique IDs) into **749 unique refunds** (664 in both, 69 Support-only, 16 Finance-only).
- Uncovered **69 "Phantom Closures"** (₹10,80,700) marked `Closed` in Support with zero record in Finance, jumping from 3–6/mo (Feb–Apr) to 26 in May and 30 in June.
- Found 22 Support duplicates (7 with ₹500–₹1,000 amount conflicts) and 9 Finance duplicates (₹2,04,600 exposure).

---

### Prompt 2 — Deep-Dive Root-Cause Investigation (Why May–June?)
> "Monthly Support request volume stayed flat (~142–152/mo), yet Escalations climbed from 23 (Mar) and 26 (Apr) to 31 (May) and 75 (Jun), with 85 still Open. Break down the May–June inflection point across: (1) handler-level phantom closures, (2) Finance deduction timing and formula, (3) manager approval thresholds and monthly throughput, and (4) linkage of the 85 Open Escalations back to Support and Finance truth."

**Key AI Findings:**
- **Handler Anomaly:** Rakesh N. accounted for 30 of 69 phantom closures (43.5%), spiking to 37% of his May–June tickets (23/63).
- **Unwritten Deduction Rule:** Starting `2026-05-03`, Finance applied `max(₹1,500, 8%)` exclusively on International sectors (81 rows = ₹1,46,700; Domestic = ₹0), triggering 19 May–June short-pay / two-figure escalations (0 in Mar–Apr).
- **Approval Bottleneck:** 100% of completed payouts `> ₹20,000` gross required manager sign-off (`N. Iyer`, `S. Bhatt`, `R. Menon`); monthly approvals dropped from 41–51 (Mar–Apr) to 17–18 (May–Jun), leaving 58 June payouts (`₹9,80,900`) stuck in `Pending Payout`.
- **"Zombie" & Already-Paid Open Escalations:** 30 of 85 Open Escalations (35.3%) were already marked `Refund Done` in Finance_Tracker (18 pure status-sync "Zombies" open up to 117 days + 12 paid-net short-pay disputes).
- **Approval Threshold Sensitivity Check:** Tested raising the sign-off gate from `₹20,000` to `₹30,000` — found `115/155` (**74.2%**) of approved payouts were `<= ₹30,000`.

---

### Prompt 3 — Operating Model Design (No-New-Headcount Constraint)
> "Design a practical, low-overhead operating model for BharatTrip that keeps headcount flat while eliminating phantom closures, unlogged Email/WhatsApp requests, zombie escalations, and short-payment surprises. Specify the Single Source of Truth, status state machine, and explicit trade-offs between what to automate vs. keep deliberately manual."

**Outcome:**
- Defined a single status-locked Refund Ledger where Support cannot manually close tickets (`Ready for Finance` → Finance `Refund Done` / `Declined` auto-closes & notifies agents).
- Paired AI informal intake (English + Hinglish) and deterministic policy deduction pre-calculation with human execution on bank payouts, supplier checks, >₹30k sign-offs, and VIP exceptions.

---

### Prompt 4 — Build Working AI Operations GUI Prototype
> "Build a self-contained, zero-install interactive GUI (`BharatTrip RefundOps AI`) that loads the normalized dataset, runs live cross-tracker reconciliation, visualizes the flat-volume vs. escalation-surge metrics, provides a filterable Reconciliation Ledger with per-ticket inspection drawers, supports 1-click batch resolution of the 18 status-sync 'Zombie' escalations, drafts grounded agent replies (with optional Gemini 2.5 Flash enhancement), parses messy English/Hinglish informal Email/WhatsApp intake into tracked tickets, and supports drag-and-drop `.xlsx` re-ingestion and clean CSV/JSON export."

**Outcome:**
- Created `prototype/index.html`, `prototype/styles.css`, `prototype/app.js`, `prototype/xlsx_lite.js`, `prototype/data.js`, and `Launch_GUI.bat`.

---

### Prompt 5 — Concise 2-Page PDF Write-Up & Verification
> "Draft a crisp, executive-ready write-up (max 3 pages PDF) covering Problem Definition, Data Analysis & Reconciliation, Solution Design & Trade-Offs, and 30-Day Success Metrics, with all assumptions stated explicitly. Render to PDF and visually inspect every page to verify layout, readability, and 100% numeric accuracy."

**Outcome:**
- Generated `writeup.html` → rendered to 2-page `BharatTrip_WriteUp.pdf` via headless Microsoft Edge and verified visually.

---

### Prompt 6 — End-to-End Audit & Edge-Case Verification
> "Audit every deliverable for numeric consistency and edge-case bugs; test the pure-JS `.xlsx` parser directly against `BharatTrip_Refund_Data_final (5).xlsx` and run automated UI flow tests in headless Microsoft Edge."

**Outcome:**
- Added RFC 1951 `inflateRaw` fallback in `prototype/xlsx_lite.js` (`755 / 689 / 155` rows parsed with `0` mismatches), aligned `Pending Payout` (`58`) and paid-escalation (`18 + 12 = 30`) wording, added `ESC` drawer close, UTF-8 BOM CSV exports, and deterministic ID generation.

---

### Prompt 7 — Backend Groq AI Proxy, Vercel Deployment & Final Cross-Check
> "Remove user-side API key inputs and wire the app to a backend Groq API proxy (`api/ai.js` for Vercel serverless + `backend/server.ps1` for local Windows), keeping `GROQ_API_KEY` strictly in server environment variables / gitignored `.env`. Verify active models on the Groq account, deploy to Vercel, route GitHub Pages via `prototype/config.js`, and cross-check every edge case."

**Outcome:**
- Discovered via `/openai/v1/models` that `openai/gpt-oss-120b` is the active flagship chat/JSON model on the Groq account and configured it across `api/ai.js`, `backend/server.ps1`, and `prototype/app.js`.
- Deployed `https://bharattrip-ai-operations.vercel.app/` with server-side `GROQ_API_KEY`, routed `https://manish-10275.github.io/BharatTrip-AI-Operations/` to the Vercel `/api/ai` endpoint, added policy recalculation after Groq extraction (`isIntl`, `estDeduction`, `needsManagerApproval`), and verified all views and live Groq endpoints end-to-end.
