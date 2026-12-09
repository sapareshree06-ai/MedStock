from datetime import date
from typing import List, Optional
from pydantic import BaseModel, Field


class GeminiExtractedItem(BaseModel):
    raw_name: str = Field(..., description="Exact medicine/product name as printed on the invoice")
    batch_number: Optional[str] = Field(None, description="Batch or Lot number if printed on the invoice")
    quantity: float = Field(..., description="Purchased quantity (numeric, greater than 0)")
    unit_cost: Optional[float] = Field(None, description="Cost per unit/strip/pack if printed")


class GeminiInvoiceOutput(BaseModel):
    supplier_name: Optional[str] = Field(None, description="Distributor or supplier name at top of bill")
    invoice_number: Optional[str] = Field(None, description="Invoice / Bill / Challan number")
    items: List[GeminiExtractedItem] = Field(default_factory=list)


class EnrichedInvoiceItem(BaseModel):
    raw_name: str
    matched_medicine_id: Optional[int] = None
    matched_medicine_name: Optional[str] = None
    match_score: float = 0.0
    batch_number: Optional[str] = None
    quantity: float
    unit_cost: Optional[float] = None
    existing_expiry_date: Optional[date] = None
    expiry_date: Optional[date] = None  # Kept None for new batches so user enters it manually


class InvoiceExtractionResponse(BaseModel):
    supplier_name: Optional[str] = None
    matched_supplier_id: Optional[int] = None
    invoice_number: Optional[str] = None
    items: List[EnrichedInvoiceItem] = Field(default_factory=list)


class BulkStockInRow(BaseModel):
    medicine_id: Optional[int] = None
    medicine_name: Optional[str] = None
    batch_number: str = Field(..., min_length=1)
    expiry_date: date
    quantity: float = Field(..., gt=0)
    unit_cost: float = Field(default=0.0, ge=0)
    supplier_id: Optional[int] = None


class BulkStockInRequest(BaseModel):
    invoice_number: Optional[str] = None
    rows: List[BulkStockInRow] = Field(..., min_length=1)


class BulkStockInResponse(BaseModel):
    status: str = "ok"
    posted_items: int
    invoice_number: Optional[str] = None