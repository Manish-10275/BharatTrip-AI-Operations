# BharatTrip AI Operations Associate — Submission Package

## Live Links & How to Run (One-Line Note)
- **Live Hosted GUI:** https://manish-10275.github.io/BharatTrip-AI-Operations/
- **GitHub Repository:** https://github.com/Manish-10275/BharatTrip-AI-Operations
- **Run Locally:** Double-click **`Launch_GUI.bat`** (opens as a desktop app in Microsoft Edge) or open **`prototype/index.html`** directly in any modern browser — no installation or server required.

## Hybrid AI Architecture (Zero Hallucination Risk + BYOK)
- **Deterministic Core:** Cross-tracker reconciliation, international deduction math (`max(₹1,500, 8%)`), and `>₹20,000` sign-off detection run deterministically so the tool never hallucinates rupee figures.
- **Gemini 2.5 Flash LLM Layer (Optional BYOK):** Click **`AI: Offline NLP (Connect Gemini)`** in the top header bar to paste a Gemini API key (stored in `sessionStorage` only—never committed to the public repo) for live structured JSON extraction, Hinglish translation, and reply polishing; falls back seamlessly to the built-in NLP + policy engine when no key is set.

## Contents
- **`BharatTrip_WriteUp.pdf`** — Concise 2-page PDF write-up (strictly under the 3-page limit) covering Problem Definition, Cross-Tracker Analysis, Operating Model & Trade-Offs, Prototype Overview, 30-Day Metrics, and Explicit Assumptions.
- **`Launch_GUI.bat` & `prototype/`** — Working **BharatTrip RefundOps AI** GUI workbench featuring:
  - **Executive Command Center**: Flat-volume vs. escalation-surge visualization, root-cause attribution of the 85 open escalations, handler phantom-closure breakdown, and discovered Finance policy rules.
  - **Cross-Tracker Reconciliation Ledger**: Searchable/filterable view across all **749 unique refunds**, flagging 69 Phantom Closures (`₹10,80,700`), 30 Already-Paid Open Escalations (18 status-sync "Zombies" + 12 deduction disputes), 58 Pending Payouts (`₹9,80,900`), 81 Deduction rows (`₹1,46,700`), 16 Finance-only off-tracker rows, and 9 Finance / 22 Support duplicate IDs.
  - **Escalation Triage & AI Replies**: 1-click simulation to auto-close the 18 pure status-sync "Zombie" escalations (`85 → 67` open, `-21.2%`), plus grounded agent reply drafting (offline engine + optional Gemini 2.5 Flash key).
  - **AI Informal Intake Parser**: Parses unstructured Email/WhatsApp/Hinglish messages (including the brief's `RF-1099` and `RF-1098` cases), applies the international deduction & `>₹20k` approval checks, prevents duplicates, and logs straight into the unified ledger.
  - **Data Hygiene & Live `.xlsx` Upload**: Scorecard of structural defects plus pure-JS `.xlsx` drag-and-drop re-ingestion and clean CSV/JSON export.
- **`Prompt_History.md`** — Full log of AI prompts used throughout data investigation, architecture design, prototype engineering, and write-up verification.
- **`data/`** — Original task brief PDF and Excel workbook (`BharatTrip_Refund_Data_final (5).xlsx`).
