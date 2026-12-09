const API = "http://127.0.0.1:8000";
const state = {
  medicines: [],
  batches: [],
  lowStock: [],
  nearExpiry: [],
  movements: [],
  expiryRisk: null,
  batchFilter: "",
  movementView: "table",
  shelvesPanel: "alerts",
  activeView: "overview",
  riskFilter: "ACTION",
  riskWindow: 30,
};

let movementChart = null;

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

const VIEW_ORDER = ["overview", "counter", "inventory", "movements"];
let viewTransitioning = false;

function positionNavIndicator(name) {
  const nav = $("mainNav");
  const indicator = $("navIndicator");
  const activeBtn = nav?.querySelector(`.nav-item[data-view="${name}"]`);
  if (!nav || !indicator || !activeBtn) return;
  indicator.style.width = `${activeBtn.offsetWidth}px`;
  indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
}

function switchView(name) {
  if (!VIEW_META[name]) return;

  const prevName = state.activeView;
  document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("is-active", b.dataset.view === name));
  positionNavIndicator(name);
  $("viewTitle").textContent = VIEW_META[name];

  const activeNavBtn = $("mainNav")?.querySelector(`.nav-item[data-view="${name}"]`);
  const viewHue = name === "inventory" ? 156 : name === "movements" ? 170 : 162;
  window.spiritAnimal?.dashToElement(activeNavBtn, viewHue);

  if (prevName === name) {
    if (name === "inventory") requestAnimationFrame(() => positionShelvesIndicator(state.shelvesPanel));
    return;
  }

  const prevEl = $(`view-${prevName}`);
  const nextEl = $(`view-${name}`);
  const forward = VIEW_ORDER.indexOf(name) >= VIEW_ORDER.indexOf(prevName);

  state.activeView = name;
  window.scrollTo({ top: 0, behavior: "smooth" });

  // Clean up any in-flight view transition classes
  document.querySelectorAll(".view").forEach((v) => {
    v.classList.remove("is-leaving-left", "is-leaving-right", "from-left");
    if (v !== prevEl && v !== nextEl) v.classList.remove("is-active");
  });

  if (prevEl && !viewTransitioning) {
    viewTransitioning = true;
    prevEl.classList.remove("is-active");
    prevEl.classList.add(forward ? "is-leaving-left" : "is-leaving-right");

    setTimeout(() => {
      prevEl.classList.remove("is-leaving-left", "is-leaving-right");
      nextEl.classList.add("is-active");
      if (!forward) nextEl.classList.add("from-left");
      viewTransitioning = false;

      if (name === "inventory") requestAnimationFrame(() => positionShelvesIndicator(state.shelvesPanel));
      if (name === "movements" && state.movementView === "chart") {
        requestAnimationFrame(() => movementChart?.resize());
      }
    }, 170);
  } else {
    document.querySelectorAll(".view").forEach((v) => v.classList.toggle("is-active", v === nextEl));
    if (!forward) nextEl.classList.add("from-left");
    if (name === "inventory") requestAnimationFrame(() => positionShelvesIndicator(state.shelvesPanel));
    if (name === "movements" && state.movementView === "chart") {
      requestAnimationFrame(() => movementChart?.resize());
    }
  }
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
  const totalAlerts = low.length + exp.length;
  $("alertNavCount").textContent = String(totalAlerts);
  if ($("shelvesAlertsBadge")) $("shelvesAlertsBadge").textContent = String(totalAlerts);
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
  if ($("shelvesBatchesBadge")) $("shelvesBatchesBadge").textContent = String(state.batches.length);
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

/* Stock movement chart */

function getDailyMovementData() {
  const daily = new Map();

  for (const m of state.movements) {
    const date = new Date(m.timestamp);
    if (Number.isNaN(date.getTime())) continue;

    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    const key = `${year}-${month}-${day}`;

    if (!daily.has(key)) {
      daily.set(key, {
        date: new Date(year, date.getMonth(), date.getDate()),
        in: 0,
        out: 0,
      });
    }

    const record = daily.get(key);
    const type = String(m.movement_type).toUpperCase();
    const quantity = Number(m.quantity) || 0;

    if (type === "IN") record.in += quantity;
    else if (type === "OUT") record.out += quantity;
  }

  const records = [...daily.values()].sort((a, b) => a.date - b.date);

  if (records.length > 1) {
    const filled = [];
    const current = new Date(records[0].date);
    const last = records[records.length - 1].date;

    while (current <= last) {
      const key = [
        current.getFullYear(),
        String(current.getMonth() + 1).padStart(2, "0"),
        String(current.getDate()).padStart(2, "0"),
      ].join("-");

      const record = daily.get(key);
      filled.push({
        date: new Date(current),
        in: record?.in ?? 0,
        out: record?.out ?? 0,
      });

      current.setDate(current.getDate() + 1);
    }

    return filled;
  }

  return records;
}

function getMovementReportData() {
  const range = $("movementDateFilter").value;
  const typeFilter = $("movementTypeFilter").value;
  const now = new Date();

  const startDate = range === "all"
    ? null
    : new Date(now.getFullYear(), now.getMonth(), now.getDate() - Number(range) + 1);

  const filtered = state.movements.filter((m) => {
    const date = new Date(m.timestamp);
    if (Number.isNaN(date.getTime())) return false;
    if (startDate && date < startDate) return false;
    return date <= now;
  });

  let totalIn = 0;
  let totalOut = 0;

  for (const m of filtered) {
    const quantity = Number(m.quantity) || 0;
    const type = String(m.movement_type).toUpperCase();
    if (type === "IN") totalIn += quantity;
    if (type === "OUT") totalOut += quantity;
  }

  const chartMovements = typeFilter === "ALL"
    ? filtered
    : filtered.filter((m) => String(m.movement_type).toUpperCase() === typeFilter);

  const grouping = range === "all"
    ? "month"
    : Number(range) === 90
      ? "week"
      : "day";

  const groups = new Map();

  for (const m of chartMovements) {
    const date = new Date(m.timestamp);
    const groupDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());

    if (grouping === "week") {
      const day = groupDate.getDay();
      groupDate.setDate(groupDate.getDate() + (day === 0 ? -6 : 1 - day));
    } else if (grouping === "month") {
      groupDate.setDate(1);
    }

    const key = [
      groupDate.getFullYear(),
      String(groupDate.getMonth() + 1).padStart(2, "0"),
      String(groupDate.getDate()).padStart(2, "0"),
    ].join("-");

    if (!groups.has(key)) {
      groups.set(key, { date: groupDate, in: 0, out: 0 });
    }

    const record = groups.get(key);
    const quantity = Number(m.quantity) || 0;
    const type = String(m.movement_type).toUpperCase();

    if (type === "IN") record.in += quantity;
    if (type === "OUT") record.out += quantity;
  }

  const records = [...groups.values()].sort((a, b) => a.date - b.date);

  return { records, totalIn, totalOut, grouping, typeFilter };
}

function formatUnits(value) {
  return Number(value).toLocaleString("en-IN");
}

function renderMovementChart() {
  const canvas = $("movementChart");
  const empty = $("movementChartEmpty");

  const { records, totalIn, totalOut, grouping, typeFilter } = getMovementReportData();
  const net = totalIn - totalOut;

  $("totalStockIn").textContent = formatUnits(totalIn);
  $("totalStockOut").textContent = formatUnits(totalOut);
  $("netStockMovement").textContent = `${net > 0 ? "+" : ""}${formatUnits(net)}`;

  const netCard = $("netMovementCard");
  const netIcon = $("netMovementIcon");

  netCard.classList.remove("is-positive", "is-negative", "is-neutral");

  if (net > 0) {
    netCard.classList.add("is-positive");
    netIcon.textContent = "↗";
    $("netMovementNote").textContent = "More stock received";
  } else if (net < 0) {
    netCard.classList.add("is-negative");
    netIcon.textContent = "↘";
    $("netMovementNote").textContent = "More stock dispensed";
  } else {
    netCard.classList.add("is-neutral");
    netIcon.textContent = "−";
    $("netMovementNote").textContent = "Stock movement balanced";
  }

  const subtitle = grouping === "day"
    ? "Daily stock received compared with stock dispensed."
    : grouping === "week"
      ? "Weekly stock received compared with stock dispensed."
      : "Monthly stock received compared with stock dispensed.";

  $("movementChartSubtitle").textContent = subtitle;

  if (!records.length) {
    if (movementChart) {
      movementChart.destroy();
      movementChart = null;
    }
    canvas.classList.add("hidden");
    empty.classList.remove("hidden");
    return;
  }

  if (typeof Chart === "undefined") {
    canvas.classList.add("hidden");
    empty.textContent = "Chart library could not be loaded.";
    empty.classList.remove("hidden");
    return;
  }

  canvas.classList.remove("hidden");
  empty.classList.add("hidden");

  const labels = records.map((record) => {
    if (grouping === "month") {
      return record.date.toLocaleDateString("en-IN", { month: "short", year: "numeric" });
    }
    if (grouping === "week") {
      const end = new Date(record.date);
      end.setDate(end.getDate() + 6);
      const startText = record.date.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
      const endText = end.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
      return `${startText} – ${endText}`;
    }
    return record.date.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  });

  const receivedColor = "#16845b";
  const dispensedColor = "#d95745";
  const datasets = [];

  if (typeFilter === "ALL" || typeFilter === "IN") {
    datasets.push({
      label: "Stock received",
      data: records.map((r) => r.in),
      backgroundColor: receivedColor,
      borderColor: receivedColor,
      borderWidth: 1,
      borderRadius: 5,
      borderSkipped: false,
      maxBarThickness: 34,
    });
  }

  if (typeFilter === "ALL" || typeFilter === "OUT") {
    datasets.push({
      label: "Stock dispensed",
      data: records.map((r) => r.out),
      backgroundColor: dispensedColor,
      borderColor: dispensedColor,
      borderWidth: 1,
      borderRadius: 5,
      borderSkipped: false,
      maxBarThickness: 34,
    });
  }

  if (movementChart) {
    movementChart.destroy();
    movementChart = null;
  }

  movementChart = new Chart(canvas, {
    type: "bar",
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: "#173b32",
          titleColor: "#ffffff",
          bodyColor: "#ffffff",
          padding: 14,
          cornerRadius: 9,
          callbacks: {
            label: (context) => `${context.dataset.label}: ${formatUnits(context.parsed.y)} units`,
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            color: "#4c6660",
            maxRotation: 0,
            autoSkip: true,
            maxTicksLimit: 10,
            font: { family: "Hanken Grotesk", size: 11, weight: "600" },
          },
          border: { display: false },
        },
        y: {
          beginAtZero: true,
          grace: "8%",
          ticks: {
            precision: 0,
            color: "#4c6660",
            padding: 10,
            font: { family: "Hanken Grotesk", size: 11 },
            callback: (value) => formatUnits(value),
          },
          title: {
            display: true,
            text: "Quantity (units)",
            color: "#4c6660",
            font: { family: "Hanken Grotesk", size: 12, weight: "600" },
          },
          grid: { color: "rgba(18, 48, 43, 0.10)" },
          border: { display: false },
        },
      },
    },
  });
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
    const [summary, medicines, batches, lowStock, nearExpiry, movements, expiryRisk] = await Promise.all([
      fetchJSON("/api/dashboard/summary"),
      fetchJSON("/api/medicines"),
      fetchJSON("/api/batches"),
      fetchJSON("/api/alerts/low-stock"),
      fetchJSON("/api/alerts/near-expiry"),
      fetchJSON("/api/stock/movements"),
      fetchJSON(`/api/analytics/expiry-risk?window_days=${state.riskWindow}`),
    ]);
    Object.assign(state, {
      medicines: medicines || [],
      batches: batches || [],
      lowStock: lowStock || [],
      nearExpiry: nearExpiry || [],
      movements: movements || [],
      expiryRisk: expiryRisk || null,
    });

    $("medicineCount").textContent = String(summary.medicine_count);
    $("batchCount").textContent = String(summary.batch_count);
    $("unitCount").textContent = Number(summary.total_units).toLocaleString("en-IN");
    $("inventoryValue").textContent = rupee(summary.inventory_value);
    $("expiryValue").textContent = rupee(summary.near_expiry_value);

    renderPickers();
    renderInvoiceStage();
    renderAlerts();
    renderActivity();
    renderBatches();
    renderMovements();
    renderExpiryRisk();

    if (state.movementView === "chart") {
      renderMovementChart();
    }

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
  b.addEventListener("click", (e) => {
    e.preventDefault();
    switchView(b.dataset.jumpView);
    if (b.dataset.jumpSlide !== undefined) {
      const targetPanel = Number(b.dataset.jumpSlide) === 1 ? "risk" : "alerts";
      setTimeout(() => switchShelvesPanel(targetPanel), 190);
    }
  }));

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
    window.spiritAnimal?.celebrate();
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
    window.spiritAnimal?.celebrate();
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

$("movementDateFilter").addEventListener("change", () => {
  if (state.movementView === "chart") {
    renderMovementChart();
  }
});

$("movementTypeFilter").addEventListener("change", () => {
  if (state.movementView === "chart") {
    renderMovementChart();
  }
});

/* =========================================
   CUSTOM INSIGHTS FILTERS
========================================= */

function connectSegmentedFilter(containerId, buttonAttribute, selectId) {
  const container = $(containerId);
  const source = $(selectId);

  container.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => {
      const value = button.dataset[buttonAttribute];
      if (source.value === value) return;

      container.querySelectorAll("button").forEach((btn) => {
        btn.classList.toggle("is-active", btn === button);
      });

      source.value = value;
      source.dispatchEvent(new Event("change", { bubbles: true }));
    });
  });
}

connectSegmentedFilter("dateSegments", "range", "movementDateFilter");
connectSegmentedFilter("flowSegments", "flow", "movementTypeFilter");

/* =========================================
   LEDGER <-> INSIGHTS TRANSITION
========================================= */

const movementToggle = $("movementViewToggle");
let movementTransitioning = false;

movementToggle.querySelectorAll("button").forEach((button) => {
  button.addEventListener("click", () => {
    const nextView = button.dataset.mode;
    if (nextView === state.movementView || movementTransitioning) return;

    movementTransitioning = true;

    const oldView = state.movementView === "table"
      ? $("movementTableView")
      : $("movementChartView");

    const newView = nextView === "table"
      ? $("movementTableView")
      : $("movementChartView");

    movementToggle.dataset.view = nextView;
    window.spiritAnimal?.dashToElement(button, nextView === "chart" ? 148 : 168);

    movementToggle.querySelectorAll("button").forEach((btn) => {
      const active = btn.dataset.mode === nextView;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    oldView.classList.add("is-leaving");

    setTimeout(() => {
      oldView.classList.add("hidden");
      oldView.classList.remove("is-leaving");

      newView.classList.remove("hidden");
      newView.classList.add("is-entering");

      state.movementView = nextView;

      $("movementViewTitle").textContent =
        nextView === "chart" ? "Movement trends" : "All movements";

      if (nextView === "chart") {
        renderMovementChart();
        requestAnimationFrame(() => {
          movementChart?.resize();
        });
      }

      setTimeout(() => {
        newView.classList.remove("is-entering");
        movementTransitioning = false;
      }, 600);
    }, 240);
  });
});

$("refreshBtn").addEventListener("click", syncWorkspace);

/* =========================================
   SELL-THROUGH VS. EXPIRY RISK (PLAIN ENGLISH)
   ========================================= */

const RISK_LABELS = {
  WILL_EXPIRE: { label: "Likely to expire", cls: "will_expire" },
  NO_SALES: { label: "No recent sales", cls: "no_sales" },
  TIGHT: { label: "Tight margin", cls: "tight" },
  SAFE: { label: "Safe", cls: "safe" },
};

function renderExpiryRisk() {
  const data = state.expiryRisk;
  if (!data || !data.summary) return;
  const s = data.summary;
  const batches = data.batches || [];

  if ($("shelvesRiskBadge")) {
    const actionCount = (s.at_risk_batches || 0) + (s.tight || 0);
    $("shelvesRiskBadge").textContent = String(actionCount);
  }

  renderOverviewRisk(s);
  renderRiskHero(s);
  renderSellThroughCards(batches);
}

function renderOverviewRisk(s) {
  const headline = $("overviewRiskHeadline");
  const meter = $("overviewRiskMeter");
  const legend = $("overviewRiskLegend");
  if (!headline || !meter || !legend) return;

  if (s.total_batches === 0) {
    headline.textContent = "No active batches on shelves yet.";
    meter.innerHTML = "";
    legend.innerHTML = "";
    return;
  }

  if (s.at_risk_batches > 0) {
    headline.textContent =
      `${s.at_risk_batches} batch${s.at_risk_batches === 1 ? "" : "es"} won't sell before expiry ` +
      `(${s.total_unsold_units_at_risk.toLocaleString("en-IN")} units · ${rupee(s.total_waste_value_at_risk)} at risk)`;
  } else if (s.tight > 0) {
    headline.textContent = `No batches projected to expire unsold, though ${s.tight} batch${s.tight === 1 ? " has" : "es have"} a tight margin.`;
  } else {
    headline.textContent = `All ${s.total_batches} active batches are on track to sell out before expiry.`;
  }

  const totalVal = s.total_active_value || 0;
  const vb = s.value_breakdown || {};
  const parts = [
    { label: "Safe to sell", val: vb.safe || 0, cls: "risk-seg-safe", color: "var(--good)" },
    { label: "Tight margin", val: vb.tight || 0, cls: "risk-seg-tight", color: "#d48c25" },
    { label: "Expires unsold", val: vb.will_expire || 0, cls: "risk-seg-will_expire", color: "var(--bad)" },
    { label: "No recent sales", val: vb.no_sales || 0, cls: "risk-seg-no_sales", color: "#7b8b86" },
  ];

  meter.innerHTML = "";
  legend.innerHTML = "";
  parts.forEach((p) => {
    if (totalVal > 0 && p.val > 0) {
      const seg = el("div", `risk-meter-seg ${p.cls}`);
      seg.style.width = `${Math.max(2, (p.val / totalVal) * 100)}%`;
      seg.title = `${p.label}: ${rupee(p.val)}`;
      meter.append(seg);
    }
    const item = el("span", "risk-legend-item");
    const dot = el("i", "risk-dot");
    dot.style.background = p.color;
    item.append(dot, document.createTextNode(`${p.label}: ${rupee(p.val)}`));
    legend.append(item);
  });
}

function renderRiskHero(s) {
  const pillEl = $("riskAttentionPill");
  const kpisEl = $("riskKpis");
  if (!kpisEl) return;

  const needAttention = (s.at_risk_batches || 0) + (s.tight || 0);
  if (pillEl) {
    pillEl.textContent = needAttention > 0 ? `${needAttention} need attention` : "All clear";
    pillEl.classList.toggle("is-clear", needAttention === 0);
  }

  kpisEl.innerHTML = "";
  const atRiskSub = s.no_sales > 0
    ? `+ ${s.no_sales} with no recent sales`
    : "likely to expire unsold";

  const kpis = [
    {
      val: String(s.will_expire || 0),
      label: "At risk",
      sub: atRiskSub,
      bad: (s.will_expire || 0) > 0,
    },
    {
      val: `${(s.total_unsold_units_at_risk || 0).toLocaleString("en-IN")}`,
      label: "Units at risk",
      sub: "expected to remain unsold",
      bad: (s.total_unsold_units_at_risk || 0) > 0,
    },
    {
      val: rupee(s.total_waste_value_at_risk || 0),
      label: "Potential loss",
      sub: "estimated purchase value",
      bad: (s.total_waste_value_at_risk || 0) > 0,
    },
  ];

  kpis.forEach((k) => {
    const box = el("div", `risk-kpi${k.bad ? " is-bad" : ""}`);
    box.append(el("b", "", k.val), el("small", "", k.label), el("span", "risk-kpi-sub", k.sub));
    kpisEl.append(box);
  });
}

function buildActionText(b) {
  if (b.risk_tier === "NO_SALES") {
    return b.supplier_name
      ? `Check demand or ask ${b.supplier_name} for a return.`
      : "Check demand or request a supplier return.";
  }
  if (b.risk_tier === "WILL_EXPIRE") {
    if (b.days_until_expiry <= 35) return "Prioritise this batch for sale.";
    return b.supplier_name
      ? `Prioritise or ask ${b.supplier_name} for return/credit.`
      : "Prioritise, bundle, or request supplier credit.";
  }
  if (b.risk_tier === "TIGHT") return "Monitor sales and avoid overstocking.";
  return "No action needed — selling on pace.";
}

function renderSellThroughCards(allBatches) {
  const wrap = $("sellThroughCards");
  if (!wrap) return;
  wrap.innerHTML = "";

  const f = state.riskFilter;
  const list = allBatches.filter((b) => {
    if (f === "ALL") return true;
    if (f === "ACTION") return b.risk_tier !== "SAFE";
    return b.risk_tier === f;
  });

  if (!list.length) {
    const msg = f === "ACTION"
      ? "No batches need attention — everything is selling on pace."
      : "No batches match this filter.";
    wrap.append(el("div", "glass sell-empty", msg));
    return;
  }

  list.forEach((b, idx) => {
    const card = el("article", "glass sell-card");
    card.style.animationDelay = `${Math.min(idx * 40, 220)}ms`;

    // 1. Header: Medicine + batch + expiry + Risk status badge
    const top = el("div", "sell-card-top");
    const left = el("div");
    left.append(
      el("div", "sell-card-title", b.medicine_name),
      el("span", "sell-card-sub", `Batch ${b.batch_number} · Expires in ${b.days_until_expiry} days`)
    );
    const meta = RISK_LABELS[b.risk_tier] || { label: b.risk_tier, cls: "no_sales" };
    top.append(left, el("span", `sell-badge ${meta.cls}`, meta.label));

    // 2. Concise 2-column strip: Current stock vs Expected to remain
    const nums = el("div", "sell-nums");
    const stockCol = el("div", "sell-num");
    stockCol.append(el("span", "", "Current stock"), el("b", "", `${b.quantity.toLocaleString("en-IN")} units`));

    const remainCol = el("div", `sell-num ${b.projected_unsold_qty > 0 ? "is-risk" : "is-ok"}`);
    remainCol.append(
      el("span", "", "Expected to remain"),
      el("b", "", `${b.projected_unsold_qty.toLocaleString("en-IN")} units`)
    );
    nums.append(stockCol, remainCol);

    // 3. Subtle split bar
    const totalQty = Math.max(1, b.quantity);
    const sellPct = Math.round((b.projected_sellable_qty / totalQty) * 100);
    const wastePct = 100 - sellPct;
    const track = el("div", "sell-bar-track");
    if (sellPct > 0) {
      const sBar = el("div", b.risk_tier === "TIGHT" ? "sell-bar-tight" : "sell-bar-sell");
      sBar.style.width = `${sellPct}%`;
      track.append(sBar);
    }
    if (wastePct > 0) {
      const wBar = el("div", b.risk_tier === "NO_SALES" ? "sell-bar-idle" : "sell-bar-waste");
      wBar.style.width = `${wastePct}%`;
      track.append(wBar);
    }

    // 4. Concise Action line
    const actionLine = el("p", "sell-action-line");
    actionLine.append(el("strong", "", "Action: "), document.createTextNode(buildActionText(b)));

    // 5. Expandable detailed metrics
    const details = document.createElement("details");
    details.className = "sell-details";
    const summary = document.createElement("summary");
    summary.textContent = "More details";
    const grid = el("div", "sell-details-grid");
    const detailItems = [
      ["Sales pace", b.avg_daily_sales > 0 ? `${b.avg_daily_sales.toFixed(1)} units/day (${b.total_sold_window} in ${b.window_days}d)` : `0 sold in ${b.window_days}d`],
      ["Est. time to clear", b.days_to_clear !== null ? `~${Math.round(b.days_to_clear)} days` : "N/A (no sales)"],
      ["Potential loss", b.projected_waste_value > 0 ? rupee(b.projected_waste_value) : "₹0"],
      ["Expiry date", b.expiry_date],
      ["Supplier", b.supplier_name || "Not assigned"],
      ["FEFO queue", b.fefo_position > 1 ? `#${b.fefo_position} (${b.cumulative_qty_ahead} units ahead)` : "#1 (next to sell)"],
    ];
    detailItems.forEach(([k, v]) => {
      const cell = el("div");
      cell.append(el("span", "", k), el("b", "", v));
      grid.append(cell);
    });
    details.append(summary, grid);

    card.append(top, nums, track, actionLine, details);
    wrap.append(card);
  });
}

document.querySelectorAll("[data-risk-filter]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.riskFilter = btn.dataset.riskFilter;
    document.querySelectorAll("[data-risk-filter]").forEach((b) =>
      b.classList.toggle("is-active", b === btn)
    );
    renderSellThroughCards(state.expiryRisk?.batches || []);
  });
});

$("riskWindowSelect")?.addEventListener("change", async (e) => {
  state.riskWindow = Number(e.target.value) || 30;
  try {
    state.expiryRisk = await fetchJSON(`/api/analytics/expiry-risk?window_days=${state.riskWindow}`);
    renderExpiryRisk();
  } catch (err) {
    showToast("err", err.message);
  }
});

/* =========================================
   SHELVES TOGGLE + SWIPE TRANSITIONS
   ========================================= */

const SHELVES_PANELS = {
  alerts: "shelvesAlertsPanel",
  risk: "shelvesRiskPanel",
  batches: "shelvesBatchesPanel",
};
const SHELVES_ORDER = ["alerts", "risk", "batches"];
let shelvesTransitioning = false;

function positionShelvesIndicator(panel) {
  const toggle = $("shelvesToggle");
  const indicator = toggle?.querySelector(".shelves-toggle-indicator");
  const btn = toggle?.querySelector(`button[data-panel="${panel}"]`);
  if (!toggle || !indicator || !btn || !btn.offsetWidth) return;
  indicator.style.width = `${btn.offsetWidth}px`;
  indicator.style.transform = `translateX(${btn.offsetLeft - 4}px)`;
}

function switchShelvesPanel(nextPanel) {
  if (!SHELVES_PANELS[nextPanel] || nextPanel === state.shelvesPanel || shelvesTransitioning) {
    positionShelvesIndicator(state.shelvesPanel);
    return;
  }

  const toggle = $("shelvesToggle");
  const outEl = $(SHELVES_PANELS[state.shelvesPanel]);
  const inEl = $(SHELVES_PANELS[nextPanel]);
  if (!toggle || !outEl || !inEl) return;

  shelvesTransitioning = true;
  const forward = SHELVES_ORDER.indexOf(nextPanel) > SHELVES_ORDER.indexOf(state.shelvesPanel);

  toggle.dataset.panel = nextPanel;
  toggle.querySelectorAll("button").forEach((b) => {
    const active = b.dataset.panel === nextPanel;
    b.classList.toggle("is-active", active);
    b.setAttribute("aria-selected", String(active));
  });
  positionShelvesIndicator(nextPanel);
  const targetBtn = toggle.querySelector(`button[data-panel="${nextPanel}"]`);
  const panelHue = nextPanel === "risk" ? 36 : nextPanel === "batches" ? 172 : 162;
  window.spiritAnimal?.dashToElement(targetBtn, panelHue);

  outEl.classList.remove("is-active", "is-entering-left", "is-entering-right");
  outEl.classList.add(forward ? "is-leaving-left" : "is-leaving-right");

  setTimeout(() => {
    outEl.classList.add("hidden");
    outEl.classList.remove("is-leaving-left", "is-leaving-right");

    inEl.classList.remove("hidden");
    inEl.classList.add("is-active", forward ? "is-entering-right" : "is-entering-left");
    state.shelvesPanel = nextPanel;

    setTimeout(() => {
      inEl.classList.remove("is-entering-right", "is-entering-left");
      shelvesTransitioning = false;
    }, 420);
  }, 170);
}

$("shelvesToggle")?.querySelectorAll("button").forEach((btn) => {
  btn.addEventListener("click", () => switchShelvesPanel(btn.dataset.panel));
});

// Touch swipe support across Alerts <-> Sell-through <-> All batches
(() => {
  const stage = $("shelvesStage");
  if (!stage) return;
  let startX = 0, startY = 0;
  stage.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
  }, { passive: true });
  stage.addEventListener("touchend", (e) => {
    if (!e.changedTouches.length) return;
    const dx = e.changedTouches[0].clientX - startX;
    const dy = e.changedTouches[0].clientY - startY;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      const idx = SHELVES_ORDER.indexOf(state.shelvesPanel);
      const nextIdx = dx < 0 ? Math.min(SHELVES_ORDER.length - 1, idx + 1) : Math.max(0, idx - 1);
      switchShelvesPanel(SHELVES_ORDER[nextIdx]);
    }
  }, { passive: true });
})();

window.addEventListener("resize", () => {
  positionNavIndicator(state.activeView);
  if (state.activeView === "inventory") positionShelvesIndicator(state.shelvesPanel);
});

positionNavIndicator("overview");
$("todayLabel").textContent = fmtDate();
renderInvoiceStage();
syncWorkspace();