"""
Seed script — creates clean, realistic demo data across 8 medicines,
4 suppliers, 14 batches (including near-expiry, slow-moving, FEFO-queued,
low-stock, dead-stock, and already-expired batches), and 30 days of
historical stock movements.

Usage: cd backend && python -m app.seed [--force]
"""

import random
import sys
from datetime import date, datetime, timedelta, timezone

from .database import Base, SessionLocal, engine
from .models import Batch, Medicine, StockMovement, Supplier

Base.metadata.create_all(bind=engine)

db = SessionLocal()
force = "--force" in sys.argv

try:
    if force:
        db.query(StockMovement).delete()
        db.query(Batch).delete()
        db.query(Medicine).delete()
        db.query(Supplier).delete()
        db.commit()
        print("Cleared existing data for fresh seed.")

    if not db.query(Medicine).first() or force:
        # ── Suppliers ───────────────────────────────────────────────────
        suppliers = [
            Supplier(
                name="ABC Pharma Distributors",
                phone="9876543210",
                email="orders@abcpharma.in",
                lead_time_days=2,
            ),
            Supplier(
                name="MedLine Wholesale",
                phone="9876500001",
                email="support@medline.in",
                lead_time_days=4,
            ),
            Supplier(
                name="QuickMed Logistics",
                phone="9876500002",
                email="dispatch@quickmed.in",
                lead_time_days=1,
            ),
            Supplier(
                name="Apex Healthcare Supply",
                phone="9876500003",
                email="sales@apexhealth.in",
                lead_time_days=3,
            ),
        ]
        db.add_all(suppliers)
        db.flush()

        # ── 8 Distinct Medicines ────────────────────────────────────────
        # (name, generic, category, manufacturer, reorder_level, avg_daily_sales)
        medicine_specs = [
            ("Paracetamol 500mg", "Paracetamol", "Analgesic", "Cipla", 25, 8),
            ("Amoxicillin 500mg", "Amoxicillin", "Antibiotic", "Sun Pharma", 20, 3),
            ("Cetirizine 10mg", "Cetirizine", "Antihistamine", "Dr. Reddy's", 15, 1),
            ("Metformin 500mg", "Metformin", "Antidiabetic", "USV Ltd", 30, 9),
            ("Omeprazole 20mg", "Omeprazole", "Antacid", "Alkem Labs", 20, 2),
            ("Azithromycin 500mg", "Azithromycin", "Antibiotic", "Pfizer", 15, 3),
            ("Ibuprofen 400mg", "Ibuprofen", "Pain Relief", "Abbott", 20, 4),
            ("Vitamin D3 60K IU", "Cholecalciferol", "Supplement", "Mankind", 10, 0),
        ]

        medicines = [
            Medicine(
                name=name,
                generic_name=generic,
                category=cat,
                manufacturer=mfg,
                reorder_level=rl,
            )
            for name, generic, cat, mfg, rl, _ in medicine_specs
        ]
        db.add_all(medicines)
        db.flush()

        today = date.today()
        random.seed(42)

        # ── Batches ─────────────────────────────────────────────────────
        # Carefully sized so post-30d-sales stock showcases:
        # - Safe batches, Tight margin batches, Will-expire-unsold batches,
        #   No-sales dead stock, Low-stock alerts, Near-expiry alerts,
        #   and 1 already-expired batch (to verify FEFO ignores it).
        # (med_idx, sup_idx, batch_no, mfg_off, exp_off, initial_qty, price, mrp)
        batch_configs = [
            # 0. Paracetamol (sells ~8/day = ~240 over 30d) -> ~110 left, SAFE
            (0, 0, "PCM-A101", -180, 75, 290, 1.50, 2.50),
            (0, 0, "PCM-B205", -60, 320, 60, 1.60, 2.50),

            # 1. Amoxicillin (sells ~3/day = ~90 over 30d) -> ~14 left (LOW STOCK)
            (1, 1, "AMX-C301", -110, 180, 104, 5.20, 8.50),

            # 2. Cetirizine (sells ~1/day = ~30 over 30d) -> ~85 left expiring in 35d -> WILL_EXPIRE!
            (2, 1, "CTZ-E101", -200, 35, 115, 3.00, 5.00),

            # 3. Metformin (sells ~9/day = ~270 over 30d) -> ~210 left, SAFE
            (3, 3, "MET-G101", -90, 240, 330, 1.80, 3.20),
            (3, 2, "MET-H202", -30, 420, 150, 1.85, 3.20),

            # 4. Omeprazole (sells ~2/day = ~60 over 30d) ->
            #    OMP-I101 has ~40 left expiring in 28d (TIGHT)
            #    OMP-J202 has 90 expiring in 55d (queued behind I101 -> WILL_EXPIRE!)
            (4, 2, "OMP-I101", -150, 28, 100, 4.00, 7.00),
            (4, 2, "OMP-J202", -45, 55, 90, 4.10, 7.00),

            # 5. Azithromycin (sells ~3/day = ~90 over 30d) -> ~10 left (LOW STOCK) + 1 expired batch
            (5, 1, "AZT-EXP0", -400, -12, 15, 11.00, 17.00),
            (5, 1, "AZT-K101", -100, 160, 100, 12.00, 18.50),

            # 6. Ibuprofen (sells ~4/day = ~120 over 30d) -> ~125 left expiring in 40d -> TIGHT (~8d buffer)
            (6, 3, "IBU-M101", -120, 40, 245, 2.40, 4.00),

            # 7. Vitamin D3 (0 sales in 30d) -> 36 units -> NO_SALES (dead stock!)
            (7, 0, "VTD-L101", -80, 110, 36, 14.00, 24.00),
        ]

        batches = []
        for med_i, sup_i, bn, mfg_off, exp_off, qty, price, mrp in batch_configs:
            b = Batch(
                medicine_id=medicines[med_i].id,
                supplier_id=suppliers[sup_i].id,
                batch_number=bn,
                manufacturing_date=today + timedelta(days=mfg_off),
                expiry_date=today + timedelta(days=exp_off),
                quantity=qty,
                purchase_price=price,
                mrp=mrp,
            )
            batches.append(b)
        db.add_all(batches)
        db.flush()

        # Record initial stock-in movements for each batch 35 days ago.
        for b in batches:
            db.add(
                StockMovement(
                    batch_id=b.id,
                    movement_type="IN",
                    quantity=b.quantity,
                    timestamp=datetime.now(timezone.utc) - timedelta(days=35),
                    notes=f"Opening stock for {b.batch_number}",
                )
            )
        db.flush()

        # ── Historical stock-out movements (last 28 days) ───────────────
        medicine_batches = {}
        for b in batches:
            medicine_batches.setdefault(b.medicine_id, []).append(b)

        now_utc = datetime.now(timezone.utc)
        for day_offset in range(28, 0, -1):
            ts = (now_utc - timedelta(days=day_offset)).replace(
                hour=random.randint(9, 19), minute=random.randint(0, 59), second=0, microsecond=0
            )
            movement_date = ts.date()

            for med_idx, (_, _, _, _, _, avg_sales) in enumerate(medicine_specs):
                if avg_sales == 0:
                    continue

                spread = max(1, avg_sales // 2)
                daily = max(0, avg_sales + random.randint(-spread, spread))
                if daily == 0:
                    continue

                med_id = medicines[med_idx].id
                eligible = sorted(
                    [
                        b
                        for b in medicine_batches.get(med_id, [])
                        if b.quantity > 0 and b.expiry_date >= movement_date
                    ],
                    key=lambda b: (b.expiry_date, b.id),
                )

                remaining = daily
                for b in eligible:
                    if remaining <= 0:
                        break
                    used = min(b.quantity, remaining)
                    b.quantity -= used
                    remaining -= used

                    db.add(
                        StockMovement(
                            batch_id=b.id,
                            movement_type="OUT",
                            quantity=used,
                            timestamp=ts,
                            notes="Counter sale",
                        )
                    )

        db.commit()

        for m in medicines:
            usable = sum(
                b.quantity
                for b in m.batches
                if b.quantity > 0 and b.expiry_date >= today
            )
            print(f"  {m.name:24s}  usable: {usable}")

        print("\nSeed data created: 8 medicines, 4 suppliers, 12 batches, 28 days of sales.")
    else:
        print("Database already contains data; seed skipped.")
finally:
    db.close()
