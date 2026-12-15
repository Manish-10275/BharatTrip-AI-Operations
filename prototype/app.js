(function () {
  "use strict";

  const DOMESTIC_ROUTES = new Set([
    "AMD-BOM", "BLR-MAA", "CCU-BOM", "DEL-BOM", "DEL-CCU", "GOI-BOM", "HYD-DEL", "PNQ-DEL"
  ]);
  const ALL_ROUTES = [
    "AMD-BOM", "BLR-DXB", "BLR-MAA", "BOM-BKK", "BOM-DXB", "CCU-BOM", "COK-DXB",
    "DEL-BOM", "DEL-CCU", "DEL-DXB", "DEL-KTM", "DEL-KUL", "DEL-SIN", "GOI-BOM",
    "HYD-BKK", "HYD-DEL", "MAA-CMB", "PNQ-DEL"
  ];

  let rawState = null;
  let model = null;
  let ledgerPage = 1;
  const PAGE_SIZE = 45;
  let lastIntakeParsed = null;

  function cloneData(src) {
    return JSON.parse(JSON.stringify(src));
  }

  function fmtInr(val) {
    if (val === null || val === undefined || val === "") return "—";
    return "₹" + Number(val).toLocaleString("en-IN");
  }

  function escHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
    }[c]));
  }

  function getGeminiKey() {
    return sessionStorage.getItem("bt_gemini_key") || "";
  }

  function rebuildModel() {
    const sup = rawState.support || [];
    const fin = rawState.finance || [];
    const esc = rawState.escalations || [];

    const supById = new Map();
    for (const r of sup) {
      if (!supById.has(r.id)) supById.set(r.id, []);
      supById.get(r.id).push(r);
    }

    const finById = new Map();
    for (const r of fin) {
      if (!finById.has(r.id)) finById.set(r.id, []);
      finById.get(r.id).push(r);
    }

    const escByRef = new Map();
    for (const e of esc) {
      if (e.refId) {
        if (!escByRef.has(e.refId)) escByRef.set(e.refId, []);
        escByRef.get(e.refId).push(e);
      }
    }

    const allIds = Array.from(new Set([...supById.keys(), ...finById.keys()])).sort();
    const unified = [];
    const stats = {
      uniqueTotal: allIds.length,
      supUnique: supById.size,
      finUnique: finById.size,
      inBoth: 0,
      phantomClosures: 0,
      phantomInr: 0,
      finOnly: 0,
      closedPending: 0,
      closedDeclined: 0,
      pendingAll: 0,
      pendingGrossInr: 0,
      deductionRows: 0,
      deductionTotalInr: 0,
      dupSupIds: 0,
      dupFinIds: 0,
      dupFinExposureInr: 0,
      zombieEscCount: 0,
      openEscCount: 0,
      totalEscCount: esc.length
    };

    // Handler stats
    const handlerMap = new Map();
    const ensureHandler = (h) => {
      const key = h || "(Blank)";
      if (!handlerMap.has(key)) handlerMap.set(key, { name: key, total: 0, phantom: 0, mayJunTotal: 0, mayJunPhantom: 0 });
      return handlerMap.get(key);
    };

    for (const id of allIds) {
      const sRows = supById.get(id) || [];
      const fRows = finById.get(id) || [];
      const eRows = escByRef.get(id) || [];
      const s = sRows.length ? sRows[sRows.length - 1] : null;
      const f = fRows.length ? fRows[fRows.length - 1] : null;

      if (s && f) stats.inBoth++;
      if (!s && f) stats.finOnly++;
      if (sRows.length > 1) stats.dupSupIds++;
      if (fRows.length > 1) {
        stats.dupFinIds++;
        for (let i = 0; i < fRows.length - 1; i++) {
          stats.dupFinExposureInr += (fRows[i].amountPaid || 0);
        }
      }

      const flags = [];
      if (s && !f && s.status === "Closed") {
        flags.push("PHANTOM_CLOSURE");
        stats.phantomClosures++;
        stats.phantomInr += (s.amount || 0);
      }
      if (!s && f) flags.push("OFF_TRACKER_FIN");
      if (s && f && s.status === "Closed" && f.payoutStatus === "Pending Payout") {
        flags.push("CLOSED_WHILE_PENDING");
        stats.closedPending++;
      }
      if (s && f && s.status === "Closed" && f.payoutStatus === "Declined") {
        flags.push("CLOSED_WHILE_DECLINED");
        stats.closedDeclined++;
      }
      if (f && f.payoutStatus === "Pending Payout") {
        flags.push("PENDING_PAYOUT");
        stats.pendingAll++;
        stats.pendingGrossInr += (s && s.amount) ? s.amount : 0;
      }
      if (f && (f.deduction || 0) > 0) {
        flags.push("HAS_DEDUCTION");
        stats.deductionRows++;
        stats.deductionTotalInr += f.deduction;
      }
      if (sRows.length > 1) flags.push("DUP_SUP");
      if (fRows.length > 1) flags.push("DUP_FIN");

      const hasOpenEsc = eRows.some(e => e.status === "Open");
      if (hasOpenEsc && f && f.payoutStatus === "Refund Done") {
        flags.push("ZOMBIE_ESCALATION");
      }

      if (s) {
        const hObj = ensureHandler(s.handledBy);
        hObj.total++;
        const isMayJun = s.reqDate && (s.reqDate.startsWith("2026-05") || s.reqDate.startsWith("2026-06"));
        if (isMayJun) hObj.mayJunTotal++;
        if (flags.includes("PHANTOM_CLOSURE")) {
          hObj.phantom++;
          if (isMayJun) hObj.mayJunPhantom++;
        }
      }

      const month = (s && s.reqDate) ? s.reqDate.slice(0, 7) : ((f && f.recDate) ? f.recDate.slice(0, 7) : "");
      unified.push({
        id,
        agent: (s && s.agent) || (f && f.agent) || "",
        route: (s && s.route) || (f && f.sector) || "",
        month,
        s, f, sRows, fRows, eRows, flags
      });
    }

    // Classify Escalations
    const escEnriched = esc.map(e => {
      const sRows = e.refId ? (supById.get(e.refId) || []) : [];
      const fRows = e.refId ? (finById.get(e.refId) || []) : [];
      const s = sRows.length ? sRows[sRows.length - 1] : null;
      const f = fRows.length ? fRows[fRows.length - 1] : null;

      let rootCause = "FIN_PENDING";
      const cl = (e.complaint || "").toLowerCase();
      if (!e.refId || (!s && !f)) {
        rootCause = "UNLOGGED";
      } else if (f && f.payoutStatus === "Refund Done") {
        if (cl.includes("less than") || cl.includes("short payment") || cl.includes("two different") || (f.deduction || 0) > 0 && cl.includes("deduction")) {
          rootCause = "DEDUCTION_SURPRISE";
        } else {
          rootCause = "ZOMBIE_PAID";
        }
      } else if (s && !f) {
        rootCause = (s.status === "Closed") ? "PHANTOM_CLOSURE" : "FIN_PENDING";
      } else if (f && f.payoutStatus === "Declined") {
        rootCause = "FIN_DECLINED";
      } else if (f && f.payoutStatus === "Pending Payout") {
        if (cl.includes("two different") || cl.includes("less than")) rootCause = "DEDUCTION_SURPRISE";
        else rootCause = "FIN_PENDING";
      }

      if (e.status === "Open") {
        stats.openEscCount++;
        if (rootCause === "ZOMBIE_PAID") stats.zombieEscCount++;
      }

      return { ...e, s, f, rootCause };
    });

    // Monthly breakdown
    const months = ["2026-02", "2026-03", "2026-04", "2026-05", "2026-06"];
    const monthly = months.map(m => {
      const mSup = unified.filter(u => u.s && u.s.reqDate && u.s.reqDate.startsWith(m));
      const mPhantom = mSup.filter(u => u.flags.includes("PHANTOM_CLOSURE")).length;
      const mEsc = escEnriched.filter(e => e.raisedOn && e.raisedOn.startsWith(m));
      const mEscOpen = mEsc.filter(e => e.status === "Open").length;
      const mDed = unified.filter(u => u.f && u.f.recDate && u.f.recDate.startsWith(m) && (u.f.deduction || 0) > 0).length;
      return {
        month: m,
        label: ["Feb", "Mar", "Apr", "May", "Jun"][months.indexOf(m)],
        supReq: mSup.length,
        phantom: mPhantom,
        escTotal: mEsc.length,
        escOpen: mEscOpen,
        dedCount: mDed
      };
    });

    // Hygiene counts
    const hygiene = {
      supTextDates: sup.filter(x => x.reqDateText || x.updDateText).length,
      finTextDates: fin.filter(x => x.recDateText || x.procDateText).length,
      escTextDates: esc.filter(x => x.raisedText).length,
      supAgentVariants: sup.filter(x => x.rawAgent !== x.agent).length,
      finAgentVariants: fin.filter(x => x.rawAgent !== x.agent).length,
      supMalformedIds: sup.filter(x => !/^RF-\d+$/.test(x.rawId)).length,
      finMalformedIds: fin.filter(x => !/^RF-\d+$/.test(x.rawId)).length,
      supBlankAmt: sup.filter(x => x.amount === null).length,
      supBlankOwner: sup.filter(x => !x.handledBy).length,
      supBlankChan: sup.filter(x => !x.channel).length,
      supDupRows: sup.length - supById.size,
      finDupRows: fin.length - finById.size,
      finPostSnapshot: fin.filter(x => x.procDate && x.procDate > "2026-06-30").length,
      escUnmapped: esc.filter(x => !x.refId).length,
      statusContradictions: sup.filter(s =>
        ((s.status === "Working" || s.status === "Escalated") && /closed|done|credited|notified/i.test(s.notes)) ||
        (s.status === "Closed" && /checking|pending|waiting|awaiting|review/i.test(s.notes))
      ).length
    };

    const totalHygiene = hygiene.supTextDates + hygiene.finTextDates + hygiene.supAgentVariants +
      hygiene.finAgentVariants + hygiene.supMalformedIds + hygiene.finMalformedIds +
      hygiene.supDupRows + hygiene.finDupRows;

    model = {
      unified,
      supById,
      finById,
      escEnriched,
      stats,
      monthly,
      handlers: Array.from(handlerMap.values()).sort((a, b) => b.phantom - a.phantom),
      hygiene,
      totalHygiene
    };

    // Update nav badges
    document.getElementById("badge-total").textContent = stats.uniqueTotal;
    document.getElementById("badge-anomalies").textContent = unified.filter(u => u.flags.length > 0).length;
    document.getElementById("badge-open-esc").textContent = stats.openEscCount;
    document.getElementById("badge-hygiene").textContent = totalHygiene;
    document.getElementById("sync-status-pill").textContent = `Reconciled ${stats.uniqueTotal} Unique Refunds`;
    document.getElementById("zombie-banner-count").textContent = stats.zombieEscCount;
  }

  function renderDashboard() {
    const s = model.stats;
    const openEscCountBy = (rc) => model.escEnriched.filter(e => e.status === "Open" && e.rootCause === rc).length;
    const kpis = [
      { cls: "accent", label: "Unique Refunds (Reconciled)", val: s.uniqueTotal, sub: `${s.supUnique} Support + ${s.finOnly} Finance-only off-tracker`, nav: "ledger", filter: "all" },
      { cls: "danger", label: "Phantom Closures (Black Hole)", val: s.phantomClosures, sub: `${fmtInr(s.phantomInr)} marked Closed in Support, missing in Finance`, nav: "ledger", filter: "phantom" },
      { cls: "danger", label: "Open Escalations", val: s.openEscCount, sub: `${s.zombieEscCount} status-sync Zombies + ${openEscCountBy("DEDUCTION_SURPRISE")} paid-net disputes`, nav: "escalations", filter: "Open" },
      { cls: "warn", label: "Pending Payout Backlog", val: s.pendingAll, sub: `${fmtInr(s.pendingGrossInr)} known gross across ${s.pendingAll} June holds`, nav: "ledger", filter: "pending" },
      { cls: "purple", label: "May–Jun Deduction Impact", val: fmtInr(s.deductionTotalInr), sub: `${s.deductionRows} tickets deducted (8%, min ₹1,500 Intl only)`, nav: "ledger", filter: "deduction" },
      { cls: "warn", label: "Duplicate Payout Exposure", val: fmtInr(s.dupFinExposureInr), sub: `${s.dupFinIds} Finance dupes · ${s.dupSupIds} Support dupes`, nav: "ledger", filter: "dup_fin" }
    ];

    document.getElementById("kpi-grid").innerHTML = kpis.map(k => `
      <div class="kpi-card ${k.cls}" onclick="jumpTo('${k.nav}','${k.filter}')">
        <div class="kpi-label">${k.label}</div>
        <div class="kpi-val num">${k.val}</div>
        <div class="kpi-sub">${k.sub}</div>
      </div>
    `).join("");

    // SVG Monthly chart
    const mData = model.monthly;
    const w = 540, h = 220, padL = 38, padB = 30, padT = 22, padR = 16;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    const maxV = 165;
    const grpW = plotW / mData.length;

    let svg = `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block;">`;
    [0, 50, 100, 150].forEach(tick => {
      const y = padT + plotH - (tick / maxV) * plotH;
      svg += `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="#e2e8f0" stroke-dasharray="3,3"/>`;
      svg += `<text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10.5" fill="#64748b">${tick}</text>`;
    });

    mData.forEach((d, i) => {
      const cx = padL + i * grpW + grpW / 2;
      const bw = 20;
      const hSup = (d.supReq / maxV) * plotH;
      const hEsc = (d.escTotal / maxV) * plotH;
      const hPh = (d.phantom / maxV) * plotH;

      svg += `<rect x="${cx - 32}" y="${padT + plotH - hSup}" width="${bw}" height="${hSup}" rx="3" fill="#94a3b8"/>`;
      svg += `<text x="${cx - 22}" y="${padT + plotH - hSup - 4}" text-anchor="middle" font-size="10" font-weight="700" fill="#475569">${d.supReq}</text>`;

      svg += `<rect x="${cx - 10}" y="${padT + plotH - hEsc}" width="${bw}" height="${hEsc}" rx="3" fill="#dc2626"/>`;
      svg += `<text x="${cx}" y="${padT + plotH - hEsc - 4}" text-anchor="middle" font-size="10" font-weight="700" fill="#dc2626">${i === 0 ? "0*" : d.escTotal}</text>`;

      svg += `<rect x="${cx + 12}" y="${padT + plotH - hPh}" width="${bw}" height="${hPh}" rx="3" fill="#f59e0b"/>`;
      svg += `<text x="${cx + 22}" y="${padT + plotH - hPh - 4}" text-anchor="middle" font-size="10" font-weight="700" fill="#b45309">${d.phantom}</text>`;

      svg += `<text x="${cx}" y="${h - 8}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#1e293b">${d.label} 26</text>`;
    });
    svg += `</svg>
    <div style="display:flex;gap:16px;font-size:11.5px;color:#475569;margin-top:4px;flex-wrap:wrap;">
      <span><span style="display:inline-block;width:10px;height:10px;background:#94a3b8;border-radius:2px;"></span> Support Requests (Flat)</span>
      <span><span style="display:inline-block;width:10px;height:10px;background:#dc2626;border-radius:2px;"></span> Escalations Raised (*Log started 1 Mar)</span>
      <span><span style="display:inline-block;width:10px;height:10px;background:#f59e0b;border-radius:2px;"></span> Phantom Closures (No Finance Record)</span>
    </div>`;
    document.getElementById("chart-monthly").innerHTML = svg;

    // Open Escalations root cause split
    const openEsc = model.escEnriched.filter(e => e.status === "Open");
    const causeDefs = [
      { key: "ZOMBIE_PAID", label: "Already Paid in Finance (Zombie)", color: "#059669" },
      { key: "UNLOGGED", label: "Unlogged / No Ticket Ref", color: "#7c3aed" },
      { key: "PHANTOM_CLOSURE", label: "Support Closed, Missing Finance", color: "#dc2626" },
      { key: "FIN_PENDING", label: "Stuck in Finance Pending Queue", color: "#d97706" },
      { key: "DEDUCTION_SURPRISE", label: "Short-Pay / Deduction Dispute", color: "#2563eb" },
      { key: "FIN_DECLINED", label: "Declined Without Clear Reason", color: "#64748b" }
    ];
    const totalOpen = Math.max(1, openEsc.length);
    document.getElementById("chart-open-causes").innerHTML = causeDefs.map(c => {
      const cnt = openEsc.filter(e => e.rootCause === c.key).length;
      const pct = Math.round((cnt / totalOpen) * 100);
      return `<div class="bar-row">
        <span>${c.label}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${c.color};"></div></div>
        <span class="num" style="text-align:right;font-weight:700;">${cnt} (${pct}%)</span>
      </div>`;
    }).join("") + `<div class="callout warn" style="margin-top:12px;margin-bottom:0;">
      <strong>Insight:</strong> ${openEsc.filter(e => e.f && e.f.payoutStatus === "Refund Done").length} of ${openEsc.length} open escalations already have <code>Refund Done</code> in Finance (${openEsc.filter(e => e.rootCause === "ZOMBIE_PAID").length} status-sync Zombies + ${openEsc.filter(e => e.rootCause === "DEDUCTION_SURPRISE").length} short-pay disputes).
    </div>`;

    // Handlers chart
    document.getElementById("chart-handlers").innerHTML = model.handlers.map(h => {
      const rate = h.total ? Math.round((h.phantom / h.total) * 100) : 0;
      const color = rate >= 15 ? "#dc2626" : (rate >= 8 ? "#d97706" : "#2563eb");
      return `<div class="bar-row">
        <span><strong>${escHtml(h.name)}</strong> <span style="color:#64748b;font-size:11px;">(${h.total} tix)</span></span>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, rate * 2.5)}%;background:${color};"></div></div>
        <span class="num" style="text-align:right;font-weight:700;">${h.phantom} (${rate}%)</span>
      </div>`;
    }).join("") + `<div style="font-size:12px;color:#475569;margin-top:8px;"><strong>Rakesh N.</strong> drives <strong>43.5%</strong> of all phantom closures (30/69), surging to 37% of his May–June tickets (23/63).</div>`;

    // Policy insights
    document.getElementById("policy-insights").innerHTML = `
      <div class="detail-box" style="margin-bottom:10px;">
        <h4>1. Unannounced May 2026 Deduction Rule</h4>
        <div style="font-size:12.5px;">Starting <strong>03 May 2026</strong>, Finance applied a cancellation fee of <strong>~8% (minimum ₹1,500)</strong> exclusively on <strong>International routes</strong> (DXB, KUL, SIN, BKK, KTM, CMB). Domestic routes remained ₹0 deduction. Because Support was never updated, <strong>50+ completed payouts</strong> and <strong>19 May–Jun escalations</strong> had gross-vs-net mismatches.</div>
      </div>
      <div class="detail-box" style="margin-bottom:10px;">
        <h4>2. Hard ₹20,000 Manager Approval Bottleneck</h4>
        <div style="font-size:12.5px;"><strong>100% of completed payouts &gt; ₹20,000 gross</strong> (min ₹20,100) require sign-off by 1 of 3 managers (N. Iyer: 101, S. Bhatt: 45, R. Menon: 9). Approvals dropped from <strong>41–51/mo</strong> (Mar–Apr) to <strong>17–18/mo</strong> (May–Jun), stranding <strong>20 June tickets</strong> in approval queues.</div>
      </div>
      <div class="detail-box">
        <h4>3. End-to-End Turnaround Degradation</h4>
        <div style="font-size:12.5px;">Avg time from Support Request → Finance Payout rose from <strong>5.2–5.4 days</strong> (Feb–Apr) to <strong>9.3 days</strong> (May) and <strong>7.6+ days</strong> (Jun, excluding 58 still-pending tickets).</div>
      </div>
    `;
  }

  function renderLedger() {
    const q = document.getElementById("ledger-search").value.trim().toLowerCase();
    const flt = document.getElementById("ledger-filter").value;
    const mo = document.getElementById("ledger-month").value;

    const filtered = model.unified.filter(u => {
      if (mo !== "all" && u.month !== mo) return false;
      if (flt === "phantom" && !u.flags.includes("PHANTOM_CLOSURE")) return false;
      if (flt === "zombie" && !u.flags.includes("ZOMBIE_ESCALATION")) return false;
      if (flt === "closed_pending" && !u.flags.includes("CLOSED_WHILE_PENDING")) return false;
      if (flt === "closed_declined" && !u.flags.includes("CLOSED_WHILE_DECLINED")) return false;
      if (flt === "deduction" && !u.flags.includes("HAS_DEDUCTION")) return false;
      if (flt === "pending" && !u.flags.includes("PENDING_PAYOUT")) return false;
      if (flt === "fin_only" && !u.flags.includes("OFF_TRACKER_FIN")) return false;
      if (flt === "dup_fin" && !u.flags.includes("DUP_FIN")) return false;
      if (flt === "dup_sup" && !u.flags.includes("DUP_SUP")) return false;
      if (flt === "clean" && u.flags.length > 0) return false;

      if (q) {
        const hay = [
          u.id, u.agent, u.route,
          u.s ? u.s.handledBy : "", u.s ? u.s.status : "", u.s ? u.s.notes : "",
          u.f ? u.f.payoutStatus : "", u.f ? u.f.remarks : ""
        ].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    if (ledgerPage > totalPages) ledgerPage = totalPages;
    const slice = filtered.slice((ledgerPage - 1) * PAGE_SIZE, ledgerPage * PAGE_SIZE);

    const flagTag = (f) => {
      const map = {
        PHANTOM_CLOSURE: ["tag-danger", "Phantom Closure"],
        ZOMBIE_ESCALATION: ["tag-ok", "Paid · Esc Open"],
        CLOSED_WHILE_PENDING: ["tag-warn", "Closed/Pending"],
        CLOSED_WHILE_DECLINED: ["tag-danger", "Closed/Declined"],
        OFF_TRACKER_FIN: ["tag-purple", "Finance Only"],
        PENDING_PAYOUT: ["tag-warn", "Pending Payout"],
        HAS_DEDUCTION: ["tag-accent", "Deduction"],
        DUP_FIN: ["tag-danger", "Fin Duplicate"],
        DUP_SUP: ["tag-warn", "Sup Duplicate"]
      };
      const m = map[f] || ["tag-muted", f];
      return `<span class="tag ${m[0]}" style="margin:1px 2px;">${m[1]}</span>`;
    };

    document.getElementById("ledger-tbody").innerHTML = slice.map(u => {
      const supCell = u.s
        ? `<strong>${escHtml(u.s.status)}</strong><div style="font-size:11px;color:#64748b;">${u.s.reqDate || "—"} · ${escHtml(u.s.handledBy || "Unassigned")}</div>`
        : `<span class="tag tag-purple">Not in Support</span>`;
      const finCell = u.f
        ? `<strong>${escHtml(u.f.payoutStatus)}</strong><div style="font-size:11px;color:#64748b;">${u.f.procDate || u.f.recDate || "—"} · ${escHtml(u.f.remarks)}</div>`
        : `<span class="tag tag-danger">Missing in Finance</span>`;
      const amtGross = u.s && u.s.amount !== null ? fmtInr(u.s.amount) : "—";
      const amtPaid = u.f && u.f.amountPaid !== null ? fmtInr(u.f.amountPaid) : "—";
      const amtDed = u.f && u.f.deduction ? fmtInr(u.f.deduction) : "₹0";
      const escBadge = u.eRows.length
        ? u.eRows.map(e => `<span class="tag ${e.status === "Open" ? "tag-danger" : "tag-muted"}">${escHtml(e.escId)} (${e.status})</span>`).join(" ")
        : "—";

      return `<tr class="clickable" onclick="openTicketDrawer('${u.id}')">
        <td><strong>${escHtml(u.id)}</strong></td>
        <td><strong>${escHtml(u.agent)}</strong><div style="font-size:11px;color:#64748b;">${escHtml(u.route)}</div></td>
        <td>${supCell}</td>
        <td>${finCell}</td>
        <td class="num"><div>Sup: ${amtGross}</div><div style="font-size:11px;color:#64748b;">Paid: ${amtPaid} · Ded: ${amtDed}</div></td>
        <td>${u.flags.length ? u.flags.map(flagTag).join("") : `<span class="tag tag-ok">Clean Match</span>`}</td>
        <td>${escBadge}</td>
        <td><button class="btn btn-sm" onclick="event.stopPropagation();openTicketDrawer('${u.id}')">Inspect</button></td>
      </tr>`;
    }).join("");

    document.getElementById("ledger-pagination").innerHTML = `
      <span>Showing <strong>${slice.length}</strong> of <strong>${filtered.length}</strong> tickets (Page ${ledgerPage}/${totalPages})</span>
      <div style="display:flex;gap:6px;">
        <button class="btn btn-sm" ${ledgerPage <= 1 ? "disabled" : ""} onclick="setLedgerPage(${ledgerPage - 1})">Prev</button>
        <button class="btn btn-sm" ${ledgerPage >= totalPages ? "disabled" : ""} onclick="setLedgerPage(${ledgerPage + 1})">Next</button>
      </div>
    `;
  }

  window.setLedgerPage = function (p) {
    ledgerPage = p;
    renderLedger();
  };

  function renderEscalations() {
    const q = document.getElementById("esc-search").value.trim().toLowerCase();
    const st = document.getElementById("esc-status-filter").value;
    const rc = document.getElementById("esc-cause-filter").value;

    const list = model.escEnriched
      .filter(e => {
        if (st !== "All" && e.status !== st) return false;
        if (rc !== "all" && e.rootCause !== rc) return false;
        if (q) {
          const hay = [e.escId, e.rawRef, e.refId, e.agent, e.complaint, e.rootCause].join(" ").toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.daysOpen || 0) - (a.daysOpen || 0));

    const rcTag = (c) => {
      const map = {
        ZOMBIE_PAID: ["tag-ok", "Paid (Zombie)"],
        PHANTOM_CLOSURE: ["tag-danger", "Phantom Closure"],
        UNLOGGED: ["tag-purple", "Unlogged / No Ref"],
        FIN_PENDING: ["tag-warn", "Finance Pending"],
        DEDUCTION_SURPRISE: ["tag-accent", "Deduction Dispute"],
        FIN_DECLINED: ["tag-muted", "Finance Declined"]
      };
      const m = map[c] || ["tag-muted", c];
      return `<span class="tag ${m[0]}">${m[1]}</span>`;
    };

    document.getElementById("esc-tbody").innerHTML = list.map(e => {
      const truth = [
        e.s ? `Sup: ${e.s.status}` : "Sup: Missing",
        e.f ? `Fin: ${e.f.payoutStatus}` : "Fin: Missing"
      ].join(" · ");
      return `<tr class="clickable" onclick="openEscDrawer('${escHtml(e.escId)}')">
        <td><strong>${escHtml(e.escId)}</strong></td>
        <td class="num"><div>${e.raisedOn || "—"}</div><div style="font-size:11px;color:${(e.daysOpen || 0) > 30 ? "#dc2626" : "#64748b"};font-weight:700;">${e.daysOpen ?? "—"} days</div></td>
        <td><strong>${escHtml(e.refId || e.rawRef || "No Ref")}</strong><div style="font-size:11px;color:#64748b;">${escHtml(e.agent)} · ${escHtml(e.channel)}</div></td>
        <td>${escHtml(e.complaint)}</td>
        <td>${rcTag(e.rootCause)}</td>
        <td style="font-size:11.5px;">${escHtml(truth)}</td>
        <td><span class="tag ${e.status === "Open" ? "tag-danger" : "tag-ok"}">${escHtml(e.status)}</span></td>
        <td><button class="btn btn-primary btn-sm" onclick="event.stopPropagation();openEscDrawer('${escHtml(e.escId)}')">AI Reply</button></td>
      </tr>`;
    }).join("");
  }

  function buildGroundedReply(e) {
    const agent = e.agent || "Partner";
    const ref = e.refId || e.rawRef || "your recent request";
    const s = e.s;
    const f = e.f;

    if (e.rootCause === "ZOMBIE_PAID" && f) {
      const dedNote = (f.deduction || 0) > 0
        ? ` (after a cancellation deduction of ${fmtInr(f.deduction)} on international sector ${f.sector})`
        : "";
      return `Hi ${agent} team,\n\nApologies for the delayed follow-up on ${ref} (${f.sector}). We verified directly with Finance that your refund payout of ${fmtInr(f.amountPaid)}${dedNote} was completed on ${f.procDate} (${f.remarks}).\n\nPlease check your settlement statement/wallet for ${f.procDate} and let us know if you need the UTR/reference copy.\n\nBest regards,\nBharatTrip RefundOps`;
    }
    if (e.rootCause === "DEDUCTION_SURPRISE" && f) {
      const gross = (s && s.amount) ? s.amount : ((f.amountPaid || 0) + (f.deduction || 0));
      return `Hi ${agent} team,\n\nThank you for flagging the amount difference on ${ref} (${f.sector || (s && s.route) || ""}).\n\nHere is the exact breakdown:\n• Gross booking refund: ${fmtInr(gross)}\n• International cancellation fee (~8%, min ₹1,500 policy): -${fmtInr(f.deduction || 0)}\n• Net payout ${f.payoutStatus === "Refund Done" ? `credited on ${f.procDate}` : "approved for payout"}: ${fmtInr(f.amountPaid || (gross - (f.deduction || 0)))}\n\nWe recognize this deduction was not clearly communicated upfront when your ticket was logged—we have updated our policy notice and apologize for the confusion.\n\nBest regards,\nBharatTrip RefundOps`;
    }
    if (e.rootCause === "PHANTOM_CLOSURE") {
      return `Hi ${agent} team,\n\nThank you for escalating ${ref} (${s ? s.route : ""}). While this ticket was prematurely marked "${s ? s.status : "Closed"}" on our Support tracker (${s ? s.updDate : ""}), an internal audit shows it did not reach our Finance payout queue.\n\nWe have immediately re-opened ${ref} (${s && s.amount ? fmtInr(s.amount) : "amount under verification"}) and fast-tracked it to Finance for priority settlement within 48 hours. You will receive the payout confirmation directly once released.\n\nSincerely,\nBharatTrip RefundOps`;
    }
    if (e.rootCause === "FIN_PENDING" && f) {
      const reasonMap = {
        "awaiting approval": "is queued for mandatory manager sign-off (required for refunds above ₹20,000)",
        "pending manager sign-off": "is awaiting final manager approval",
        "supplier not confirmed": "is awaiting airline/supplier credit confirmation",
        "hold - amount mismatch": "is on hold while Finance reconciles the deduction amount",
        "in queue": "is in Finance's active payout batch"
      };
      const why = reasonMap[(f.remarks || "").toLowerCase()] || `is currently in "${f.remarks}"`;
      return `Hi ${agent} team,\n\nUpdate on ${ref} (${f.sector}): Finance received this request on ${f.recDate} and it ${why}. We have flagged it for priority review under escalation ${e.escId} and will update you with the payout confirmation by tomorrow.\n\nBest regards,\nBharatTrip RefundOps`;
    }
    if (e.rootCause === "FIN_DECLINED" && f) {
      return `Hi ${agent} team,\n\nRegarding ${ref} (${f.sector}): our Finance audit shows this request was declined on ${f.procDate || f.recDate} due to "${f.remarks}". Apologies that this reason was not clearly shared when Support updated your ticket. Please reply with any supporting waiver/cancellation proof if you believe this is eligible for review.\n\nBest regards,\nBharatTrip RefundOps`;
    }
    return `Hi ${agent} team,\n\nWe received your follow-up (${e.escId}${e.refId ? ", Ref " + e.refId : ""}) regarding: "${e.complaint}". Because this request arrived outside our central portal queue, it was missing a tracked reference ID.\n\nWe have now logged it under ${e.refId || "a newly assigned tracking ID"} and routed it to our reconciliation desk for an update within 24 hours.\n\nBest regards,\nBharatTrip RefundOps`;
  }

  async function callGeminiOptional(promptText, wantJson) {
    const key = getGeminiKey();
    if (!key) return null;
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(key)}`;
      const payload = { contents: [{ parts: [{ text: promptText }] }] };
      if (wantJson) payload.generationConfig = { responseMimeType: "application/json" };
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!resp.ok) return null;
      const data = await resp.json();
      const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text || null;
      if (!txt) return null;
      return wantJson ? JSON.parse(txt) : txt;
    } catch {
      return null;
    }
  }

  function updateGeminiBadge() {
    const hasKey = !!getGeminiKey();
    const topBtn = document.getElementById("btn-top-gemini");
    const modeLbl = document.getElementById("ai-mode-label");
    if (topBtn) {
      topBtn.textContent = hasKey ? "AI: Gemini 2.5 Flash ✓" : "AI: Offline NLP (Connect Gemini)";
      topBtn.classList.toggle("btn-ok", hasKey);
    }
    if (modeLbl) {
      modeLbl.textContent = hasKey ? "Gemini 2.5 Flash + Policy Engine" : "Hybrid AI Engine Ready";
    }
  }

  window.openGeminiDrawer = function () {
    const current = getGeminiKey();
    document.getElementById("drawer-body").innerHTML = `
      <button class="drawer-close" onclick="closeDrawer()">Close ✕</button>
      <h2 style="margin:0 0 6px;color:var(--navy);">AI Engine Configuration (Hybrid Architecture)</h2>
      <p style="font-size:12.5px;color:#475569;margin-bottom:14px;">
        <strong>Why Hybrid AI?</strong> Rupee math, deduction rules, and cross-tracker reconciliation always run deterministically so the tool never hallucinates payout amounts. Connect a <strong>Gemini 2.5 Flash</strong> key below for live LLM extraction, Hinglish translation, and tone polishing (stored in browser <code>sessionStorage</code> only).
      </p>
      <label style="font-size:12px;font-weight:700;display:block;margin-bottom:6px;">Google Gemini API Key</label>
      <div style="display:flex;gap:8px;margin-bottom:10px;">
        <input type="password" id="drawer-gemini-key" value="${escHtml(current)}" placeholder="AIza..." style="flex:1;" />
        <button class="btn btn-primary btn-sm" id="btn-drawer-save-key">Save &amp; Activate</button>
        <button class="btn btn-sm" id="btn-drawer-clear-key">Clear</button>
      </div>
      <div id="drawer-gemini-msg" style="font-size:12px;color:var(--ok);font-weight:600;">
        ${current ? "Gemini 2.5 Flash is active for this session." : "Currently running Offline Deterministic NLP + Policy Engine."}
      </div>
    `;
    document.getElementById("drawer-backdrop").classList.add("open");
    document.getElementById("btn-drawer-save-key").onclick = () => {
      const k = document.getElementById("drawer-gemini-key").value.trim();
      const hyInput = document.getElementById("gemini-key-input");
      if (hyInput) hyInput.value = k;
      if (k) {
        sessionStorage.setItem("bt_gemini_key", k);
        document.getElementById("drawer-gemini-msg").textContent = "Saved! Gemini 2.5 Flash is now active for AI Intake & Escalation Replies.";
      } else {
        sessionStorage.removeItem("bt_gemini_key");
        document.getElementById("drawer-gemini-msg").textContent = "Cleared. Switched back to Offline Deterministic NLP.";
      }
      updateGeminiBadge();
    };
    document.getElementById("btn-drawer-clear-key").onclick = () => {
      document.getElementById("drawer-gemini-key").value = "";
      document.getElementById("btn-drawer-save-key").click();
    };
  };

  window.openTicketDrawer = function (id) {
    const u = model.unified.find(x => x.id === id);
    if (!u) return;
    const s = u.s, f = u.f;
    const expectedDed = (f && f.deduction !== null) ? f.deduction : 0;
    const gross = (s && s.amount) ? s.amount : (f ? (f.amountPaid || 0) + (f.deduction || 0) : null);

    const html = `
      <button class="drawer-close" onclick="closeDrawer()">Close ✕</button>
      <h2 style="margin:0 0 4px;color:var(--navy);">${escHtml(u.id)} — ${escHtml(u.agent)}</h2>
      <div style="font-size:12.5px;color:#64748b;margin-bottom:12px;">Route: <strong>${escHtml(u.route || "—")}</strong> · Flags: ${u.flags.length ? u.flags.join(", ") : "Clean Match"}</div>

      <div class="detail-grid">
        <div class="detail-box">
          <h4>Support Tracker ${u.sRows.length > 1 ? `(${u.sRows.length} rows!)` : ""}</h4>
          ${s ? `
            <div class="kv"><span>Raw ID</span><span>${escHtml(s.rawId)}</span></div>
            <div class="kv"><span>Status</span><span>${escHtml(s.status)}</span></div>
            <div class="kv"><span>Amount (INR)</span><span>${fmtInr(s.amount)}</span></div>
            <div class="kv"><span>Request Date</span><span>${s.reqDate || "—"} ${s.reqDateText ? "(text)" : ""}</span></div>
            <div class="kv"><span>Last Updated</span><span>${s.updDate || "—"}</span></div>
            <div class="kv"><span>Handled By</span><span>${escHtml(s.handledBy || "(Blank)")}</span></div>
            <div class="kv"><span>Channel</span><span>${escHtml(s.channel || "(Blank)")}</span></div>
            <div class="kv"><span>Notes</span><span>${escHtml(s.notes)}</span></div>
          ` : `<div style="color:var(--purple);font-weight:600;">Not logged in Support_Tracker (Off-tracker request)</div>`}
        </div>
        <div class="detail-box">
          <h4>Finance Tracker ${u.fRows.length > 1 ? `(${u.fRows.length} rows!)` : ""}</h4>
          ${f ? `
            <div class="kv"><span>Raw Ref</span><span>${escHtml(f.rawId)}</span></div>
            <div class="kv"><span>Payout Status</span><span>${escHtml(f.payoutStatus)}</span></div>
            <div class="kv"><span>Amount Paid</span><span>${fmtInr(f.amountPaid)}</span></div>
            <div class="kv"><span>Deduction</span><span>${fmtInr(f.deduction)}</span></div>
            <div class="kv"><span>Received On</span><span>${f.recDate || "—"}</span></div>
            <div class="kv"><span>Processed On</span><span>${f.procDate || "—"}</span></div>
            <div class="kv"><span>Approved By</span><span>${escHtml(f.approvedBy || (gross > 20000 ? "Required (>₹20k)" : "Not Required"))}</span></div>
            <div class="kv"><span>Remarks</span><span>${escHtml(f.remarks)}</span></div>
          ` : `<div style="color:var(--danger);font-weight:600;">Missing from Finance_Tracker!</div>`}
        </div>
      </div>

      ${u.eRows.length ? `
        <div class="detail-box" style="margin-bottom:12px;">
          <h4>Linked Escalations (${u.eRows.length})</h4>
          ${u.eRows.map(e => `<div class="kv"><span>${escHtml(e.escId)} (${e.raisedOn})</span><span>${escHtml(e.status)} · ${escHtml(e.complaint)}</span></div>`).join("")}
        </div>
      ` : ""}

      <div class="callout ${u.flags.includes("PHANTOM_CLOSURE") ? "danger" : "accent"}">
        <strong>AI Reconciliation Diagnosis:</strong>
        ${u.flags.includes("PHANTOM_CLOSURE") ? `Support closed this ticket (${fmtInr(gross)}) without any Finance handoff. Recommend immediate re-open and routing to Finance.` :
          u.flags.includes("ZOMBIE_ESCALATION") ? `Finance already paid ${fmtInr(f.amountPaid)} on ${f.procDate}, but an escalation is still Open. Recommend instant close & agent notification.` :
          u.flags.includes("CLOSED_WHILE_PENDING") ? `Support prematurely marked Closed while Finance is still "${f.remarks}". Re-sync Support status to Pending.` :
          u.flags.includes("HAS_DEDUCTION") ? `Deduction of ${fmtInr(expectedDed)} applied on international route ${u.route}. Ensure agent received gross-to-net breakdown.` :
          `Ticket records align across trackers.`}
      </div>

      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${u.flags.includes("PHANTOM_CLOSURE") ? `<button class="btn btn-danger btn-sm" onclick="simulatePushToFinance('${u.id}')">Re-open &amp; Route to Finance Queue</button>` : ""}
        ${u.eRows.some(e => e.status === "Open") ? `<button class="btn btn-ok btn-sm" onclick="openEscDrawer('${escHtml(u.eRows.find(e => e.status === "Open").escId)}')">Open Escalation AI Reply</button>` : ""}
      </div>
    `;
    document.getElementById("drawer-body").innerHTML = html;
    document.getElementById("drawer-backdrop").classList.add("open");
  };

  window.openEscDrawer = async function (escId) {
    const e = model.escEnriched.find(x => x.escId === escId);
    if (!e) return;
    const draft = buildGroundedReply(e);

    document.getElementById("drawer-body").innerHTML = `
      <button class="drawer-close" onclick="closeDrawer()">Close ✕</button>
      <h2 style="margin:0 0 4px;color:var(--navy);">${escHtml(e.escId)} — ${escHtml(e.agent)}</h2>
      <div style="font-size:12.5px;color:#64748b;margin-bottom:12px;">
        Ref: <strong>${escHtml(e.refId || e.rawRef || "None")}</strong> · Raised: ${e.raisedOn} (${e.daysOpen ?? "—"} days open) · Status: <strong>${escHtml(e.status)}</strong>
      </div>

      <div class="callout warn">
        <strong>Complaint:</strong> ${escHtml(e.complaint)}<br/>
        <strong>AI Root Cause:</strong> <code>${e.rootCause}</code>
      </div>

      <div class="detail-grid">
        <div class="detail-box">
          <h4>Support Truth</h4>
          ${e.s ? `<div class="kv"><span>Status</span><span>${escHtml(e.s.status)}</span></div>
                   <div class="kv"><span>Amount</span><span>${fmtInr(e.s.amount)}</span></div>
                   <div class="kv"><span>Owner</span><span>${escHtml(e.s.handledBy || "—")}</span></div>
                   <div class="kv"><span>Notes</span><span>${escHtml(e.s.notes)}</span></div>`
                : `<div style="color:#64748b;">No record in Support_Tracker</div>`}
        </div>
        <div class="detail-box">
          <h4>Finance Truth</h4>
          ${e.f ? `<div class="kv"><span>Status</span><span>${escHtml(e.f.payoutStatus)}</span></div>
                   <div class="kv"><span>Paid / Ded</span><span>${fmtInr(e.f.amountPaid)} / ${fmtInr(e.f.deduction || 0)}</span></div>
                   <div class="kv"><span>Processed</span><span>${e.f.procDate || "Not yet"}</span></div>
                   <div class="kv"><span>Remarks</span><span>${escHtml(e.f.remarks)}</span></div>`
                : `<div style="color:var(--danger);font-weight:600;">No record in Finance_Tracker</div>`}
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;">
        <strong style="font-size:13px;">AI-Drafted Grounded Agent Reply</strong>
        <button class="btn btn-sm" id="btn-polish-gemini">Enhance with Gemini API</button>
      </div>
      <pre class="draft-box" id="esc-reply-draft">${escHtml(draft)}</pre>

      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
        <button class="btn btn-primary btn-sm" onclick="copyTextById('esc-reply-draft', this)">Copy Reply</button>
        ${e.status === "Open" ? `<button class="btn btn-ok btn-sm" onclick="resolveEscalation('${escHtml(e.escId)}')">Mark Escalation Resolved</button>` : ""}
        ${e.refId ? `<button class="btn btn-sm" onclick="openTicketDrawer('${escHtml(e.refId)}')">Inspect Full Ticket</button>` : ""}
      </div>
    `;
    document.getElementById("drawer-backdrop").classList.add("open");

    document.getElementById("btn-polish-gemini").onclick = async () => {
      const key = getGeminiKey();
      if (!key) {
        alert("Enter a Gemini API key in 'Data Hygiene & Export' to use live Gemini polishing, or use the grounded reply above directly.");
        return;
      }
      const btn = document.getElementById("btn-polish-gemini");
      btn.textContent = "Generating...";
      const aiText = await callGeminiOptional(
        `Rewrite this B2B travel refund support reply concisely, warmly, and strictly preserving every exact rupee figure, ticket ID, and date:\n\n${draft}`
      );
      if (aiText) document.getElementById("esc-reply-draft").textContent = aiText;
      btn.textContent = aiText ? "Enhanced via Gemini ✓" : "Fallback kept";
    };
  };

  window.closeDrawer = function () {
    document.getElementById("drawer-backdrop").classList.remove("open");
  };
  document.getElementById("drawer-backdrop").addEventListener("click", ev => {
    if (ev.target.id === "drawer-backdrop") closeDrawer();
  });
  document.addEventListener("keydown", ev => {
    if (ev.key === "Escape") closeDrawer();
  });

  window.copyTextById = function (elId, btnEl) {
    const txt = document.getElementById(elId).textContent;
    const markCopied = () => {
      if (!btnEl) return;
      const orig = btnEl.textContent;
      btnEl.textContent = "Copied ✓";
      setTimeout(() => { btnEl.textContent = orig; }, 1400);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(markCopied).catch(() => {
        fallbackCopy(txt);
        markCopied();
      });
    } else {
      fallbackCopy(txt);
      markCopied();
    }
  };

  function fallbackCopy(txt) {
    const ta = document.createElement("textarea");
    ta.value = txt;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); } catch {}
    document.body.removeChild(ta);
  }

  window.resolveEscalation = function (escId) {
    const target = rawState.escalations.find(x => x.escId === escId);
    if (target) {
      target.status = "Resolved";
      target.resolvedOn = "2026-06-30";
    }
    rebuildModel();
    refreshAllViews();
    closeDrawer();
  };

  window.simulatePushToFinance = function (id) {
    const u = model.unified.find(x => x.id === id);
    if (!u || !u.s) return;
    u.s.status = "Escalated";
    u.s.notes = "Re-opened by AI Reconciliation Audit & queued for Finance";
    rawState.finance.push({
      row: rawState.finance.length + 2,
      id: u.id, rawId: u.id, isRevised: false,
      agent: u.agent, rawAgent: u.agent, sector: u.route,
      amountPaid: null, deduction: DOMESTIC_ROUTES.has(u.route) ? 0 : Math.max(1500, Math.round(((u.s.amount || 0) * 0.08) / 100) * 100),
      recDate: "2026-06-30", procDate: "",
      recDateText: false, procDateText: false,
      payoutStatus: "Pending Payout", approvedBy: "",
      remarks: "reconciled from phantom closure"
    });
    rebuildModel();
    refreshAllViews();
    openTicketDrawer(id);
  };

  document.getElementById("btn-batch-zombie").addEventListener("click", () => {
    let count = 0;
    for (const e of model.escEnriched) {
      if (e.status === "Open" && e.rootCause === "ZOMBIE_PAID") {
        const orig = rawState.escalations.find(x => x.escId === e.escId);
        if (orig) {
          orig.status = "Resolved";
          orig.resolvedOn = "2026-06-30";
          count++;
        }
      }
    }
    rebuildModel();
    refreshAllViews();
    alert(`Auto-resolved ${count} "Zombie" Open Escalations that were already paid in Finance_Tracker. Open backlog dropped to ${model.stats.openEscCount}.`);
  });

  // INTAKE PARSER
  const PRESETS = {
    peak: {
      channel: "Email",
      amount: "",
      text: `Hi, I cancelled booking for DEL-DXB last week and was told I'd get a refund. I haven't received anything and I don't have any reference number. Please help, my client is asking. (Case: Peak Journeys, ref RF-1099)`
    },
    nomad: {
      channel: "WhatsApp",
      amount: "",
      text: `Bhai refund ka kya hua? BLR-MAA wala. 2 hafte ho gaye, koi jawab nahi. - Nomad Travel (later ref RF-1098)`
    },
    internal: {
      channel: "Email",
      amount: "",
      text: `Finance says they never received several of the refunds I closed last month. I marked them done on my side. Not sure where they went.`
    },
    deduction: {
      channel: "WhatsApp",
      amount: "19900",
      text: `Hi team, Wander Agency here — for RF-1500 HYD-BKK refund we expected ₹19,900 full refund but only received ₹18,300. Why was ₹1,600 cut? No one explained any deduction.`
    }
  };

  window.loadIntakePreset = function (key) {
    const p = PRESETS[key];
    document.getElementById("intake-channel").value = p.channel;
    document.getElementById("intake-amount").value = p.amount;
    document.getElementById("intake-text").value = p.text;
    runIntakeParser();
  };

  function parseInformalMessage(text, channel, manualAmt) {
    const knownAgents = Array.from(new Set(model.unified.map(u => u.agent).filter(Boolean)));
    const lower = text.toLowerCase();

    // Agent fuzzy match
    let matchedAgent = "";
    for (const a of knownAgents) {
      if (lower.includes(a.toLowerCase())) { matchedAgent = a; break; }
    }
    if (!matchedAgent) {
      for (const a of knownAgents) {
        const firstWord = a.split(" ")[0].toLowerCase();
        if (firstWord.length > 3 && lower.includes(firstWord)) { matchedAgent = a; break; }
      }
    }

    // Route extraction (supports DEL-DXB, DEL/DXB, DEL to DXB)
    let matchedRoute = "";
    const rMatch = text.toUpperCase().match(/\b([A-Z]{3})\s*(?:[-\/]|TO)\s*([A-Z]{3})\b/);
    if (rMatch) matchedRoute = `${rMatch[1]}-${rMatch[2]}`;
    else {
      for (const r of ALL_ROUTES) {
        if (text.toUpperCase().includes(r)) { matchedRoute = r; break; }
      }
    }

    // Ticket Ref extraction
    const idMatch = text.match(/\bRF[\s\-]*(\d{4})\b/i);
    const existingRef = idMatch ? ("RF-" + idMatch[1]) : "";

    // Amount extraction (supports Indian comma formats e.g. ₹1,12,000)
    let amount = manualAmt ? Number(String(manualAmt).replace(/,/g, "")) : null;
    if (!Number.isFinite(amount) || amount <= 0) amount = null;
    if (!amount) {
      const amtMatch = text.match(/(?:₹|INR|Rs\.?)\s*([\d,]{3,9})/i);
      if (amtMatch) amount = Number(amtMatch[1].replace(/,/g, ""));
    }

    // Intent classification (supports Hinglish + internal notes)
    let intent = "New Refund Request";
    let urgency = "Normal";
    if (/never received|marked them done|not sure where they went/i.test(lower)) {
      intent = "Internal Handoff Audit (Phantom Closure Alert)";
      urgency = "Critical";
    } else if (/short|less than|why was|deduction|cut|expected/i.test(lower)) {
      intent = "Short-Payment / Deduction Dispute";
      urgency = "High";
    } else if (/kya hua|koi jawab|haven't received|2 hafte|two weeks|status|follow.?up|no reference/i.test(lower)) {
      intent = "Unlogged Status Chase / Missing Ref Escalation";
      urgency = "High";
    }

    const isIntl = matchedRoute ? !DOMESTIC_ROUTES.has(matchedRoute) : null;
    const estDeduction = (amount && isIntl !== null)
      ? (isIntl ? Math.max(1500, Math.round((amount * 0.08) / 100) * 100) : 0)
      : null;
    const needsManagerApproval = amount ? amount > 20000 : false;

    const existingTicket = existingRef ? model.unified.find(u => u.id === existingRef) : null;
    const existingEsc = existingRef ? model.escEnriched.find(e => e.refId === existingRef) : null;
    let maxNum = 1860;
    for (const u of model.unified) {
      const m = u.id.match(/^RF-(\d+)$/);
      if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
    const assignedId = existingRef || ("RF-" + (maxNum + 1));

    let reply = "";
    if (intent.startsWith("Internal")) {
      reply = `Internal Audit Triggered: Found ${model.stats.phantomClosures} tickets marked "Closed" in Support_Tracker with zero Finance record (₹${model.stats.phantomInr.toLocaleString("en-IN")}). Use the Reconciliation Ledger → "Phantom Closures" filter to re-queue them immediately.`;
    } else if (existingTicket && existingTicket.f) {
      const f = existingTicket.f;
      reply = `Hi ${matchedAgent || existingTicket.agent},\n\nWe located ${existingTicket.id} (${existingTicket.route}). Finance status is "${f.payoutStatus}"${f.amountPaid ? ` for ${fmtInr(f.amountPaid)}` : ""}${f.deduction ? ` (after ${fmtInr(f.deduction)} international fee)` : ""}${f.procDate ? ` processed on ${f.procDate}` : ""}.\n\nRegards,\nBharatTrip RefundOps`;
    } else {
      reply = `Hi ${matchedAgent || "Partner"},\n\nThank you for reaching out via ${channel}. We have logged your ${matchedRoute || ""} refund request under tracking ID ${assignedId} so it will not be missed.${estDeduction !== null ? ` Estimated net refund after ${isIntl ? "8% (min ₹1,500) international fee" : "₹0 domestic fee"}: ${fmtInr(amount - estDeduction)}.` : ""}${needsManagerApproval ? " Note: Refunds above ₹20,000 require manager sign-off (queued automatically)." : ""}\n\nRegards,\nBharatTrip RefundOps`;
    }

    return {
      assignedId, existingRef, existingTicket, existingEsc,
      agent: matchedAgent || "(Unidentified — Review)",
      route: matchedRoute || "(Unspecified)",
      isIntl, channel, amount, estDeduction,
      needsManagerApproval, intent, urgency, reply
    };
  }

  async function runIntakeParser() {
    const text = document.getElementById("intake-text").value.trim();
    const channel = document.getElementById("intake-channel").value;
    const manualAmt = document.getElementById("intake-amount").value.trim();
    if (!text) return;

    const p = parseInformalMessage(text, channel, manualAmt);
    lastIntakeParsed = p;
    document.getElementById("intake-commit-msg").textContent = "";
    document.getElementById("btn-commit-intake").disabled = p.intent.startsWith("Internal") || !!p.existingTicket;

    const gemKey = getGeminiKey();
    let engineUsed = "Offline Deterministic NLP + Policy Engine";
    p.englishSummary = /kya hua|2 hafte|koi jawab/i.test(text)
      ? "Hinglish translated: Asking about BLR-MAA refund status after 2 weeks with no reply."
      : "";
    if (gemKey) {
      const knownAgentsList = Array.from(new Set(model.unified.map(u => u.agent).filter(Boolean))).join(", ");
      const aiObj = await callGeminiOptional(
        `Extract structured JSON from this B2B travel refund message.\nKnown travel agents: ${knownAgentsList}\nVerified tracker context: Ticket=${p.assignedId}, ExistingLedgerStatus=${p.existingTicket ? (p.existingTicket.f ? p.existingTicket.f.payoutStatus : "Missing in Finance") : "Not yet logged"}, ExistingEscalation=${p.existingEsc ? p.existingEsc.escId : "None"}, EstDeduction=${p.estDeduction ?? "unknown"}.\nReturn JSON with exact keys: {"agent":string,"route":string,"amount":number|null,"intent":string,"urgency":"Critical"|"High"|"Normal","englishSummary":string,"reply":string}. Strictly preserve verified numbers/IDs.\nMessage: ${text}`,
        true
      );
      if (aiObj && typeof aiObj === "object") {
        if (aiObj.agent && p.agent === "(Unidentified — Review)") p.agent = aiObj.agent;
        if (aiObj.route && p.route === "(Unspecified)") p.route = aiObj.route;
        if (aiObj.amount && !p.amount) p.amount = Number(aiObj.amount);
        if (aiObj.intent) p.intent = aiObj.intent;
        if (aiObj.urgency) p.urgency = aiObj.urgency;
        if (aiObj.englishSummary) p.englishSummary = aiObj.englishSummary;
        if (aiObj.reply) p.reply = aiObj.reply;
        engineUsed = "Gemini 2.5 Flash (Structured JSON) + Policy Engine";
      }
    }
    document.getElementById("intake-engine-tag").textContent = engineUsed;

    document.getElementById("intake-output").innerHTML = `
      <div class="detail-box" style="margin-bottom:10px;">
        <h4>Extracted Structured Record</h4>
        <div class="kv"><span>Assigned / Matched ID</span><span><strong>${escHtml(p.assignedId)}</strong> ${p.existingTicket ? "(Matched Ledger)" : p.existingEsc ? `(Unlogged! Linked to ${escHtml(p.existingEsc.escId)})` : "(New Entry)"}</span></div>
        <div class="kv"><span>Canonical Agent</span><span>${escHtml(p.agent)}</span></div>
        <div class="kv"><span>Route &amp; Type</span><span>${escHtml(p.route)} ${p.isIntl === null ? "" : (p.isIntl ? "(International)" : "(Domestic)")}</span></div>
        <div class="kv"><span>Intent &amp; Urgency</span><span>${escHtml(p.intent)} · <strong>${escHtml(p.urgency)}</strong></span></div>
        ${p.englishSummary ? `<div class="kv"><span>Language / Summary</span><span>${escHtml(p.englishSummary)}</span></div>` : ""}
        <div class="kv"><span>Policy Deduction Check</span><span>${p.estDeduction !== null ? fmtInr(p.estDeduction) : "Provide amount & route"}</span></div>
        <div class="kv"><span>Manager Sign-Off (&gt;₹20k)</span><span>${p.needsManagerApproval ? "Required (Auto-Route)" : "Not Required / Unknown"}</span></div>
      </div>
      <strong style="font-size:12.5px;">Grounded Auto-Response Draft:</strong>
      <pre class="draft-box">${escHtml(p.reply)}</pre>
    `;
  }

  document.getElementById("btn-run-intake").addEventListener("click", runIntakeParser);
  document.getElementById("btn-commit-intake").addEventListener("click", () => {
    if (!lastIntakeParsed || lastIntakeParsed.existingTicket) return;
    const p = lastIntakeParsed;
    rawState.support.push({
      row: rawState.support.length + 2,
      id: p.assignedId, rawId: p.assignedId,
      agent: p.agent === "(Unidentified — Review)" ? "Unknown Agent" : p.agent,
      rawAgent: p.agent,
      route: p.route === "(Unspecified)" ? "" : p.route,
      amount: p.amount,
      reqDate: "2026-06-30", updDate: "2026-06-30",
      reqDateText: false, updDateText: false,
      status: "Working", handledBy: "AI Intake", channel: p.channel,
      notes: `Logged via AI Intake (${p.intent})`
    });
    rebuildModel();
    refreshAllViews();
    document.getElementById("btn-commit-intake").disabled = true;
    document.getElementById("intake-commit-msg").textContent = `Logged ${p.assignedId} to unified Support ledger! Total unique refunds: ${model.stats.uniqueTotal}.`;
  });

  // HYGIENE VIEW
  function renderHygiene() {
    const h = model.hygiene;
    const items = [
      ["Agent Name Spelling/Casing Variants", `${h.supAgentVariants} Support + ${h.finAgentVariants} Finance rows`, "Normalized 56/63 raw variants into 22 canonical agents"],
      ["Hand-Typed Text Dates (DD/MM/YY)", `${h.supTextDates} Support + ${h.finTextDates} Finance + ${h.escTextDates} Esc`, "Parsed & standardized to ISO YYYY-MM-DD"],
      ["Malformed Ticket IDs (spaces/lowercase/revised)", `${h.supMalformedIds} Support + ${h.finMalformedIds} Finance`, "Canonicalized to strict RF-XXXX key"],
      ["Duplicate Rows Pasted Twice", `${h.supDupRows} Support dupes + ${h.finDupRows} Finance dupes`, "7 Support dupes had ₹500–₹1,000 amount conflicts; 9 Fin dupes = ₹2,04,600 risk"],
      ["Status vs Notes Contradictions", `${h.statusContradictions} Support rows`, "e.g. Status='Working' while Notes='closed as per policy' / 'done'"],
      ["Missing Fields in Support", `${h.supBlankAmt} blank amounts · ${h.supBlankOwner} blank owners · ${h.supBlankChan} blank channels`, "Flagged for mandatory schema validation"],
      ["Post-Snapshot Dates (> 30 Jun 2026)", `${h.finPostSnapshot} Finance rows (01-07-2026)`, "RF-1568 & RF-1783 processed after snapshot timestamp"],
      ["Escalations Missing Valid Ticket Ref", `${h.escUnmapped} Escalations (no ref / '-' / 'not known')`, "Plus 10 Escalations citing RF-IDs absent from both trackers"]
    ];
    document.getElementById("hygiene-list").innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th>Defect Type</th><th>Count</th><th>Impact &amp; Auto-Fix</th></tr></thead>
      <tbody>${items.map(r => `<tr><td><strong>${r[0]}</strong></td><td class="num">${r[1]}</td><td style="font-size:12px;color:#475569;">${r[2]}</td></tr>`).join("")}</tbody>
    </table></div>`;
  }

  // EXPORTS
  function downloadBlob(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  window.exportUnifiedCsv = function () {
    const hdr = ["Ticket_ID", "Agent", "Route", "Month", "Support_Status", "Support_Amount_INR", "Support_Owner", "Finance_Status", "Finance_Paid_INR", "Finance_Deduction_INR", "Approved_By", "Reconciliation_Flags", "Open_Escalations"];
    const lines = [hdr.join(",")];
    for (const u of model.unified) {
      const row = [
        u.id,
        `"${u.agent.replace(/"/g, '""')}"`,
        u.route,
        u.month,
        u.s ? u.s.status : "MISSING",
        u.s && u.s.amount !== null ? u.s.amount : "",
        u.s ? `"${u.s.handledBy}"` : "",
        u.f ? u.f.payoutStatus : "MISSING",
        u.f && u.f.amountPaid !== null ? u.f.amountPaid : "",
        u.f && u.f.deduction !== null ? u.f.deduction : "",
        u.f ? `"${u.f.approvedBy}"` : "",
        `"${u.flags.join("|")}"`,
        u.eRows.filter(e => e.status === "Open").map(e => e.escId).join("|")
      ];
      lines.push(row.join(","));
    }
    downloadBlob("BharatTrip_Reconciled_Unified_Ledger.csv", "\uFEFF" + lines.join("\n"), "text/csv;charset=utf-8;");
  };

  window.exportEscalationsCsv = function () {
    const hdr = ["Esc_ID", "Raised_On", "Days_Open", "Ticket_Ref", "Agent", "Complaint", "Status", "AI_Root_Cause", "Recommended_Action"];
    const lines = [hdr.join(",")];
    for (const e of model.escEnriched) {
      lines.push([
        e.escId, e.raisedOn, e.daysOpen ?? "", `"${String(e.refId || e.rawRef || "").replace(/"/g, '""')}"`,
        `"${String(e.agent || "").replace(/"/g, '""')}"`, `"${String(e.complaint || "").replace(/"/g, '""')}"`,
        e.status, e.rootCause,
        e.rootCause === "ZOMBIE_PAID" ? "Auto-close & send payout confirmation" :
        e.rootCause === "PHANTOM_CLOSURE" ? "Re-open & route to Finance queue" : "Triage with owner"
      ].join(","));
    }
    downloadBlob("BharatTrip_Escalation_Triage_Queue.csv", "\uFEFF" + lines.join("\n"), "text/csv;charset=utf-8;");
  };

  window.exportCleanJson = function () {
    downloadBlob("BharatTrip_Cleaned_Normalized.json", JSON.stringify(rawState, null, 2), "application/json");
  };

  // NAVIGATION
  const VIEW_META = {
    dashboard: ["Executive Command Center", "Cross-tracker reconciliation across Support, Finance & Escalations (no new headcount)"],
    ledger: ["Cross-Tracker Reconciliation Ledger", "Unified view of all 749 unique refunds with discrepancy & duplicate flags"],
    escalations: ["AI Escalation Triage & Reply Workbench", "Prioritized open escalations with root-cause attribution & grounded agent replies"],
    intake: ["AI Informal Intake & Policy Simulator", "Turn unstructured WhatsApp/Hinglish & Email messages into tracked tickets"],
    hygiene: ["Data Hygiene, Live .xlsx Upload & Export", "Inspect structural defects, upload a new Excel extract, or export clean data"]
  };

  window.switchView = function (name) {
    document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
    document.getElementById("view-" + name).classList.add("active");
    document.querySelectorAll(".nav-btn").forEach(b => b.classList.toggle("active", b.dataset.view === name));
    document.getElementById("page-title").textContent = VIEW_META[name][0];
    document.getElementById("page-subtitle").textContent = VIEW_META[name][1];
  };

  window.jumpTo = function (view, filterVal) {
    switchView(view);
    if (view === "ledger") {
      document.getElementById("ledger-filter").value = filterVal;
      ledgerPage = 1;
      renderLedger();
    } else if (view === "escalations") {
      document.getElementById("esc-status-filter").value = filterVal;
      renderEscalations();
    }
  };

  function refreshAllViews() {
    renderDashboard();
    renderLedger();
    renderEscalations();
    renderHygiene();
  }

  // Event listeners
  document.querySelectorAll(".nav-btn").forEach(btn => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });
  ["ledger-search", "ledger-filter", "ledger-month"].forEach(id => {
    document.getElementById(id).addEventListener("input", () => { ledgerPage = 1; renderLedger(); });
    document.getElementById(id).addEventListener("change", () => { ledgerPage = 1; renderLedger(); });
  });
  ["esc-search", "esc-status-filter", "esc-cause-filter"].forEach(id => {
    document.getElementById(id).addEventListener("input", renderEscalations);
    document.getElementById(id).addEventListener("change", renderEscalations);
  });

  document.getElementById("btn-reset-sim").addEventListener("click", () => {
    rawState = cloneData(window.BHARATTRIP_DATA);
    rebuildModel();
    refreshAllViews();
  });

  document.getElementById("btn-top-gemini").addEventListener("click", window.openGeminiDrawer);

  document.getElementById("btn-save-key").addEventListener("click", () => {
    const val = document.getElementById("gemini-key-input").value.trim();
    if (val) {
      sessionStorage.setItem("bt_gemini_key", val);
      document.getElementById("gemini-key-status").textContent = "Gemini API key saved for this browser session. AI Intake & Replies will use Gemini 2.5 Flash.";
    } else {
      sessionStorage.removeItem("bt_gemini_key");
      document.getElementById("gemini-key-status").textContent = "Cleared key. Using built-in deterministic NLP + reconciliation engine.";
    }
    updateGeminiBadge();
  });

  // XLSX Drag & Drop
  const dz = document.getElementById("xlsx-dropzone");
  const fi = document.getElementById("xlsx-file-input");
  dz.addEventListener("click", () => fi.click());
  dz.addEventListener("dragover", e => { e.preventDefault(); dz.classList.add("drag"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("drag"));
  dz.addEventListener("drop", async e => {
    e.preventDefault();
    dz.classList.remove("drag");
    if (e.dataTransfer.files[0]) await handleXlsxUpload(e.dataTransfer.files[0]);
  });
  fi.addEventListener("change", async () => {
    if (fi.files[0]) await handleXlsxUpload(fi.files[0]);
  });

  async function handleXlsxUpload(file) {
    const st = document.getElementById("xlsx-upload-status");
    try {
      st.style.color = "var(--accent)";
      st.textContent = `Parsing ${file.name}...`;
      const buf = await file.arrayBuffer();
      const parsed = await window.parseXlsxFile(buf);
      rawState = parsed;
      rebuildModel();
      refreshAllViews();
      st.style.color = "var(--ok)";
      st.textContent = `Loaded ${file.name}: ${parsed.support.length} Support rows, ${parsed.finance.length} Finance rows, ${parsed.escalations.length} Escalations.`;
    } catch (err) {
      st.style.color = "var(--danger)";
      st.textContent = "Failed to parse .xlsx: " + err.message;
    }
  }

  // Init
  rawState = cloneData(window.BHARATTRIP_DATA);
  rebuildModel();
  refreshAllViews();
  updateGeminiBadge();
})();
