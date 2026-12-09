"""
Tests for the Sell-Through vs. Expiry Risk Engine.
Run: cd backend && python -m pytest tests/test_expiry_risk.py -v
"""

from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import Batch, Medicine, StockMovement, Supplier
from app.services.expiry_risk import ExpiryRiskTier, analyze_expiry_risk


@pytest.fixture
def db():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Session = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    Base.metadata.create_all(bind=engine)
    session = Session()
    try:
        yield session
    finally:
        session.close()
        engine.dispose()


def _medicine(db, name="Test Med"):
    m = Medicine(name=name, category="Analgesic", reorder_level=10)
    db.add(m)
    db.flush()
    return m


def _batch(db, medicine, number, qty, expiry_days, price=10.0, supplier=None):
    b = Batch(
        medicine_id=medicine.id,
        supplier_id=supplier.id if supplier else None,
        batch_number=number,
        expiry_date=date.today() + timedelta(days=expiry_days),
        quantity=qty,
        purchase_price=price,
        mrp=price * 1.5,
    )
    db.add(b)
    db.flush()
    return b


def _sell(db, batch, qty, days_ago=1):
    db.add(
        StockMovement(
            batch_id=batch.id,
            movement_type="OUT",
            quantity=qty,
            timestamp=datetime.now(timezone.utc) - timedelta(days=days_ago),
            notes="test sale",
        )
    )
    db.flush()


def test_empty_database(db):
    res = analyze_expiry_risk(db, window_days=30)
    assert res["batches"] == []
    assert res["summary"]["total_batches"] == 0
    assert res["summary"]["total_waste_value_at_risk"] == 0.0


def test_will_expire_unsold_flags_waste_and_value(db):
    m = _medicine(db, "Slow Med")
    # 100 units expiring in 20 days; price = 10.0
    b = _batch(db, m, "SLOW-01", qty=100, expiry_days=20, price=10.0)
    # 60 units sold over 30-day window -> 2.0/day -> only 40 units can sell in 20 days
    _sell(db, b, 60, days_ago=5)
    db.commit()

    res = analyze_expiry_risk(db, window_days=30)
    assert len(res["batches"]) == 1
    item = res["batches"][0]
    assert item["risk_tier"] == ExpiryRiskTier.WILL_EXPIRE.value
    assert item["projected_sellable_qty"] == 40
    assert item["projected_unsold_qty"] == 60
    assert item["projected_waste_value"] == 600.0
    assert res["summary"]["will_expire"] == 1
    assert res["summary"]["total_waste_value_at_risk"] == 600.0


def test_safe_batch_clears_comfortably(db):
    m = _medicine(db, "Fast Med")
    b = _batch(db, m, "FAST-01", qty=30, expiry_days=120, price=5.0)
    # 90 units sold over 30 days -> 3.0/day -> clears in 10 days (110d buffer)
    _sell(db, b, 90, days_ago=2)
    db.commit()

    res = analyze_expiry_risk(db, window_days=30)
    item = res["batches"][0]
    assert item["risk_tier"] == ExpiryRiskTier.SAFE.value
    assert item["projected_unsold_qty"] == 0
    assert item["days_to_clear"] == 10.0
    assert item["margin_days"] == 110.0


def test_tight_margin_batch(db):
    m = _medicine(db, "Tight Med")
    b = _batch(db, m, "TIGHT-01", qty=20, expiry_days=25, price=5.0)
    # 30 sold in 30d -> 1.0/day -> clears in 20d, margin = 5d (<= 14d)
    _sell(db, b, 30, days_ago=3)
    db.commit()

    res = analyze_expiry_risk(db, window_days=30)
    item = res["batches"][0]
    assert item["risk_tier"] == ExpiryRiskTier.TIGHT.value
    assert item["projected_unsold_qty"] == 0
    assert item["margin_days"] == 5.0


def test_no_sales_marks_full_quantity_at_risk(db):
    sup = Supplier(name="Alpha Pharma", lead_time_days=3)
    db.add(sup)
    db.flush()
    m = _medicine(db, "Dead Stock")
    _batch(db, m, "DEAD-01", qty=25, expiry_days=200, price=8.0, supplier=sup)
    db.commit()

    res = analyze_expiry_risk(db, window_days=30)
    item = res["batches"][0]
    assert item["risk_tier"] == ExpiryRiskTier.NO_SALES.value
    assert item["projected_unsold_qty"] == 25
    assert item["projected_waste_value"] == 200.0
    assert item["supplier_name"] == "Alpha Pharma"


def test_fefo_queue_delays_second_batch(db):
    m = _medicine(db, "FEFO Queued Med")
    # Batch 1: 30 units expiring in 40 days
    b1 = _batch(db, m, "Q-FIRST", qty=30, expiry_days=40, price=10.0)
    # Batch 2: 30 units expiring in 45 days (must wait 30d behind Batch 1!)
    b2 = _batch(db, m, "Q-SECOND", qty=30, expiry_days=45, price=10.0)
    # Sales pace: 30 units in 30 days -> 1.0/day
    _sell(db, b1, 30, days_ago=4)
    db.commit()

    res = analyze_expiry_risk(db, window_days=30)
    by_num = {r["batch_number"]: r for r in res["batches"]}

    # Batch 1 clears in 30 days (< 40 days) -> SAFE/TIGHT (10d margin -> TIGHT)
    assert by_num["Q-FIRST"]["fefo_position"] == 1
    assert by_num["Q-FIRST"]["projected_unsold_qty"] == 0
    assert by_num["Q-FIRST"]["risk_tier"] == ExpiryRiskTier.TIGHT.value

    # Batch 2 only gets 45 - 30 = 15 days to sell -> 15 sellable, 15 expire unsold!
    assert by_num["Q-SECOND"]["fefo_position"] == 2
    assert by_num["Q-SECOND"]["projected_sellable_qty"] == 15
    assert by_num["Q-SECOND"]["projected_unsold_qty"] == 15
    assert by_num["Q-SECOND"]["risk_tier"] == ExpiryRiskTier.WILL_EXPIRE.value


def test_skips_expired_and_zero_qty_batches(db):
    m = _medicine(db, "Filtered Med")
    _batch(db, m, "EXP-OLD", qty=50, expiry_days=-2)
    _batch(db, m, "EMPTY-01", qty=0, expiry_days=60)
    _batch(db, m, "ACTIVE-01", qty=10, expiry_days=60)
    db.commit()

    res = analyze_expiry_risk(db, window_days=30)
    assert [b["batch_number"] for b in res["batches"]] == ["ACTIVE-01"]
