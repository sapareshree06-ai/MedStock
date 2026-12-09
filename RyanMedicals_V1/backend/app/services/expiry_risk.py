"""
Sell-Through vs. Expiry Risk Engine — MedStock IQ

Compares each active batch's remaining shelf life against the medicine's
actual sales pace (in FEFO order) to flag batches likely to expire unsold
before they can be sold through.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass
from datetime import date
from enum import Enum

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Batch, Medicine, Supplier
from .reorder import DEFAULT_WINDOW_DAYS, _sales_velocity


class ExpiryRiskTier(str, Enum):
    WILL_EXPIRE = "WILL_EXPIRE"  # Projected to expire with unsold units
    TIGHT = "TIGHT"              # Clears before expiry, but <= 14d buffer
    SAFE = "SAFE"                # Clears comfortably (> 14d buffer)
    NO_SALES = "NO_SALES"        # Zero sales in lookback window — cannot clear at current pace


@dataclass
class BatchExpiryRisk:
    batch_id: int
    batch_number: str
    medicine_id: int
    medicine_name: str
    category: str | None
    supplier_id: int | None
    supplier_name: str | None

    quantity: int
    purchase_price: float
    expiry_date: str
    days_until_expiry: int

    avg_daily_sales: float
    total_sold_window: int
    window_days: int

    fefo_position: int
    cumulative_qty_ahead: int
    days_to_clear: float | None
    margin_days: float | None

    projected_sellable_qty: int
    projected_unsold_qty: int
    projected_waste_value: float

    risk_tier: str
    action_hint: str


def _action_hint(risk_tier: str, days_until_expiry: int, window_days: int) -> str:
    """Return a plain-English recommendation for the shopkeeper."""
    if risk_tier == ExpiryRiskTier.WILL_EXPIRE.value:
        if days_until_expiry <= 30:
            return "Push first at counter, discount, or bundle immediately"
        return "Bundle slow stock or negotiate supplier return / credit"
    if risk_tier == ExpiryRiskTier.NO_SALES.value:
        return f"No sales in {window_days}d — check demand or request supplier return"
    if risk_tier == ExpiryRiskTier.TIGHT.value:
        return "Prioritize in FEFO — clears close to expiry"
    return "On track to sell out before expiry"


def analyze_expiry_risk(
    db: Session,
    *,
    window_days: int = DEFAULT_WINDOW_DAYS,
) -> dict:
    """Analyze all active (non-expired, quantity > 0) batches for sell-through vs. expiry risk."""
    today = date.today()
    medicines = db.scalars(select(Medicine).order_by(Medicine.name)).all()
    suppliers_by_id = {
        s.id: s.name for s in db.scalars(select(Supplier)).all()
    }

    batch_risks: list[BatchExpiryRisk] = []

    for medicine in medicines:
        avg_daily, total_sold = _sales_velocity(medicine.id, window_days, db)

        # Active batches in FEFO order (earliest expiry first)
        active_batches = sorted(
            [b for b in medicine.batches if b.quantity > 0 and b.expiry_date >= today],
            key=lambda b: (b.expiry_date, b.id),
        )

        cumulative_qty = 0
        for idx, batch in enumerate(active_batches, start=1):
            days_until_expiry = max(0, (batch.expiry_date - today).days)
            qty_ahead = cumulative_qty
            cumulative_qty += batch.quantity

            if avg_daily > 0:
                days_to_clear = round(cumulative_qty / avg_daily, 1)
                days_to_start = qty_ahead / avg_daily
                available_sell_days = max(0.0, days_until_expiry - days_to_start)
                sellable = min(batch.quantity, int(math.floor(avg_daily * available_sell_days)))
                unsold = max(0, batch.quantity - sellable)
                margin_days = round(days_until_expiry - days_to_clear, 1)

                if unsold > 0:
                    risk_tier = ExpiryRiskTier.WILL_EXPIRE.value
                elif margin_days <= 14:
                    risk_tier = ExpiryRiskTier.TIGHT.value
                else:
                    risk_tier = ExpiryRiskTier.SAFE.value
            else:
                days_to_clear = None
                margin_days = None
                sellable = 0
                unsold = batch.quantity
                risk_tier = ExpiryRiskTier.NO_SALES.value

            waste_value = round(unsold * batch.purchase_price, 2)

            batch_risks.append(
                BatchExpiryRisk(
                    batch_id=batch.id,
                    batch_number=batch.batch_number,
                    medicine_id=medicine.id,
                    medicine_name=medicine.name,
                    category=medicine.category,
                    supplier_id=batch.supplier_id,
                    supplier_name=suppliers_by_id.get(batch.supplier_id) if batch.supplier_id else None,
                    quantity=batch.quantity,
                    purchase_price=batch.purchase_price,
                    expiry_date=batch.expiry_date.isoformat(),
                    days_until_expiry=days_until_expiry,
                    avg_daily_sales=avg_daily,
                    total_sold_window=total_sold,
                    window_days=window_days,
                    fefo_position=idx,
                    cumulative_qty_ahead=qty_ahead,
                    days_to_clear=days_to_clear,
                    margin_days=margin_days,
                    projected_sellable_qty=sellable,
                    projected_unsold_qty=unsold,
                    projected_waste_value=waste_value,
                    risk_tier=risk_tier,
                    action_hint=_action_hint(risk_tier, days_until_expiry, window_days),
                )
            )

    priority = {
        ExpiryRiskTier.WILL_EXPIRE.value: 0,
        ExpiryRiskTier.NO_SALES.value: 1,
        ExpiryRiskTier.TIGHT.value: 2,
        ExpiryRiskTier.SAFE.value: 3,
    }
    batch_risks.sort(
        key=lambda r: (
            priority.get(r.risk_tier, 99),
            -r.projected_waste_value,
            r.days_until_expiry,
        )
    )

    counts = {tier.value: 0 for tier in ExpiryRiskTier}
    value_by_tier = {tier.value: 0.0 for tier in ExpiryRiskTier}
    total_unsold_units = 0
    total_waste_value = 0.0
    total_active_value = 0.0

    for r in batch_risks:
        counts[r.risk_tier] += 1
        batch_val = round(r.quantity * r.purchase_price, 2)
        total_active_value += batch_val
        if r.risk_tier in (ExpiryRiskTier.WILL_EXPIRE.value, ExpiryRiskTier.NO_SALES.value):
            value_by_tier[r.risk_tier] += r.projected_waste_value
            # Any sellable portion of a WILL_EXPIRE batch counts as SAFE value
            if r.projected_sellable_qty > 0:
                value_by_tier[ExpiryRiskTier.SAFE.value] += round(
                    r.projected_sellable_qty * r.purchase_price, 2
                )
        else:
            value_by_tier[r.risk_tier] += batch_val

        total_unsold_units += r.projected_unsold_qty
        total_waste_value += r.projected_waste_value

    return {
        "window_days": window_days,
        "summary": {
            "total_batches": len(batch_risks),
            "will_expire": counts[ExpiryRiskTier.WILL_EXPIRE.value],
            "no_sales": counts[ExpiryRiskTier.NO_SALES.value],
            "tight": counts[ExpiryRiskTier.TIGHT.value],
            "safe": counts[ExpiryRiskTier.SAFE.value],
            "at_risk_batches": counts[ExpiryRiskTier.WILL_EXPIRE.value] + counts[ExpiryRiskTier.NO_SALES.value],
            "total_unsold_units_at_risk": total_unsold_units,
            "total_waste_value_at_risk": round(total_waste_value, 2),
            "total_active_value": round(total_active_value, 2),
            "value_breakdown": {
                "safe": round(value_by_tier[ExpiryRiskTier.SAFE.value], 2),
                "tight": round(value_by_tier[ExpiryRiskTier.TIGHT.value], 2),
                "will_expire": round(value_by_tier[ExpiryRiskTier.WILL_EXPIRE.value], 2),
                "no_sales": round(value_by_tier[ExpiryRiskTier.NO_SALES.value], 2),
            },
        },
        "batches": [asdict(r) for r in batch_risks],
    }
