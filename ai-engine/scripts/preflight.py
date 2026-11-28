# Path: ai-engine/scripts/preflight.py
"""Checks everything MediForge needs, a few minutes before a demo.

    python scripts/preflight.py          local settings, database, AI, WhatsApp, voice
    python scripts/preflight.py --live   also wakes and tests the deployed backend

Nothing is booked, sent or changed. It uses one or two AI requests.
"""
import os
import sys
import time
import uuid
import warnings
from datetime import datetime, timedelta, timezone
from pathlib import Path

warnings.filterwarnings("ignore")
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)

ENGINE = Path(__file__).resolve().parent.parent
sys.path.append(str(ENGINE))

import requests  # noqa: E402
from dotenv import dotenv_values, load_dotenv  # noqa: E402

load_dotenv(ENGINE / ".env")
LIVE_API = "https://agenticforge.onrender.com"
IST = timezone(timedelta(hours=5, minutes=30))
failures = []


def report(level: str, name: str, detail: str):
    print(f"[{level:^4}] {name:<34} {detail}")
    if level == "FAIL":
        failures.append(name)


def check_settings() -> dict:
    web = dotenv_values(ENGINE.parent / "web-app" / ".env.local")
    for key in ("GEMINI_API_KEY", "DATABASE_URL"):
        report("OK" if os.getenv(key) else "FAIL", key, "set" if os.getenv(key) else "missing in ai-engine/.env")
    for key in ("NEXT_PUBLIC_API_URL", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY"):
        report("OK" if web.get(key) else "FAIL", key, "set" if web.get(key) else "missing in web-app/.env.local")
    return web


def check_database():
    from db import get_db_connection

    conn = get_db_connection()
    if not conn:
        return report("FAIL", "Database", "cannot connect. Check DATABASE_URL and that the Neon project is active.")
    try:
        cur = conn.cursor()
        cur.execute("SELECT COUNT(*) AS c FROM doctors")
        doctors = cur.fetchone()["c"]
        today = datetime.now(IST).date()
        cur.execute("SELECT COUNT(*) AS c FROM appointments WHERE appointment_date >= %s", (today,))
        upcoming = cur.fetchone()["c"]
        report("OK" if doctors else "FAIL", "Database", f"connected, {doctors} doctors")
        if upcoming:
            report("OK", "Calendar", f"{upcoming} appointments from today onwards")
        else:
            report("WARN", "Calendar", "empty from today. Run: python scripts/seed_mediforge_demo.py --apply")
    finally:
        conn.close()


def check_ai():
    import llm

    started = time.time()
    try:
        _, model = llm.generate("Reply with the single word OK")
        report("OK", "Gemini AI", f"{model} answered in {time.time() - started:.1f}s")
    except Exception as error:
        report("FAIL", "Gemini AI", str(error)[:150])


def check_whatsapp():
    sid, token = os.getenv("TWILIO_ACCOUNT_SID"), os.getenv("TWILIO_AUTH_TOKEN")
    if not sid or not token:
        return report("WARN", "WhatsApp", "Twilio is not configured")
    base = f"https://api.twilio.com/2010-04-01/Accounts/{sid}"
    try:
        account = requests.get(f"{base}.json", auth=(sid, token), timeout=20)
        if not account.ok:
            return report("FAIL", "WhatsApp", f"Twilio rejected the keys (HTTP {account.status_code})")
        balance = requests.get(f"{base}/Balance.json", auth=(sid, token), timeout=20).json()
        status = account.json().get("status")
        report("OK" if status == "active" else "FAIL", "WhatsApp",
               f"Twilio {status}, balance {balance.get('balance')} {balance.get('currency')}. "
               "Send the join code from your phone today.")
    except requests.RequestException as error:
        report("WARN", "WhatsApp", f"could not reach Twilio: {type(error).__name__}")


def check_voice(web: dict):
    public_key = web.get("NEXT_PUBLIC_VAPI_PUBLIC_KEY")
    if not public_key or not web.get("NEXT_PUBLIC_VAPI_ASSISTANT_ID"):
        return report("WARN", "Voice", "Vapi is not fully configured, so the page uses free browser voice (Chrome or Edge).")
    try:
        # A random assistant id can never start a call; it only reveals key and wallet problems.
        answer = requests.post("https://api.vapi.ai/call/web", timeout=20,
                               headers={"Authorization": f"Bearer {public_key}"},
                               json={"assistantId": str(uuid.uuid4())})
        if "Wallet Balance" in answer.text or answer.status_code in (401, 403):
            report("WARN", "Voice", "Vapi has no credit or the key is invalid. Free browser voice will be used.")
        else:
            report("OK", "Voice", "Vapi key accepted")
    except requests.RequestException as error:
        report("WARN", "Voice", f"could not reach Vapi: {type(error).__name__}")


def check_live():
    print(f"\nWaking {LIVE_API} (a sleeping server can take 90 seconds)...")
    started = time.time()
    try:
        root = requests.get(f"{LIVE_API}/", timeout=150)
        report("OK" if root.ok else "FAIL", "Deployed server", f"HTTP {root.status_code} after {time.time() - started:.0f}s")
        reply = requests.post(f"{LIVE_API}/api/mediforge/chat", timeout=120,
                              json={"message": "Hello", "session_id": f"preflight-{uuid.uuid4()}"})
        ok = reply.ok and reply.json().get("ok", True)
        report("OK" if ok else "FAIL", "Deployed chat",
               f"HTTP {reply.status_code}: {reply.text[:110]}")
    except (requests.RequestException, ValueError) as error:
        report("FAIL", "Deployed server", f"{type(error).__name__}: {str(error)[:110]}")


if __name__ == "__main__":
    print(f"MediForge pre-demo check, {datetime.now(IST):%d %b %Y, %I:%M %p} IST\n")
    web_settings = check_settings()
    check_database()
    check_ai()
    check_whatsapp()
    check_voice(web_settings)
    if "--live" in sys.argv:
        check_live()
    print("\nAll essential checks passed." if not failures else f"\nFix these first: {', '.join(failures)}")
    sys.exit(1 if failures else 0)
