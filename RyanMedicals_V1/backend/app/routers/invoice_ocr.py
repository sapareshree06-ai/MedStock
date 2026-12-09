import asyncio
import os
from datetime import date
from difflib import SequenceMatcher
from pathlib import Path

from dotenv import dotenv_values, load_dotenv
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from google import genai
from google.genai import types
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Batch, Medicine, StockMovement, Supplier
from app.schema.invoice_extract import (
    BulkStockInRequest,
    BulkStockInResponse,
    EnrichedInvoiceItem,
    GeminiInvoiceOutput,
    InvoiceExtractionResponse,
)

BACKEND_DIR = Path(__file__).resolve().parents[2]
ENV_PATH = BACKEND_DIR / ".env"
if ENV_PATH.exists():
    load_dotenv(ENV_PATH, override=True)
elif (BACKEND_DIR.parent / ".env").exists():
    ENV_PATH = BACKEND_DIR.parent / ".env"
    load_dotenv(ENV_PATH, override=True)

router = APIRouter(prefix="/api/stock", tags=["Invoice OCR & Bulk Stock-In"])

ALLOWED_MIME_TYPES = {"image/jpeg", "image/png", "image/webp", "application/pdf"}
RETRYABLE_MARKERS = (
    "503",
    "UNAVAILABLE",
    "429",
    "RESOURCE_EXHAUSTED",
    "502",
    "504",
    "DEADLINE_EXCEEDED",
    "timed out",
    "timeout",
    "connection reset",
)


def _get_gemini_config() -> tuple[str | None, str, str | None]:
    values = dotenv_values(ENV_PATH) if ENV_PATH.exists() else {}
    api_key = (values.get("GEMINI_API_KEY") or os.getenv("GEMINI_API_KEY") or "").strip()
    model_name = (
        values.get("GEMINI_VISION_MODEL")
        or os.getenv("GEMINI_VISION_MODEL")
        or "gemini-3.8-flash"
    ).strip()
    fallback_model = (
        values.get("GEMINI_FALLBACK_MODEL")
        or os.getenv("GEMINI_FALLBACK_MODEL")
        or ""
    ).strip()
    return api_key or None, model_name, (fallback_model or None)


def _is_retryable_gemini_error(exc: Exception) -> bool:
    msg = str(exc)
    return any(marker in msg for marker in RETRYABLE_MARKERS)


async def _generate_with_retry(
    api_key: str,
    models_to_try: list[str],
    contents: list,
    config: types.GenerateContentConfig,
    max_retries_per_model: int = 1,
    base_delay_seconds: float = 0.5,
    timeout_ms: int = 60000,
) -> tuple[str, str]:
    client = genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(timeout=timeout_ms),
    )
    last_exc: Exception | None = None

    for model_idx, current_model in enumerate(models_to_try):
        for attempt in range(max_retries_per_model):
            try:
                response = await asyncio.to_thread(
                    client.models.generate_content,
                    model=current_model,
                    contents=contents,
                    config=config,
                )
                return response.text, current_model
            except Exception as exc:
                last_exc = exc
                if not _is_retryable_gemini_error(exc):
                    raise
                if attempt < max_retries_per_model - 1:
                    await asyncio.sleep(base_delay_seconds * (2**attempt))

        if model_idx < len(models_to_try) - 1:
            await asyncio.sleep(0.5)

    assert last_exc is not None
    raise last_exc


def _best_medicine_match(raw_name: str, medicines: list[Medicine]) -> tuple[Medicine | None, float]:
    target = raw_name.strip().lower()
    best_med = None
    best_score = 0.0
    for med in medicines:
        candidate = med.name.strip().lower()
        if target == candidate:
            return med, 1.0
        if target in candidate or candidate in target:
            score = 0.85
        else:
            score = SequenceMatcher(None, target, candidate).ratio()
        if score > best_score:
            best_score = score
            best_med = med
    return (best_med, round(best_score, 2)) if best_score >= 0.55 else (None, round(best_score, 2))


@router.post("/extract-invoice", response_model=InvoiceExtractionResponse)
async def extract_invoice(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
):
    if file.content_type not in ALLOWED_MIME_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type '{file.content_type}'. Upload JPG, PNG, WEBP, or PDF.",
        )

    api_key, model_name, fallback_model = _get_gemini_config()
    if not api_key or api_key == "your_actual_gemini_api_key_here":
        raise HTTPException(status_code=500, detail="GEMINI_API_KEY is missing in backend/.env")

    file_bytes = await file.read()
    if not file_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    prompt = (
        "Extract the supplier name, invoice number, and purchased medicine line items from this "
        "pharmacy supplier invoice. Return only actual medicine/supply rows (ignore subtotals, GST "
        "summaries, shipping, or grand totals). If batch_number or unit_cost is not clearly printed, "
        "return null for that field. Do NOT guess or invent any dates."
    )

    models_to_try = [model_name]
    if fallback_model and fallback_model != model_name:
        models_to_try.append(fallback_model)

    try:
        raw_text, _ = await _generate_with_retry(
            api_key=api_key,
            models_to_try=models_to_try,
            contents=[
                types.Part.from_bytes(data=file_bytes, mime_type=file.content_type),
                prompt,
            ],
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=GeminiInvoiceOutput,
                temperature=0.0,
            ),
        )
        extracted = GeminiInvoiceOutput.model_validate_json(raw_text)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Gemini extraction failed: {exc}") from exc

    medicines = db.query(Medicine).all()
    matched_supplier_id = None
    if extracted.supplier_name:
        sup = (
            db.query(Supplier)
            .filter(Supplier.name.ilike(f"%{extracted.supplier_name.strip()}%"))
            .first()
        )
        if sup:
            matched_supplier_id = sup.id

    enriched_items: list[EnrichedInvoiceItem] = []
    for item in extracted.items:
        med, score = _best_medicine_match(item.raw_name, medicines)
        existing_exp = None
        if med and item.batch_number:
            existing_batch = (
                db.query(Batch)
                .filter(
                    Batch.medicine_id == med.id,
                    Batch.batch_number == item.batch_number.strip(),
                )
                .first()
            )
            if existing_batch:
                existing_exp = existing_batch.expiry_date

        enriched_items.append(
            EnrichedInvoiceItem(
                raw_name=item.raw_name,
                matched_medicine_id=med.id if med else None,
                matched_medicine_name=med.name if med else None,
                match_score=score,
                batch_number=item.batch_number.strip() if item.batch_number else None,
                quantity=item.quantity,
                unit_cost=item.unit_cost,
                existing_expiry_date=existing_exp,
                expiry_date=existing_exp,
            )
        )

    return InvoiceExtractionResponse(
        supplier_name=extracted.supplier_name,
        matched_supplier_id=matched_supplier_id,
        invoice_number=extracted.invoice_number,
        items=enriched_items,
    )


@router.post("/in-bulk", response_model=BulkStockInResponse)
def bulk_stock_in(payload: BulkStockInRequest, db: Session = Depends(get_db)):
    today = date.today()
    for idx, row in enumerate(payload.rows, start=1):
        if row.expiry_date <= today:
            raise HTTPException(
                status_code=400,
                detail=f"Row {idx}: Expiry date ({row.expiry_date}) must be in the future.",
            )

    try:
        db.execute(text("BEGIN IMMEDIATE"))
        created_movements = 0

        for idx, row in enumerate(payload.rows, start=1):
            med = None
            if row.medicine_id is not None:
                med = db.query(Medicine).filter(Medicine.id == row.medicine_id).first()
                if not med:
                    raise HTTPException(
                        status_code=404,
                        detail=f"Row {idx}: Medicine ID {row.medicine_id} not found.",
                    )
            else:
                clean_med_name = (row.medicine_name or "").strip()
                if not clean_med_name:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Row {idx}: Choose an existing medicine or provide a new medicine name.",
                    )
                med = db.query(Medicine).filter(Medicine.name.ilike(clean_med_name)).first()
                if not med:
                    med = Medicine(name=clean_med_name, reorder_level=10)
                    db.add(med)
                    db.flush()

            clean_batch = row.batch_number.strip()
            qty_int = int(row.quantity)
            batch = (
                db.query(Batch)
                .filter(Batch.medicine_id == med.id, Batch.batch_number == clean_batch)
                .first()
            )

            if batch:
                if batch.expiry_date != row.expiry_date:
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            f"Batch '{clean_batch}' for {med.name} already exists with expiry "
                            f"{batch.expiry_date}, conflicting with {row.expiry_date}."
                        ),
                    )
                batch.quantity += qty_int
                if row.unit_cost > 0:
                    batch.purchase_price = row.unit_cost
                if row.supplier_id is not None and batch.supplier_id is None:
                    batch.supplier_id = row.supplier_id
            else:
                batch = Batch(
                    medicine_id=med.id,
                    supplier_id=row.supplier_id,
                    batch_number=clean_batch,
                    expiry_date=row.expiry_date,
                    quantity=qty_int,
                    purchase_price=row.unit_cost,
                    mrp=0.0,
                )
                db.add(batch)
                db.flush()

            movement = StockMovement(
                batch_id=batch.id,
                movement_type="IN",
                quantity=qty_int,
                notes=(
                    f"Invoice {payload.invoice_number}"
                    if payload.invoice_number
                    else "Invoice bulk stock-in"
                ),
            )
            db.add(movement)
            created_movements += 1

        db.commit()
        return BulkStockInResponse(
            status="ok",
            posted_items=created_movements,
            invoice_number=payload.invoice_number,
        )
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"Bulk stock-in failed: {exc}") from exc