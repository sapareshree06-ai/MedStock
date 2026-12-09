"""
Analytics API endpoints.

GET /api/analytics/expiry-risk — Sell-Through vs. Expiry Risk analysis per batch
"""

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from ..database import get_db
from ..services.expiry_risk import analyze_expiry_risk
from ..services.reorder import DEFAULT_WINDOW_DAYS

router = APIRouter(prefix="/api/analytics", tags=["Analytics"])


@router.get("/expiry-risk")
def expiry_risk(
    window_days: int = Query(
        DEFAULT_WINDOW_DAYS,
        ge=7,
        le=180,
        description="Sales lookback window in days",
    ),
    db: Session = Depends(get_db),
):
    return analyze_expiry_risk(db, window_days=window_days)
