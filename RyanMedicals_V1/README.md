# Ryan Medicals — MedStock IQ

A batch-aware pharmacy inventory management system with **FEFO** (First Expiry, First Out) stock issuance, **Intelligent Reorder Recommendations**, **Sell-Through vs. Expiry Risk** analytics, and an interactive glassmorphism frontend.

## Capabilities

### Core Inventory & FEFO
- Medicine master data & supplier records (with `lead_time_days`)
- Batch-level inventory tracking (unique batch numbers per medicine, manufacturing/expiry dates, purchase price, MRP)
- Stock IN / OUT with atomic transactions and full audit logging (`StockMovement`)
- **FEFO** (First Expiry, First Out) stock issuance & dry-run preview (`/api/stock/fefo-preview`) — automatically skips expired batches
- Low-stock detection & near-expiry alerts (90-day window)

### MedStock IQ & Analytics
- **Intelligent Reorder Recommendations** (`/api/reorder/recommendations`, `/api/reorder/summary`):
  - Calculates daily sales velocity over configurable lookback windows
  - Factors in usable stock, supplier delivery lead time, and safety buffer
  - Estimates stockout date, urgency tier (`CRITICAL`, `REORDER_NOW`, `ADEQUATE`, `OVERSTOCKED`, `NO_SALES`), reorder quantity, and estimated purchase cost
- **Sell-Through vs. Expiry Risk Engine** (`/api/analytics/expiry-risk`):
  - Compares each active batch's remaining shelf life against its actual sales pace in FEFO order
  - Flags batches likely to expire unsold (`WILL_EXPIRE`, `NO_SALES`, `TIGHT`, `SAFE`) with projected unsold units, potential loss (`₹`), and recommended actions
- **Stock Ledger & Movement Insights**:
  - Chronological IN/OUT ledger with animated switch to daily movement trend charts and summary metrics
- **Database Support**:
  - Works out of the box with SQLite (`ryan_medicals.db`); supports PostgreSQL via `DATABASE_URL`

## Project Structure

```text
RyanMedicals_V1/
├── backend/
│   ├── app/
│   │   ├── main.py                # FastAPI app, migrations, static frontend mount
│   │   ├── database.py            # SQLAlchemy engine & session setup
│   │   ├── models.py              # Medicine, Supplier, Batch, StockMovement
│   │   ├── schemas.py             # Pydantic validation schemas
│   │   ├── seed.py                # Demo data (8 medicines, 4 suppliers, 12 batches, 28d sales)
│   │   ├── routers/
│   │   │   ├── dashboard.py       # /api/dashboard/summary
│   │   │   ├── medicines.py       # /api/medicines, /api/suppliers, /api/batches, /api/alerts/*
│   │   │   ├── stock.py           # /api/stock/fefo-preview, /in, /out, /movements
│   │   │   ├── reorder.py         # /api/reorder/recommendations, /summary
│   │   │   └── analytics.py       # /api/analytics/expiry-risk
│   │   └── services/
│   │       ├── reorder.py         # Sales velocity & reorder recommendation engine
│   │       └── expiry_risk.py     # Sell-through vs. expiry risk engine
│   ├── tests/
│   │   ├── test_fefo.py
│   │   ├── test_reorder.py
│   │   └── test_expiry_risk.py
│   ├── requirements.txt
│   └── .env.example
└── frontend/
    ├── index.html                 # Single-page app (Overview, Counter, Shelves, Ledger)
    ├── style.css                  # Glassmorphic theme & 3D section transitions
    ├── app.js                     # Workspace sync, FEFO counter, Shelves switcher, charts
    └── spirit.js                  # Interactive Rod of Asclepius cursor serpent
```

## Run

### 1. Backend & Demo Seed
```bash
cd backend
python -m venv venv

# Windows:
venv\Scripts\activate

pip install -r requirements.txt
python -m app.seed --force
uvicorn app.main:app --reload
```

* **App:** http://127.0.0.1:8000
* **API health check:** http://127.0.0.1:8000/api/health
* **Swagger docs:** http://127.0.0.1:8000/docs

The backend serves the frontend directly on port 8000. For frontend-only development, `python -m http.server 5500 --directory frontend` also works and connects to `http://127.0.0.1:8000`.

### 2. Run Tests
```bash
cd backend
python -m pytest -v
```

## PostgreSQL

Set `DATABASE_URL` in `backend/.env`:
```env
DATABASE_URL=postgresql+psycopg://postgres:password@localhost:5432/ryan_medicals
```
If `DATABASE_URL` is absent, the project uses SQLite (`sqlite:///./ryan_medicals.db`).

## FEFO Example

If Paracetamol has:
- **Batch A:** 40 units, expires earlier
- **Batch B:** 100 units, expires later

A stock-out of 60 automatically consumes **40 from Batch A** and **20 from Batch B**. Expired batches are never selected.
