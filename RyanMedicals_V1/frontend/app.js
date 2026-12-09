const API = "http://127.0.0.1:8000";
const state = { medicines: [], batches: [], lowStock: [], nearExpiry: [], movements: [], batchFilter: "" };

const VIEW_META = {
  overview: "Store overview",
  counter: "Receive and dispense",
  inventory: "Shelves and alerts",
  movements: "Stock ledger",
};

const $ = (id) => document.getElementById(id);
const rupee = (v) => `₹${Number(v ?? 0).toLocaleString("en-IN")}`;

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

const fmtDate = () =>
  new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

function fmtTime(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? String(ts) : d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

function setApiStatus(cls, label) {
  const b = $("apiStatus");
  b.classList.remove("is-idle", "is-online", "is-offline");
  b.classList.add(cls);
  b.querySelector("span").textContent = label;
}

let toastTimer;
function showToast(kind, msg) {
  const t = $("toastBar");
  t.className = `toast ${kind === "err" ? "toast-err" : "toast-ok"}`;
  t.textContent = msg;
  clearTimeout(toastTimer);
  if (kind !== "err") toastTimer = setTimeout(hideToast, 3500);
}
function hideToast() { $("toastBar").classList.add("hidden"); }

function parseErrorText(status, raw) {
  try {
    const d = JSON.parse(raw);
    if (typeof d.detail === "string") return d.detail;
    if (Array.isArray(d.detail))
      return d.detail.map((e) => {
        const f = Array.isArray(e.loc) ? e.loc[e.loc.length - 1] : "";
        return f ? `${f}: ${e.msg}` : e.msg;
      }).join(" • ");
    return JSON.stringify(d, null, 2);
  } catch {
    return raw || `Request failed (${status})`;
  }
}

async function fetchJSON(path, options = {}) {
  const res = await fetch(API + path, options);
  const text = await res.text();
  if (!res.ok) throw new Error(parseErrorText(res.status, text));
  return text ? JSON.parse(text) : null;
}

const postJSON = (path, body) =>
  fetchJSON(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function switchView(name) {
  if (!VIEW_META[name]) return;
  document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("is-active", b.dataset.view === name));
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("is-active", v.id === `view-${name}`));
  $("viewTitle").textContent = VIEW_META[name];
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function medName(id) {
  const m = state.medicines.find((x) => Number(x.id) === Number(id));
  return m ? `${m.name} (#${m.id})` : `Medicine #${id}`;
}

function batchLabel(id) {
  const b = state.batches.find((x) => Number(x.id) === Number(id));
  return b ? `${b.batch_number} (Batch #${b.id}, Med #${b.medicine_id})` : `Batch #${id}`;
}

function expiryStatus(dateStr) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const exp = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(exp.getTime())) return { label: dateStr, cls: "" };
  const d = Math.round((exp - today) / 864e5);
  if (d < 0) return { label: `${dateStr} · Expired`, cls: "gone" };
  if (d <= 90) return { label: `${dateStr} · ${d}d left`, cls: "soon" };
  return { label: dateStr, cls: "" };
}

/* A row: title + optional subtitle on the left, amount on the right */
function row(title, sub, amount, amtCls = "") {
  const li = el("li");
  const left = el("div");
  left.append(el("span", "", title));
  if (sub) left.append(el("span", "sub", sub));
  li.append(left, el("span", `amt ${amtCls}`, amount));
  return li;
}

function fillList(ids, items, emptyText, build) {
  for (const id of ids) {
    const ul = $(id);
    ul.innerHTML = "";
    if (!items.length) { ul.append(el("li", "empty", emptyText)); continue; }
    items.forEach((it) => ul.append(build(it)));
  }
}

function renderPickers() {
  const ms = $("medicineSelect"), mv = ms.value;
  ms.innerHTML = "";
  ms.append(new Option("Choose a medicine", ""));
  state.medicines.forEach((m) => ms.append(new Option(`${m.name} · #${m.id} · reorder at ${m.reorder_level}`, m.id)));
  if (mv) ms.value = mv;

  const bs = $("batchSelect"), bv = bs.value;
  bs.innerHTML = "";
  bs.append(new Option("Choose a batch", ""));
  state.batches.forEach((b) =>
    bs.append(new Option(`${b.batch_number} · #${b.id} · ${b.quantity} units · exp ${b.expiry_date}`, b.id)));
  if (bv) bs.value = bv;
}

function renderAlerts() {
  const low = state.lowStock, exp = state.nearExpiry;
  $("alertNavCount").textContent = String(low.length + exp.length);
  $("lowStockCountPill").textContent = String(low.length);
  $("nearExpiryCountPill").textContent = String(exp.length);

  fillList(["overviewLowStock", "lowStock"], low, "Everything is above its reorder level.", (i) =>
    row(`${i.medicine} (#${i.medicine_id})`, `Reorder at ${i.reorder_level} units`, `${i.quantity} left`, "warn"));

  fillList(["overviewNearExpiry", "nearExpiry"], exp, "Nothing expires in the next 90 days.", (i) =>
    row(`${i.medicine} · ${i.batch_number}`,
        `${i.quantity} units · expires ${i.expiry_date}`,
        i.value_at_risk !== undefined ? `${rupee(i.value_at_risk)} at risk` : "", "bad"));
}

function moveBadge(type) {
  const t = String(type || "").toUpperCase();
  return el("span", `tag ${t === "IN" ? "in" : "out"}`, t === "IN" ? "In" : t === "OUT" ? "Out" : "Log");
}

function renderActivity() {
  fillList(["recentActivityList"], state.movements.slice(0, 6), "No stock movements yet.", (m) => {
    const isIn = String(m.movement_type).toUpperCase() === "IN";
    const li = el("li");
    const left = el("div");
    const top = el("span");
    top.append(moveBadge(m.movement_type), `${isIn ? "+" : "−"}${m.quantity} units`);
    left.append(top, el("span", "sub", `${batchLabel(m.batch_id)}${m.notes ? " · " + m.notes : ""}`));
    li.append(left, el("span", "amt", fmtTime(m.timestamp)));
    return li;
  });
}

function emptyRow(tbody, cols, text) {
  const tr = el("tr"), td = el("td", "empty", text);
  td.colSpan = cols;
  tr.append(td);
  tbody.append(tr);
}

function renderBatches() {
  const tb = $("batchTable");
  tb.innerHTML = "";
  const q = state.batchFilter.trim().toLowerCase();
  const list = q
    ? state.batches.filter((b) =>
        [b.batch_number, b.id, b.medicine_id, medName(b.medicine_id)].some((v) => String(v).toLowerCase().includes(q)))
    : state.batches;
  if (!list.length) return emptyRow(tb, 5, q ? "No batches match your search." : "No batches yet.");

  for (const b of list) {
    const tr = el("tr");
    const e = expiryStatus(b.expiry_date);
    const exp = el("td"); exp.append(el("span", `exp ${e.cls}`, e.label));
    tr.append(el("td", "", `${b.batch_number} (#${b.id})`), el("td", "", medName(b.medicine_id)), exp,
      el("td", "r", String(b.quantity)), el("td", "r", rupee(b.mrp)));
    tb.append(tr);
  }
}

function renderMovements() {
  const tb = $("movementTable");
  tb.innerHTML = "";
  if (!state.movements.length) return emptyRow(tb, 5, "No stock movements yet.");
  for (const m of state.movements) {
    const tr = el("tr");
    const type = el("td"); type.append(moveBadge(m.movement_type));
    tr.append(el("td", "", fmtTime(m.timestamp)), type, el("td", "", batchLabel(m.batch_id)),
      el("td", "r", String(m.quantity)), el("td", "", m.notes || "—"));
    tb.append(tr);
  }
}

function renderReceipt(headline, chips, raw) {
  $("receiptHeadline").textContent = headline;
  const box = $("receiptBreakdown");
  box.innerHTML = "";
  chips.forEach((c) => box.append(el("span", "", c)));
  $("result").textContent = typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);
}

/* Invoice OCR & Bulk Stock-In */
const stagedInvoice = {
  invoiceNumber: "",
  matchedSupplierId: null,
  rows: [],
  extracting: false,
  submitting: false,
};

let ocrTimerId = null;
let ocrStartedAt = 0;

function setExtractionVisualState(active) {
  document.body.classList.toggle("is-ocr-loading", Boolean(active));
  window.SpiritSnake?.setLoading?.(Boolean(active));
}

function setOcrStatus(msg, isBusy = false) {
  const box = $("invoiceOcrStatus");
  if (!box) return;
  box.textContent = msg;
  box.style.opacity = isBusy ? "1" : "0.85";
}

function startOcrTimer(label = "Extracting invoice items with Gemini") {
  stopOcrTimer();
  ocrStartedAt = Date.now();
  setOcrStatus(`⏳ ${label}... (0s)`, true);
  ocrTimerId = setInterval(() => {
    const secs = Math.floor((Date.now() - ocrStartedAt) / 1000);
    setOcrStatus(`⏳ ${label}... (${secs}s)`, true);
  }, 1000);
}

function stopOcrTimer() {
  if (ocrTimerId !== null) {
    clearInterval(ocrTimerId);
    ocrTimerId = null;
  }
}

function todayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function renderInvoiceStage() {
  const tbody = $("invoiceStageBody");
  if (!tbody) return;
  tbody.innerHTML = "";

  const invInput = $("stagedInvoiceNumber");
  if (invInput && document.activeElement !== invInput) {
    invInput.value = stagedInvoice.invoiceNumber;
  }

  const extractBtn = $("extractInvoiceBtn");
  if (extractBtn) {
    extractBtn.disabled = stagedInvoice.extracting || stagedInvoice.submitting;
    extractBtn.textContent = stagedInvoice.extracting ? "Extracting..." : "Extract items";
  }

  const commitBtn = $("commitBulkStockBtn");
  if (commitBtn) {
    commitBtn.disabled = stagedInvoice.submitting || stagedInvoice.extracting || !stagedInvoice.rows.length;
    commitBtn.textContent = stagedInvoice.submitting ? "Posting..." : "Confirm & post bulk stock-in";
  }

  if (!stagedInvoice.rows.length) {
    return emptyRow(tbody, 6, "No staged invoice items yet. Upload an invoice or click + Add row.");
  }

  const today = todayIsoDate();

  stagedInvoice.rows.forEach((r, idx) => {
    const tr = el("tr");

    const tdMed = el("td");
    const sel = document.createElement("select");
    sel.append(new Option("New medicine (enter name below)", ""));
    state.medicines.forEach((m) => {
      sel.append(new Option(`${m.name} (#${m.id})`, String(m.id)));
    });
    sel.value = r.medicine_id ? String(r.medicine_id) : "";

    const newMedInp = document.createElement("input");
    newMedInp.type = "text";
    newMedInp.placeholder = "New medicine name";
    newMedInp.style.marginTop = "6px";
    if (r.medicine_name === undefined) {
      r.medicine_name = r.medicine_id ? "" : (r.raw_name || "");
    }
    newMedInp.value = r.medicine_name;
    newMedInp.style.display = r.medicine_id ? "none" : "block";

    sel.addEventListener("change", (e) => {
      const selectedId = e.target.value ? Number(e.target.value) : "";
      stagedInvoice.rows[idx].medicine_id = selectedId;
      if (selectedId) {
        stagedInvoice.rows[idx].medicine_name = "";
        newMedInp.style.display = "none";
      } else {
        stagedInvoice.rows[idx].medicine_name = newMedInp.value || r.raw_name || "";
        newMedInp.value = stagedInvoice.rows[idx].medicine_name;
        newMedInp.style.display = "block";
      }
    });

    newMedInp.addEventListener("input", (e) => {
      stagedInvoice.rows[idx].medicine_name = e.target.value;
    });

    tdMed.append(sel, newMedInp);
    if (r.raw_name) {
      tdMed.append(el("span", "sub", `OCR: ${r.raw_name}`));
    }

    const tdBatch = el("td");
    const batchInp = document.createElement("input");
    batchInp.type = "text";
    batchInp.placeholder = "Batch #";
    batchInp.value = r.batch_number || "";
    batchInp.addEventListener("input", (e) => {
      stagedInvoice.rows[idx].batch_number = e.target.value;
    });
    tdBatch.append(batchInp);

    const tdQty = el("td", "r");
    const qtyInp = document.createElement("input");
    qtyInp.type = "number";
    qtyInp.min = "1";
    qtyInp.step = "1";
    qtyInp.value = String(r.quantity ?? 1);
    qtyInp.addEventListener("input", (e) => {
      stagedInvoice.rows[idx].quantity = e.target.value;
    });
    tdQty.append(qtyInp);

    const tdCost = el("td", "r");
    const costInp = document.createElement("input");
    costInp.type = "number";
    costInp.min = "0";
    costInp.step = "0.01";
    costInp.value = String(r.unit_cost ?? 0);
    costInp.addEventListener("input", (e) => {
      stagedInvoice.rows[idx].unit_cost = e.target.value;
    });
    tdCost.append(costInp);

    const tdExp = el("td");
    const expInp = document.createElement("input");
    expInp.type = "date";
    expInp.value = r.expiry_date || "";
    const validExp = Boolean(r.expiry_date) && r.expiry_date > today;
    if (!validExp) {
      expInp.style.outline = "2px solid #d97706";
    }
    expInp.addEventListener("change", (e) => {
      stagedInvoice.rows[idx].expiry_date = e.target.value;
      renderInvoiceStage();
    });
    tdExp.append(expInp);
    if (!validExp) {
      tdExp.append(el("span", "sub", "Enter future expiry"));
    }

    const tdAct = el("td");
    const remBtn = el("button", "link", "Remove");
    remBtn.type = "button";
    remBtn.addEventListener("click", () => {
      stagedInvoice.rows.splice(idx, 1);
      renderInvoiceStage();
    });
    tdAct.append(remBtn);

    tr.append(tdMed, tdBatch, tdQty, tdCost, tdExp, tdAct);
    tbody.append(tr);
  });
}

async function syncWorkspace() {
  try {
    const [summary, medicines, batches, lowStock, nearExpiry, movements] = await Promise.all([
      fetchJSON("/api/dashboard/summary"),
      fetchJSON("/api/medicines"),
      fetchJSON("/api/batches"),
      fetchJSON("/api/alerts/low-stock"),
      fetchJSON("/api/alerts/near-expiry"),
      fetchJSON("/api/stock/movements"),
    ]);
    Object.assign(state, {
      medicines: medicines || [], batches: batches || [], lowStock: lowStock || [],
      nearExpiry: nearExpiry || [], movements: movements || [],
    });

    $("medicineCount").textContent = String(summary.medicine_count);
    $("batchCount").textContent = String(summary.batch_count);
    $("unitCount").textContent = Number(summary.total_units).toLocaleString("en-IN");
    $("inventoryValue").textContent = rupee(summary.inventory_value);
    $("expiryValue").textContent = rupee(summary.near_expiry_value);

    renderPickers(); renderInvoiceStage(); renderAlerts(); renderActivity(); renderBatches(); renderMovements();
    setApiStatus("is-online", "Connected");
    hideToast();
  } catch (err) {
    setApiStatus("is-offline", "Offline");
    showToast("err", `Can't reach the server at ${API}. Start uvicorn, then refresh. (${err.message})`);
    renderReceipt("The server isn't responding.", [`API: ${API}`], err.message);
  }
}

/* Navigation */
document.querySelectorAll(".nav-item").forEach((b) => b.addEventListener("click", () => switchView(b.dataset.view)));
document.querySelectorAll("[data-jump-view]").forEach((b) =>
  b.addEventListener("click", (e) => { e.preventDefault(); switchView(b.dataset.jumpView); }));

/* Select <-> ID sync */
function link(selectId, inputId) {
  $(selectId).addEventListener("change", (e) => { if (e.target.value) $(inputId).value = e.target.value; });
  $(inputId).addEventListener("input", (e) => {
    const s = $(selectId);
    s.value = Array.from(s.options).some((o) => o.value === e.target.value) ? e.target.value : "";
  });
}
link("medicineSelect", "medicineId");
link("batchSelect", "inBatchId");

/* Dispense (FEFO) */
$("stockOutForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const medicine_id = Number($("medicineId").value);
  const quantity = Number($("quantity").value);
  const notes = $("outNotes").value.trim();
  try {
    const body = { medicine_id, quantity };
    if (notes) body.notes = notes;
    const data = await postJSON("/api/stock/out", body);
    const chips = (Array.isArray(data.allocations) ? data.allocations : []).map(
      (a) => `${a.batch_number} (Batch #${a.batch_id}): −${a.quantity_used} units, exp ${a.expiry_date}`);
    renderReceipt(`Dispensed ${quantity} units of ${medName(medicine_id)}, oldest expiry first.`,
      chips.length ? chips : [`Requested: ${quantity} units`], data);
    showToast("ok", `Dispensed ${quantity} units of ${medName(medicine_id)}.`);
    $("quantity").value = ""; $("outNotes").value = "";
    await syncWorkspace();
  } catch (err) {
    renderReceipt("Couldn't dispense that stock.", [err.message], err.message);
    showToast("err", err.message);
  }
});

/* Receive */
$("stockInForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const batch_id = Number($("inBatchId").value);
  const quantity = Number($("inQuantity").value);
  const notes = $("inNotes").value.trim();
  try {
    const body = { batch_id, quantity };
    if (notes) body.notes = notes;
    const data = await postJSON("/api/stock/in", body);
    renderReceipt(`Received ${quantity} units into ${batchLabel(batch_id)}.`,
      [`New batch total: ${data.new_quantity ?? "updated"} units`, notes ? `Note: ${notes}` : "Logged as In"], data);
    showToast("ok", `Received ${quantity} units into Batch #${batch_id}.`);
    $("inQuantity").value = ""; $("inNotes").value = "";
    await syncWorkspace();
  } catch (err) {
    renderReceipt("Couldn't receive that stock.", [err.message], err.message);
    showToast("err", err.message);
  }
});

$("stagedInvoiceNumber")?.addEventListener("input", (e) => {
  stagedInvoice.invoiceNumber = e.target.value;
});

$("addStageRowBtn")?.addEventListener("click", () => {
  stagedInvoice.rows.push({
    raw_name: "",
    medicine_id: "",
    medicine_name: "",
    batch_number: "",
    quantity: 1,
    unit_cost: 0,
    expiry_date: "",
  });
  renderInvoiceStage();
});

$("clearStageBtn")?.addEventListener("click", () => {
  stopOcrTimer();
  setExtractionVisualState(false);
  stagedInvoice.invoiceNumber = "";
  stagedInvoice.matchedSupplierId = null;
  stagedInvoice.rows = [];
  if ($("invoiceFileInput")) $("invoiceFileInput").value = "";
  setOcrStatus("");
  renderInvoiceStage();
});

$("extractInvoiceBtn")?.addEventListener("click", async () => {
  const file = $("invoiceFileInput")?.files?.[0];
  if (!file) {
    showToast("err", "Choose an invoice image or PDF first.");
    setOcrStatus("Select a JPG, PNG, WEBP, or PDF invoice first.");
    return;
  }

  stagedInvoice.extracting = true;
  renderInvoiceStage();
  startOcrTimer(`Extracting ${file.name} with Gemini`);
  setExtractionVisualState(true);
  showToast("ok", `Extracting ${file.name}...`);

  try {
    const fd = new FormData();
    fd.append("file", file);
    const data = await fetchJSON("/api/stock/extract-invoice", { method: "POST", body: fd });

    stagedInvoice.invoiceNumber = data.invoice_number || stagedInvoice.invoiceNumber || "";
    stagedInvoice.matchedSupplierId = data.matched_supplier_id ?? null;
    stagedInvoice.rows = (data.items || []).map((item) => ({
      raw_name: item.raw_name || "",
      medicine_id: item.matched_medicine_id ?? "",
      medicine_name: item.matched_medicine_id ? "" : (item.raw_name || ""),
      batch_number: item.batch_number || "",
      quantity: item.quantity ?? 1,
      unit_cost: item.unit_cost ?? 0,
      expiry_date: item.expiry_date || "",
    }));

    const elapsed = ((Date.now() - ocrStartedAt) / 1000).toFixed(1);
    renderInvoiceStage();
    setOcrStatus(`✓ Extracted ${stagedInvoice.rows.length} item(s) in ${elapsed}s. Fill batch & future expiry below.`, false);
    renderReceipt(
      `Extracted ${stagedInvoice.rows.length} item(s) from ${file.name}.`,
      ["Verify medicines, batch numbers, and future expiry dates before posting."],
      data
    );
    showToast("ok", `Extracted ${stagedInvoice.rows.length} invoice items.`);
  } catch (err) {
    const elapsed = ocrStartedAt ? ((Date.now() - ocrStartedAt) / 1000).toFixed(1) : "0.0";
    setOcrStatus(`✕ Extraction failed after ${elapsed}s: ${err.message}`, false);
    renderReceipt("Invoice extraction failed.", [err.message], err.message);
    showToast("err", err.message);
  } finally {
    stopOcrTimer();
    setExtractionVisualState(false);
    stagedInvoice.extracting = false;
    renderInvoiceStage();
  }
});

$("commitBulkStockBtn")?.addEventListener("click", async () => {
  const today = todayIsoDate();
  const rows = [];

  for (let i = 0; i < stagedInvoice.rows.length; i++) {
    const r = stagedInvoice.rows[i];
    const medId = r.medicine_id ? Number(r.medicine_id) : null;
    const newMedName = String(r.medicine_name ?? (!medId ? r.raw_name : "") ?? "").trim();
    const batchNumber = String(r.batch_number || "").trim();
    const quantity = Number(r.quantity);
    const unitCost = Number(r.unit_cost ?? 0);
    const expiryDate = String(r.expiry_date || "").trim();

    if (!medId && !newMedName) {
      return showToast("err", `Row ${i + 1}: Choose an existing medicine or enter a new medicine name.`);
    }
    if (!batchNumber) return showToast("err", `Row ${i + 1}: Enter a batch number.`);
    if (!Number.isFinite(quantity) || quantity <= 0) return showToast("err", `Row ${i + 1}: Quantity must be > 0.`);
    if (!expiryDate || expiryDate <= today) return showToast("err", `Row ${i + 1}: Expiry date must be in the future.`);

    rows.push({
      medicine_id: medId,
      medicine_name: medId ? null : newMedName,
      batch_number: batchNumber,
      expiry_date: expiryDate,
      quantity,
      unit_cost: Number.isFinite(unitCost) && unitCost >= 0 ? unitCost : 0,
      supplier_id: stagedInvoice.matchedSupplierId,
    });
  }

  if (!rows.length) {
    showToast("err", "Add at least one row to post.");
    return;
  }

  stagedInvoice.submitting = true;
  renderInvoiceStage();
  startOcrTimer("Posting bulk stock-in");

  try {
    const invNo = (stagedInvoice.invoiceNumber || "").trim() || null;
    const data = await postJSON("/api/stock/in-bulk", { invoice_number: invNo, rows });
    const elapsed = ((Date.now() - ocrStartedAt) / 1000).toFixed(1);
    setOcrStatus(`✓ Posted ${data.posted_items ?? rows.length} row(s) in ${elapsed}s.`, false);
    renderReceipt(
      `Committed ${data.posted_items ?? rows.length} invoice row(s) atomically.`,
      [invNo ? `Invoice: ${invNo}` : "Bulk stock-in"],
      data
    );
    showToast("ok", `Posted ${data.posted_items ?? rows.length} invoice item(s).`);

    stagedInvoice.invoiceNumber = "";
    stagedInvoice.matchedSupplierId = null;
    stagedInvoice.rows = [];
    if ($("invoiceFileInput")) $("invoiceFileInput").value = "";
    renderInvoiceStage();
    await syncWorkspace();
  } catch (err) {
    setOcrStatus(`✕ Bulk stock-in failed: ${err.message}`, false);
    renderReceipt("Bulk stock-in failed.", [err.message], err.message);
    showToast("err", err.message);
  } finally {
    stopOcrTimer();
    stagedInvoice.submitting = false;
    renderInvoiceStage();
  }
});

$("batchSearch").addEventListener("input", (e) => { state.batchFilter = e.target.value; renderBatches(); });
$("toggleRawBtn").addEventListener("click", () => {
  const hidden = $("result").classList.toggle("hidden");
  $("toggleRawBtn").textContent = hidden ? "Show API JSON" : "Hide API JSON";
});
$("refreshBtn").addEventListener("click", syncWorkspace);

$("todayLabel").textContent = fmtDate();
renderInvoiceStage();
syncWorkspace();