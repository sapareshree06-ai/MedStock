import { API } from "../config.js";
import { state, medicineName } from "../state.js";
import { $ } from "../utils/dom.js";
import { pageHeading } from "../components/layout.js";
import { field, selectField, textareaField, formData } from "../components/forms.js";

export const title = "Receive stock";

let stagedInvoice = {
  invoice_number: "",
  supplier_name: "",
  matched_supplier_id: null,
  rows: [],
  statusMessage: "",
  errorMessage: "",
  extracting: false,
  submitting: false,
};

function todayIso() {
  return new Date().toISOString().split("T")[0];
}

function escapeAttr(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderMedicineOptions(selectedId) {
  const meds = state.medicines || [];
  const placeholder = `<option value="">Select medicine...</option>`;
  const opts = meds.map((m) => {
    const sel = Number(selectedId) === Number(m.id) ? " selected" : "";
    return `<option value="${m.id}"${sel}>${escapeAttr(m.name)}</option>`;
  });
  return placeholder + opts.join("");
}

function renderStagingRows() {
  if (!stagedInvoice.rows.length) {
    return `<tr><td colspan="7" class="muted" style="text-align:center;padding:16px;">No staged invoice items yet. Upload an invoice image above or click "+ Add row".</td></tr>`;
  }

  const today = todayIso();

  return stagedInvoice.rows
    .map((row, idx) => {
      const hasValidExpiry = Boolean(row.expiry_date) && row.expiry_date > today;
      const expiryStyle = hasValidExpiry
        ? ""
        : "border-color:#d97706;background:#fffbeb;";
      const matchBadge = row.matched_medicine_name
        ? `<div class="muted" style="font-size:11px;">OCR: ${escapeAttr(row.raw_name)} (${Math.round((row.match_score || 0) * 100)}%)</div>`
        : `<div class="muted" style="font-size:11px;color:#b45309;">OCR: ${escapeAttr(row.raw_name || "Unmatched")}</div>`;

      return `
        <tr data-row-index="${idx}">
          <td>
            <select class="input stage-medicine" data-idx="${idx}">
              ${renderMedicineOptions(row.medicine_id)}
            </select>
            ${matchBadge}
          </td>
          <td>
            <input
              type="text"
              class="input stage-batch"
              data-idx="${idx}"
              value="${escapeAttr(row.batch_number)}"
              placeholder="Batch #"
            />
          </td>
          <td>
            <input
              type="number"
              class="input stage-qty"
              data-idx="${idx}"
              min="1"
              step="1"
              value="${escapeAttr(row.quantity)}"
            />
          </td>
          <td>
            <input
              type="number"
              class="input stage-cost"
              data-idx="${idx}"
              min="0"
              step="0.01"
              value="${escapeAttr(row.unit_cost)}"
            />
          </td>
          <td>
            <input
              type="date"
              class="input stage-expiry"
              data-idx="${idx}"
              style="${expiryStyle}"
              value="${escapeAttr(row.expiry_date)}"
            />
            ${
              !hasValidExpiry
                ? `<div style="font-size:11px;color:#b45309;">Enter future expiry</div>`
                : row.existing_expiry_date
                ? `<div class="muted" style="font-size:11px;">Known batch expiry</div>`
                : `<div class="muted" style="font-size:11px;">Verified expiry</div>`
            }
          </td>
          <td style="text-align:center;">
            <button
              type="button"
              class="btn btn-secondary stage-remove"
              data-idx="${idx}"
              title="Remove row"
            >Remove</button>
          </td>
        </tr>
      `;
    })
    .join("");
}

function renderStagingCard() {
  const alertHtml = stagedInvoice.errorMessage
    ? `<div class="alert alert-error" style="margin-bottom:12px;">${escapeAttr(stagedInvoice.errorMessage)}</div>`
    : stagedInvoice.statusMessage
    ? `<div class="alert alert-success" style="margin-bottom:12px;">${escapeAttr(stagedInvoice.statusMessage)}</div>`
    : "";

  return `
    <section class="panel form-panel" style="margin-bottom:20px;">
      <div class="panel-head">
        <div>
          <h2>Invoice OCR &amp; staging review</h2>
          <p>Upload a supplier invoice to extract items, verify batch &amp; expiry dates manually, then commit atomically.</p>
        </div>
      </div>
      <div class="panel-body">
        ${alertHtml}
        <div class="form-grid" style="align-items:end;margin-bottom:16px;">
          <div class="field">
            <label for="invoiceFileInput">Supplier invoice image / PDF</label>
            <input
              id="invoiceFileInput"
              type="file"
              class="input"
              accept="image/jpeg,image/png,image/webp,application/pdf"
            />
          </div>
          <div class="field">
            <label for="stagedInvoiceNumber">Invoice number</label>
            <input
              id="stagedInvoiceNumber"
              type="text"
              class="input"
              value="${escapeAttr(stagedInvoice.invoice_number)}"
              placeholder="Auto-filled or enter invoice #"
            />
          </div>
          <div class="form-actions" style="margin-top:0;gap:8px;">
            <button
              id="extractInvoiceBtn"
              type="button"
              class="btn btn-secondary"
              ${stagedInvoice.extracting ? "disabled" : ""}
            >${stagedInvoice.extracting ? "Extracting..." : "Extract items"}</button>
            <button
              id="addStageRowBtn"
              type="button"
              class="btn btn-secondary"
            >+ Add row</button>
          </div>
        </div>

        <div class="table-wrap" style="overflow-x:auto;">
          <table class="table" id="invoiceStagingTable">
            <thead>
              <tr>
                <th>Medicine</th>
                <th>Batch number</th>
                <th>Quantity</th>
                <th>Unit cost</th>
                <th>Expiry date (manual)</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${renderStagingRows()}
            </tbody>
          </table>
        </div>

        <div class="form-actions" style="margin-top:16px;justify-content:flex-end;gap:10px;">
          <button
            id="clearStageBtn"
            type="button"
            class="btn btn-secondary"
            ${stagedInvoice.submitting ? "disabled" : ""}
          >Clear</button>
          <button
            id="commitBulkStockBtn"
            type="button"
            class="btn btn-primary"
            ${stagedInvoice.submitting || !stagedInvoice.rows.length ? "disabled" : ""}
          >${stagedInvoice.submitting ? "Posting stock..." : "Confirm & post bulk stock-in"}</button>
        </div>
      </div>
    </section>
  `;
}

export function render() {
  const batchOptions = state.batches.map((b) => [
    b.id,
    `${medicineName(b.medicine_id)} · ${b.batch_number} · ${b.quantity} units`,
  ]);

  const manualReceiptCard = `
    <section class="panel form-panel">
      <div class="panel-head">
        <div>
          <h2>Stock receipt</h2>
          <p>Choose the batch that has physically arrived</p>
        </div>
      </div>
      <div class="panel-body">
        <form id="stockInForm">
          <div class="form-grid">
            ${selectField("batch_id", "Medicine batch", batchOptions, true)}
            ${field("quantity", "Quantity received", "number", "Enter units received", true)}
            ${textareaField("notes", "Notes", "Invoice reference or receipt details")}
          </div>
          <div class="form-actions">
            <button class="btn btn-primary" type="submit">Record stock receipt</button>
          </div>
        </form>
      </div>
    </section>
  `;

  return (
    pageHeading("STOCK OPERATIONS", "Receive stock", "Add incoming units to an existing batch or extract from an invoice.") +
    renderStagingCard() +
    manualReceiptCard
  );
}

function rerenderCurrentView(submit) {
  const root = document.querySelector("#app") || document.querySelector("main");
  if (root) {
    root.innerHTML = render();
    bind({ submit });
  }
}

export function bind({ submit }) {
  // 1. Existing single-batch stock-in form
  $("stockInForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = formData(e);
    await submit(
      "/api/stock/in",
      {
        batch_id: Number(f.get("batch_id")),
        quantity: Number(f.get("quantity")),
        notes: f.get("notes") || null,
      },
      "Stock receipt recorded."
    );
  });

  // 2. Invoice number input sync
  $("stagedInvoiceNumber")?.addEventListener("input", (e) => {
    stagedInvoice.invoice_number = e.target.value;
  });

  // 3. Extract invoice via Gemini Vision endpoint
  $("extractInvoiceBtn")?.addEventListener("click", async () => {
    const fileInput = $("invoiceFileInput");
    const file = fileInput?.files?.[0];
    stagedInvoice.errorMessage = "";
    stagedInvoice.statusMessage = "";

    if (!file) {
      stagedInvoice.errorMessage = "Please select an invoice image or PDF first.";
      rerenderCurrentView(submit);
      return;
    }

    stagedInvoice.extracting = true;
    rerenderCurrentView(submit);

    try {
      const fd = new FormData();
      fd.append("file", file);

      const response = await fetch(`${API}/api/stock/extract-invoice`, {
        method: "POST",
        body: fd,
      });

      const raw = await response.text();
      const data = raw ? JSON.parse(raw) : null;
      if (!response.ok) {
        throw new Error(data?.detail || `Extraction failed (HTTP ${response.status})`);
      }

      stagedInvoice.invoice_number = data.invoice_number || stagedInvoice.invoice_number || "";
      stagedInvoice.supplier_name = data.supplier_name || "";
      stagedInvoice.matched_supplier_id = data.matched_supplier_id || null;
      stagedInvoice.rows = (data.items || []).map((item) => ({
        raw_name: item.raw_name || "",
        matched_medicine_name: item.matched_medicine_name || null,
        match_score: item.match_score || 0,
        medicine_id: item.matched_medicine_id || "",
        batch_number: item.batch_number || "",
        quantity: item.quantity ?? 1,
        unit_cost: item.unit_cost ?? 0,
        existing_expiry_date: item.existing_expiry_date || null,
        expiry_date: item.expiry_date || "",
      }));
      stagedInvoice.statusMessage = `Extracted ${stagedInvoice.rows.length} line item(s). Please verify expiry dates before posting.`;
    } catch (err) {
      stagedInvoice.errorMessage = err.message || "Failed to extract invoice.";
    } finally {
      stagedInvoice.extracting = false;
      rerenderCurrentView(submit);
    }
  });

  // 4. Add blank row
  $("addStageRowBtn")?.addEventListener("click", () => {
    stagedInvoice.errorMessage = "";
    stagedInvoice.rows.push({
      raw_name: "Manual entry",
      matched_medicine_name: null,
      match_score: 0,
      medicine_id: "",
      batch_number: "",
      quantity: 1,
      unit_cost: 0,
      existing_expiry_date: null,
      expiry_date: "",
    });
    rerenderCurrentView(submit);
  });

  // 5. Clear staging rows
  $("clearStageBtn")?.addEventListener("click", () => {
    stagedInvoice = {
      invoice_number: "",
      supplier_name: "",
      matched_supplier_id: null,
      rows: [],
      statusMessage: "",
      errorMessage: "",
      extracting: false,
      submitting: false,
    };
    rerenderCurrentView(submit);
  });

  // 6. Row edits & removal
  document.querySelectorAll(".stage-medicine").forEach((el) => {
    el.addEventListener("change", (e) => {
      const idx = Number(e.target.dataset.idx);
      stagedInvoice.rows[idx].medicine_id = e.target.value ? Number(e.target.value) : "";
    });
  });

  document.querySelectorAll(".stage-batch").forEach((el) => {
    el.addEventListener("input", (e) => {
      const idx = Number(e.target.dataset.idx);
      stagedInvoice.rows[idx].batch_number = e.target.value;
    });
  });

  document.querySelectorAll(".stage-qty").forEach((el) => {
    el.addEventListener("input", (e) => {
      const idx = Number(e.target.dataset.idx);
      stagedInvoice.rows[idx].quantity = e.target.value;
    });
  });

  document.querySelectorAll(".stage-cost").forEach((el) => {
    el.addEventListener("input", (e) => {
      const idx = Number(e.target.dataset.idx);
      stagedInvoice.rows[idx].unit_cost = e.target.value;
    });
  });

  document.querySelectorAll(".stage-expiry").forEach((el) => {
    el.addEventListener("change", (e) => {
      const idx = Number(e.target.dataset.idx);
      stagedInvoice.rows[idx].expiry_date = e.target.value;
      rerenderCurrentView(submit);
    });
  });

  document.querySelectorAll(".stage-remove").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const idx = Number(e.target.dataset.idx);
      stagedInvoice.rows.splice(idx, 1);
      rerenderCurrentView(submit);
    });
  });

  // 7. Validate & post bulk stock-in atomically
  $("commitBulkStockBtn")?.addEventListener("click", async () => {
    stagedInvoice.errorMessage = "";
    stagedInvoice.statusMessage = "";

    const today = todayIso();
    const payloadRows = [];

    for (let i = 0; i < stagedInvoice.rows.length; i++) {
      const r = stagedInvoice.rows[i];
      const qty = Number(r.quantity);
      const cost = Number(r.unit_cost ?? 0);
      const batchNo = String(r.batch_number || "").trim();

      if (!r.medicine_id) {
        stagedInvoice.errorMessage = `Row ${i + 1}: Select a medicine from the catalog.`;
        rerenderCurrentView(submit);
        return;
      }
      if (!batchNo) {
        stagedInvoice.errorMessage = `Row ${i + 1}: Enter a batch number.`;
        rerenderCurrentView(submit);
        return;
      }
      if (!Number.isFinite(qty) || qty <= 0) {
        stagedInvoice.errorMessage = `Row ${i + 1}: Quantity must be greater than 0.`;
        rerenderCurrentView(submit);
        return;
      }
      if (!r.expiry_date || r.expiry_date <= today) {
        stagedInvoice.errorMessage = `Row ${i + 1}: Enter a valid future expiry date.`;
        rerenderCurrentView(submit);
        return;
      }

      payloadRows.push({
        medicine_id: Number(r.medicine_id),
        batch_number: batchNo,
        expiry_date: r.expiry_date,
        quantity: qty,
        unit_cost: Number.isFinite(cost) && cost >= 0 ? cost : 0,
        supplier_id: stagedInvoice.matched_supplier_id,
      });
    }

    if (!payloadRows.length) {
      stagedInvoice.errorMessage = "Add at least one row before posting bulk stock-in.";
      rerenderCurrentView(submit);
      return;
    }

    stagedInvoice.submitting = true;
    rerenderCurrentView(submit);

    try {
      await submit(
        "/api/stock/in-bulk",
        {
          invoice_number: (stagedInvoice.invoice_number || "").trim() || null,
          rows: payloadRows,
        },
        `Posted ${payloadRows.length} invoice item(s) to stock.`
      );

      stagedInvoice = {
        invoice_number: "",
        supplier_name: "",
        matched_supplier_id: null,
        rows: [],
        statusMessage: `Successfully committed ${payloadRows.length} item(s).`,
        errorMessage: "",
        extracting: false,
        submitting: false,
      };
      rerenderCurrentView(submit);
    } catch (err) {
      stagedInvoice.submitting = false;
      stagedInvoice.errorMessage = err.message || "Bulk stock-in failed.";
      rerenderCurrentView(submit);
    }
  });
}