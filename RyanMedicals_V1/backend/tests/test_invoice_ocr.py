import io
import json
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from dotenv import load_dotenv
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.main import app
from app.models import Batch, Medicine, StockMovement
from app.routers import invoice_ocr  # noqa: F401

backend_dir = Path(__file__).resolve().parents[2]
for env_path in (backend_dir / ".env", backend_dir.parent / ".env"):
    if env_path.exists():
        load_dotenv(env_path, override=True)


@pytest.fixture
def db_session():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)
    session = TestingSessionLocal()
    try:
        yield session
    finally:
        session.close()
        Base.metadata.drop_all(bind=engine)


@pytest.fixture
def api_client(db_session: Session):
    def _override_get_db():
        try:
            yield db_session
        finally:
            pass

    app.dependency_overrides[get_db] = _override_get_db
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


def _fake_gemini_response(payload: dict) -> MagicMock:
    resp = MagicMock()
    resp.text = json.dumps(payload)
    return resp


def _sample_png_bytes() -> bytes:
    return b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"


def test_extract_invoice_rejects_unsupported_file_type(api_client: TestClient):
    response = api_client.post(
        "/api/stock/extract-invoice",
        files={"file": ("notes.txt", b"hello", "text/plain")},
    )
    assert response.status_code == 400
    assert "Unsupported file type" in response.json()["detail"]


def test_extract_invoice_matches_catalog_and_keeps_new_expiry_none(
    api_client: TestClient, db_session: Session, monkeypatch
):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-123")
    monkeypatch.setenv("GEMINI_VISION_MODEL", "gemini-3.8-flash")

    med = Medicine(name="Dolo 650mg")
    db_session.add(med)
    db_session.commit()
    db_session.refresh(med)

    mock_payload = {
        "supplier_name": "Apex Pharma Distributors",
        "invoice_number": "INV-2026-089",
        "items": [
            {
                "raw_name": "Dolo 650mg Tablet",
                "batch_number": "BCH-NEW-01",
                "quantity": 50,
                "unit_cost": 24.5,
            },
            {
                "raw_name": "Unknown Syrup 100ml",
                "batch_number": None,
                "quantity": 10,
                "unit_cost": 80.0,
            },
        ],
    }

    mock_client_instance = MagicMock()
    mock_client_instance.models.generate_content.return_value = _fake_gemini_response(mock_payload)

    with patch("app.routers.invoice_ocr.genai.Client", return_value=mock_client_instance):
        res = api_client.post(
            "/api/stock/extract-invoice",
            files={"file": ("bill.png", io.BytesIO(_sample_png_bytes()), "image/png")},
        )

    assert res.status_code == 200
    data = res.json()
    assert data["invoice_number"] == "INV-2026-089"
    assert len(data["items"]) == 2

    first = data["items"][0]
    assert first["matched_medicine_id"] == med.id
    assert first["batch_number"] == "BCH-NEW-01"
    assert first["expiry_date"] is None

    second = data["items"][1]
    assert second["matched_medicine_id"] is None
    assert second["expiry_date"] is None


def test_extract_invoice_prefills_existing_batch_expiry(
    api_client: TestClient, db_session: Session, monkeypatch
):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-123")

    med = Medicine(name="Azithral 500")
    db_session.add(med)
    db_session.flush()

    known_expiry = date.today() + timedelta(days=240)
    batch = Batch(
        medicine_id=med.id,
        batch_number="AZ-500-A",
        expiry_date=known_expiry,
        quantity=20,
        purchase_price=95.0,
        mrp=115.0,
    )
    db_session.add(batch)
    db_session.commit()

    mock_payload = {
        "supplier_name": "Apex Pharma",
        "invoice_number": "INV-2026-090",
        "items": [
            {
                "raw_name": "Azithral 500",
                "batch_number": "AZ-500-A",
                "quantity": 15,
                "unit_cost": 95.0,
            }
        ],
    }

    mock_client_instance = MagicMock()
    mock_client_instance.models.generate_content.return_value = _fake_gemini_response(mock_payload)

    with patch("app.routers.invoice_ocr.genai.Client", return_value=mock_client_instance):
        res = api_client.post(
            "/api/stock/extract-invoice",
            files={"file": ("bill.png", io.BytesIO(_sample_png_bytes()), "image/png")},
        )

    assert res.status_code == 200
    item = res.json()["items"][0]
    assert item["existing_expiry_date"] == known_expiry.isoformat()
    assert item["expiry_date"] == known_expiry.isoformat()


def test_bulk_stock_in_atomic_commit_and_rejects_expired_date(
    api_client: TestClient, db_session: Session
):
    med = Medicine(name="Pan-D Capsule")
    db_session.add(med)
    db_session.commit()
    db_session.refresh(med)

    future_exp = (date.today() + timedelta(days=365)).isoformat()
    past_exp = (date.today() - timedelta(days=5)).isoformat()

    bad_res = api_client.post(
        "/api/stock/in-bulk",
        json={
            "invoice_number": "INV-BAD",
            "rows": [
                {
                    "medicine_id": med.id,
                    "batch_number": "PAND-EXP-1",
                    "expiry_date": past_exp,
                    "quantity": 10,
                    "unit_cost": 45.0,
                }
            ],
        },
    )
    assert bad_res.status_code == 400
    assert db_session.query(Batch).filter(Batch.batch_number == "PAND-EXP-1").count() == 0

    good_res = api_client.post(
        "/api/stock/in-bulk",
        json={
            "invoice_number": "INV-GOOD-01",
            "rows": [
                {
                    "medicine_id": med.id,
                    "batch_number": "PAND-OK-1",
                    "expiry_date": future_exp,
                    "quantity": 30,
                    "unit_cost": 45.0,
                }
            ],
        },
    )
    assert good_res.status_code == 200
    assert good_res.json()["posted_items"] == 1

    batch = db_session.query(Batch).filter(Batch.batch_number == "PAND-OK-1").first()
    assert batch is not None
    assert batch.quantity == 30
    assert batch.purchase_price == 45.0

    movement = (
        db_session.query(StockMovement)
        .filter(StockMovement.batch_id == batch.id, StockMovement.movement_type == "IN")
        .first()
    )
    assert movement is not None
    assert movement.quantity == 30