# Path: ai-engine/scripts/seed_mediforge_demo.py
"""Fills the MediForge calendar with sample appointments for today and the next
six days, so the dashboard is not empty during a demo.

    python scripts/seed_mediforge_demo.py            shows what would change
    python scripts/seed_mediforge_demo.py --apply    writes the sample appointments
    python scripts/seed_mediforge_demo.py --clear    removes them again

Only rows carrying the [demo] tag are ever removed. Real bookings are left alone.
Sample phone numbers start with 55555, which is not an Indian mobile range, and
nothing is sent to anyone.
"""
import os
import random
import sys
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from db import get_db_connection  # noqa: E402

IST = timezone(timedelta(hours=5, minutes=30))
TAG = "[demo]"
DAYS = 7
PER_DAY = 8
SLOTS = [(h, m) for h in range(9, 17) for m in (0, 30)]
NAMES = [
    "Aarav Sharma", "Ananya Iyer", "Vikram Singh", "Meera Nair", "Rohan Gupta", "Pooja Verma",
    "Kabir Khanna", "Neha Patel", "Aditya Rao", "Sara Thomas", "Ishaan Mehta", "Diya Kapoor",
    "Farhan Ali", "Priya Menon", "Arjun Das", "Kavya Reddy", "Manish Joshi", "Ritika Sen",
]
REASONS = {
    "Cardiology": ["Blood pressure follow up", "Chest discomfort review", "ECG review"],
    "Dermatology": ["Skin rash", "Hair fall consultation", "Acne follow up"],
    "Neurology": ["Recurring headache", "Migraine review", "Numbness in hand"],
    "General Physician": ["Fever and cold", "Annual check up", "Cough for a week"],
    "Orthopedics": ["Knee pain", "Lower back pain", "Fracture follow up"],
    "Pediatrics": ["Vaccination visit", "Child fever", "Growth check up"],
}


def main(apply: bool, clear: bool) -> int:
    host = urlparse(os.getenv("DATABASE_URL", "")).hostname
    conn = get_db_connection()
    if not conn:
        print("Could not connect to the database. Check DATABASE_URL in ai-engine/.env.")
        return 1
    try:
        cur = conn.cursor()
        cur.execute("SELECT COUNT(*) AS c FROM appointments WHERE notes LIKE %s", (f"%{TAG}",))
        existing = cur.fetchone()["c"]
        print(f"Database: {host}\nSample appointments currently stored: {existing}")

        cur.execute("DELETE FROM appointments WHERE notes LIKE %s", (f"%{TAG}",))
        if clear:
            conn.commit()
            print(f"Removed {existing} sample appointments.")
            return 0

        cur.execute("SELECT id, specialty FROM doctors ORDER BY id")
        doctors = cur.fetchall()
        if not doctors:
            print("There are no doctors in this database, so nothing can be booked.")
            return 1

        now = datetime.now(IST).replace(tzinfo=None)
        today = now.replace(hour=0, minute=0, second=0, microsecond=0)
        added = 0
        for offset in range(DAYS):
            day = today + timedelta(days=offset)
            picker = random.Random(day.toordinal())  # same day, same sample data
            # One patient per doctor and time, which always leaves room for live bookings.
            cur.execute(
                "SELECT doctor_id, appointment_date FROM appointments "
                "WHERE appointment_date >= %s AND appointment_date < %s",
                (day, day + timedelta(days=1)),
            )
            taken = {(r["doctor_id"], r["appointment_date"]) for r in cur.fetchall()}
            for hour, minute in picker.sample(SLOTS, PER_DAY):
                when = day.replace(hour=hour, minute=minute)
                doctor = picker.choice(doctors)
                if (doctor["id"], when) in taken:
                    continue
                if when < now:
                    status = "Completed"
                else:
                    status = picker.choice(["Scheduled", "Scheduled", "Confirmed"])
                reason = picker.choice(REASONS.get(doctor["specialty"], ["Consultation"]))
                cur.execute(
                    "INSERT INTO appointments (patient_name, patient_phone, doctor_id, appointment_date, status, notes) "
                    "VALUES (%s, %s, %s, %s, %s, %s)",
                    (picker.choice(NAMES), f"55555{picker.randrange(100000):05d}", doctor["id"], when,
                     status, f"{reason} {TAG}"),
                )
                added += 1

        if apply:
            conn.commit()
            print(f"Wrote {added} sample appointments from {today.date()} to {(today + timedelta(days=DAYS - 1)).date()}.")
        else:
            conn.rollback()
            print(f"Dry run: --apply would write {added} sample appointments. Nothing was changed.")
        return 0
    except Exception as error:
        conn.rollback()
        print(f"Failed, nothing was changed: {error}")
        return 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main(apply="--apply" in sys.argv, clear="--clear" in sys.argv))
