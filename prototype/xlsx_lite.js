// Zero-dependency pure-JS .xlsx parser using browser DecompressionStream + DOMParser
window.parseXlsxFile = async function(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);

  // Locate End of Central Directory (0x06054b50)
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("Invalid ZIP/XLSX file (EOCD not found).");

  const cdCount = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  const entries = {};
  let ptr = cdOffset;
  const dec = new TextDecoder("utf-8");

  for (let i = 0; i < cdCount; i++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);
    const name = dec.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    entries[name] = { method, compSize, localOffset };
    ptr += 46 + nameLen + extraLen + commLen;
  }

  async function readEntryText(name) {
    const e = entries[name];
    if (!e) return null;
    const lfh = e.localOffset;
    const lNameLen = view.getUint16(lfh + 26, true);
    const lExtraLen = view.getUint16(lfh + 28, true);
    const dataStart = lfh + 30 + lNameLen + lExtraLen;
    const slice = bytes.subarray(dataStart, dataStart + e.compSize);
    if (e.method === 0) return dec.decode(slice);
    if (e.method === 8) {
      if (typeof DecompressionStream === "function") {
        try {
          const ds = new DecompressionStream("deflate-raw");
          const writer = ds.writable.getWriter();
          writer.write(slice);
          writer.close();
          const buf = await new Response(ds.readable).arrayBuffer();
          return dec.decode(buf);
        } catch (_) {}
      }
      return dec.decode(inflateRaw(slice));
    }
    throw new Error("Unsupported ZIP compression method: " + e.method);
  }

  // Pure-JS RFC 1951 raw DEFLATE inflater fallback
  function inflateRaw(src) {
    let pos = 0, bitBuf = 0, bitCnt = 0;
    const out = [];
    function bits(n) {
      while (bitCnt < n) {
        if (pos >= src.length) throw new Error("Unexpected EOF in deflate stream");
        bitBuf |= src[pos++] << bitCnt;
        bitCnt += 8;
      }
      const v = bitBuf & ((1 << n) - 1);
      bitBuf >>>= n;
      bitCnt -= n;
      return v;
    }
    function buildTree(lengths) {
      const maxBits = Math.max(0, ...lengths);
      const count = new Int32Array(maxBits + 1);
      for (let i = 0; i < lengths.length; i++) if (lengths[i] > 0) count[lengths[i]]++;
      const nextCode = new Int32Array(maxBits + 1);
      let code = 0;
      for (let b = 1; b <= maxBits; b++) {
        code = (code + count[b - 1]) << 1;
        nextCode[b] = code;
      }
      const map = new Map();
      for (let sym = 0; sym < lengths.length; sym++) {
        const len = lengths[sym];
        if (len > 0) {
          map.set((len << 16) | nextCode[len], sym);
          nextCode[len]++;
        }
      }
      return { map, maxBits };
    }
    function decodeSym(tree) {
      let c = 0;
      for (let len = 1; len <= tree.maxBits; len++) {
        c = (c << 1) | bits(1);
        const sym = tree.map.get((len << 16) | c);
        if (sym !== undefined) return sym;
      }
      throw new Error("Invalid Huffman code");
    }
    const LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
    const LEN_EXT  = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
    const DIST_BASE= [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
    const DIST_EXT = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
    const CL_ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

    const fixedLitLen = new Array(288);
    for (let i = 0; i <= 143; i++) fixedLitLen[i] = 8;
    for (let i = 144; i <= 255; i++) fixedLitLen[i] = 9;
    for (let i = 256; i <= 279; i++) fixedLitLen[i] = 7;
    for (let i = 280; i <= 287; i++) fixedLitLen[i] = 8;
    const fixedLitTree = buildTree(fixedLitLen);
    const fixedDistTree = buildTree(new Array(32).fill(5));

    let bfinal = 0;
    while (!bfinal) {
      bfinal = bits(1);
      const btype = bits(2);
      if (btype === 0) {
        bitBuf = 0; bitCnt = 0;
        const len = src[pos] | (src[pos + 1] << 8);
        pos += 4;
        for (let i = 0; i < len; i++) out.push(src[pos++]);
      } else {
        let litTree = fixedLitTree, distTree = fixedDistTree;
        if (btype === 2) {
          const hlit = bits(5) + 257;
          const hdist = bits(5) + 1;
          const hclen = bits(4) + 4;
          const clLens = new Array(19).fill(0);
          for (let i = 0; i < hclen; i++) clLens[CL_ORDER[i]] = bits(3);
          const clTree = buildTree(clLens);
          const allLens = [];
          while (allLens.length < hlit + hdist) {
            const sym = decodeSym(clTree);
            if (sym < 16) allLens.push(sym);
            else if (sym === 16) {
              const rep = 3 + bits(2);
              const prev = allLens[allLens.length - 1];
              for (let r = 0; r < rep; r++) allLens.push(prev);
            } else if (sym === 17) {
              const rep = 3 + bits(3);
              for (let r = 0; r < rep; r++) allLens.push(0);
            } else {
              const rep = 11 + bits(7);
              for (let r = 0; r < rep; r++) allLens.push(0);
            }
          }
          litTree = buildTree(allLens.slice(0, hlit));
          distTree = buildTree(allLens.slice(hlit));
        }
        while (true) {
          const sym = decodeSym(litTree);
          if (sym < 256) out.push(sym);
          else if (sym === 256) break;
          else {
            const li = sym - 257;
            const length = LEN_BASE[li] + bits(LEN_EXT[li]);
            const di = decodeSym(distTree);
            const dist = DIST_BASE[di] + bits(DIST_EXT[di]);
            for (let k = 0; k < length; k++) out.push(out[out.length - dist]);
          }
        }
      }
    }
    return new Uint8Array(out);
  }

  const parser = new DOMParser();
  function parseXml(str) {
    return str ? parser.parseFromString(str, "application/xml") : null;
  }

  const relsXml = parseXml(await readEntryText("xl/_rels/workbook.xml.rels"));
  const relMap = {};
  if (relsXml) {
    for (const rel of relsXml.getElementsByTagName("Relationship")) {
      relMap[rel.getAttribute("Id")] = rel.getAttribute("Target").replace(/^\/+/, "");
    }
  }

  const ssXml = parseXml(await readEntryText("xl/sharedStrings.xml"));
  const sharedStrings = [];
  if (ssXml) {
    for (const si of ssXml.getElementsByTagName("si")) {
      const clone = si.cloneNode(true);
      for (const rph of Array.from(clone.getElementsByTagName("rPh"))) {
        rph.parentNode.removeChild(rph);
      }
      sharedStrings.push(clone.textContent || "");
    }
  }

  const wbXml = parseXml(await readEntryText("xl/workbook.xml"));
  const sheets = {};
  for (const sh of wbXml.getElementsByTagName("sheet")) {
    const name = sh.getAttribute("name");
    const rid = sh.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") || sh.getAttribute("r:id");
    let target = relMap[rid] || "";
    if (!target.startsWith("xl/")) target = "xl/" + target;
    const shXml = parseXml(await readEntryText(target));
    const rows = [];
    for (const rowEl of shXml.getElementsByTagName("row")) {
      const rowNum = parseInt(rowEl.getAttribute("r"), 10);
      const obj = { _row: rowNum };
      for (const c of rowEl.children) {
        const ref = c.getAttribute("r") || "";
        const col = ref.replace(/\d+/g, "");
        const t = c.getAttribute("t") || "";
        let val = "";
        if (t === "s") {
          const v = c.getElementsByTagName("v")[0];
          if (v) val = sharedStrings[parseInt(v.textContent, 10)] || "";
        } else if (t === "inlineStr") {
          const isEl = c.getElementsByTagName("is")[0];
          if (isEl) val = isEl.textContent || "";
        } else {
          const v = c.getElementsByTagName("v")[0];
          if (v) val = v.textContent || "";
        }
        obj[col] = val;
        obj["_t_" + col] = t;
      }
      rows.push(obj);
    }
    sheets[name] = rows;
  }

  function normTicket(s) {
    if (!s) return { id: "", isRevised: false };
    let t = String(s).trim();
    const isRevised = /revised/i.test(t);
    t = t.replace(/\(revised\)/ig, "").trim();
    const m = t.match(/rf[\s\-]*(\d+)/i);
    return { id: m ? ("RF-" + m[1]) : t.toUpperCase(), isRevised };
  }
  function normAgent(s) {
    if (!s) return "";
    return String(s).trim().replace(/\s+/g, " ").toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
  }
  function parseDate(raw, t) {
    if (!raw) return { iso: "", isText: false };
    const s = String(raw).trim();
    if (t !== "inlineStr" && t !== "s" && t !== "str" && /^\d+(\.\d+)?$/.test(s)) {
      const base = Date.UTC(1899, 11, 30);
      const d = new Date(base + Math.round(parseFloat(s)) * 86400000);
      return { iso: d.toISOString().slice(0, 10), isText: false };
    }
    const m1 = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{2,4})$/);
    if (m1) {
      let dd = m1[1].padStart(2, "0");
      let mm = m1[2].padStart(2, "0");
      let yy = m1[3].length === 2 ? ("20" + m1[3]) : m1[3];
      return { iso: `${yy}-${mm}-${dd}`, isText: true };
    }
    return { iso: s, isText: true };
  }
  function numOrNull(v) {
    if (v === undefined || v === null || String(v).trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  const support = (sheets["Support_Tracker"] || []).filter(r => r._row > 1).map(r => {
    const tk = normTicket(r.A);
    const d1 = parseDate(r.E, r._t_E);
    const d2 = parseDate(r.F, r._t_F);
    return {
      row: r._row, id: tk.id, rawId: r.A || "",
      agent: normAgent(r.B), rawAgent: r.B || "",
      route: (r.C || "").trim(), amount: numOrNull(r.D),
      reqDate: d1.iso, updDate: d2.iso,
      reqDateText: d1.isText, updDateText: d2.isText,
      status: (r.G || "").trim(), handledBy: (r.H || "").trim(),
      channel: (r.I || "").trim(), notes: (r.J || "").trim()
    };
  });

  const finance = (sheets["Finance_Tracker"] || []).filter(r => r._row > 1).map(r => {
    const tk = normTicket(r.A);
    const d1 = parseDate(r.F, r._t_F);
    const d2 = parseDate(r.G, r._t_G);
    return {
      row: r._row, id: tk.id, rawId: r.A || "", isRevised: tk.isRevised,
      agent: normAgent(r.B), rawAgent: r.B || "", sector: (r.C || "").trim(),
      amountPaid: numOrNull(r.D), deduction: numOrNull(r.E),
      recDate: d1.iso, procDate: d2.iso,
      recDateText: d1.isText, procDateText: d2.isText,
      payoutStatus: (r.H || "").trim(), approvedBy: (r.I || "").trim(), remarks: (r.J || "").trim()
    };
  });

  const escalations = (sheets["Escalations"] || []).filter(r => r._row > 1).map(r => {
    const tk = normTicket(r.C);
    const refId = /^RF-\d+$/.test(tk.id) ? tk.id : "";
    const d1 = parseDate(r.B, r._t_B);
    const d2 = parseDate(r.I, r._t_I);
    return {
      row: r._row, escId: (r.A || "").trim(),
      raisedOn: d1.iso, raisedText: d1.isText,
      rawRef: (r.C || "").trim(), refId,
      raisedBy: (r.D || "").trim(), agent: normAgent(r.E),
      channel: (r.F || "").trim(), complaint: (r.G || "").trim(),
      status: (r.H || "").trim(), resolvedOn: d2.iso,
      daysOpen: numOrNull(r.J)
    };
  });

  return { support, finance, escalations };
};
