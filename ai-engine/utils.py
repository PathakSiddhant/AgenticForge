# Path: ai-engine/utils.py
import os
import random
import re
import secrets
from datetime import datetime, timedelta, timezone

import requests
from fpdf import FPDF
from twilio.http.http_client import TwilioHttpClient
from twilio.rest import Client

# Always the same folder main.py serves at /static, whatever directory uvicorn starts in.
STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
IST = timezone(timedelta(hours=5, minutes=30))
WHATSAPP_CHARACTER_LIMIT = 1500


def _latin1(value) -> str:
    """The built in PDF fonts only cover Latin-1; anything else would crash the slip."""
    return str(value).encode("latin-1", "replace").decode("latin-1")


def public_base_url() -> str | None:
    """The address Twilio can download files from. Render provides its own."""
    return (os.getenv("RENDER_EXTERNAL_URL") or os.getenv("BASE_URL") or "").rstrip("/") or None


def generate_appointment_pdf(patient_name, date, time, doctor, department, phone):
    """1000% Crash-Proof Professional PDF generation."""
    mrn = f"MF-{datetime.now(IST).year}-{random.randint(10000, 99999)}"

    # Strict A4 dimensions, no custom margins to avoid math bugs
    pdf = FPDF(orientation='P', unit='mm', format='A4')
    pdf.add_page()

    # 1. HEADER (Center Aligned)
    pdf.set_font("Helvetica", "B", 20)
    pdf.cell(190, 10, "MediForge Hospital", ln=True, align="C")

    pdf.set_font("Helvetica", "", 10)
    pdf.set_text_color(100, 100, 100)
    pdf.cell(190, 5, "Plot No. IS-2027-2031, Ramchandrapura, Rajasthan 302022", ln=True, align="C")
    pdf.cell(190, 5, "Helpdesk: +91 900 800 5000 | Email: support@fake-demo-mediforge.in", ln=True, align="C")

    pdf.ln(5)

    # 2. DIVIDER LINE
    pdf.set_draw_color(200, 200, 200)
    pdf.line(10, pdf.get_y(), 200, pdf.get_y())
    pdf.ln(10)

    # 3. TITLE
    pdf.set_text_color(0, 0, 0)
    pdf.set_font("Helvetica", "B", 14)
    pdf.cell(190, 10, "APPOINTMENT CONFIRMATION RECEIPT", ln=True, align="C")
    pdf.ln(5)

    # 4. GREETING
    pdf.set_font("Helvetica", "", 11)
    pdf.cell(190, 8, "Dear Valued Patient,", ln=True)
    pdf.multi_cell(190, 6, "Your appointment has been successfully scheduled. Please find your official booking details below. Kindly carry a digital or printed copy of this document to the reception on the day of your visit.")
    pdf.ln(8)

    # 5. PATIENT DETAILS (Premium Gray Background Block, NO TABLES)
    pdf.set_fill_color(245, 245, 245) # Light gray background

    details = [
        ("Patient Name:", _latin1(patient_name)),
        ("Patient ID (MRN):", str(mrn)),
        ("Date of Visit:", _latin1(date)),
        ("Reporting Time:", _latin1(time)),
        ("Consulting Doctor:", _latin1(doctor)),
        ("Department:", _latin1(department))
    ]

    # 50 + 140 = 190 (Exact width of A4 printable area)
    for label, value in details:
        pdf.set_font("Helvetica", "B", 11)
        pdf.cell(50, 10, f"  {label}", border=0, fill=True)
        pdf.set_font("Helvetica", "", 11)
        pdf.cell(140, 10, value, border=0, fill=True, ln=True)

    pdf.ln(12)

    # 6. INSTRUCTIONS (Safe text dashes instead of special bullet characters)
    pdf.set_font("Helvetica", "B", 12)
    pdf.cell(190, 8, "Pre-Visit Instructions & Guidelines:", ln=True)
    pdf.set_font("Helvetica", "", 10)

    # new_x="LMARGIN" keeps each bullet starting at the left edge.
    for line in (
        "- Please arrive at least 15 minutes before your scheduled time.",
        "- Bring a valid photo ID and any past medical records.",
        "- Fasting is only required if specific blood tests have been advised.",
        "- For cancellations, please notify us 24 hours in advance.",
    ):
        pdf.multi_cell(190, 6, line, new_x="LMARGIN", new_y="NEXT")

    pdf.ln(15)

    # 7. FOOTER
    pdf.set_font("Helvetica", "I", 9)
    pdf.set_text_color(150, 150, 150)
    pdf.cell(190, 5, "This is a system-generated document. No physical signature is required.", ln=True, align="C")

    # Save the file safely. The random part stops anyone guessing a slip from a phone number.
    os.makedirs(STATIC_DIR, exist_ok=True)
    clean_phone = "".join(filter(str.isdigit, str(phone)))
    filename = f"MF-Booking-{clean_phone}-{secrets.token_hex(4)}.pdf"
    pdf.output(os.path.join(STATIC_DIR, filename))

    return filename, mrn


# ==========================================
# 📲 WHATSAPP (TWILIO)
# ==========================================
def whatsapp_address(phone) -> str:
    """Turns any Indian mobile format into Twilio's whatsapp:+91XXXXXXXXXX."""
    text = str(phone).strip()
    if text.startswith("whatsapp:"):
        return text
    digits = re.sub(r"\D", "", text)
    if len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    if len(digits) == 10:
        digits = f"91{digits}"
    return f"whatsapp:+{digits}"


def _twilio():
    account_sid = os.getenv("TWILIO_ACCOUNT_SID")
    auth_token = os.getenv("TWILIO_AUTH_TOKEN")
    sender = os.getenv("TWILIO_WHATSAPP_NUMBER")
    if not all([account_sid, auth_token, sender]):
        return None, None
    return Client(account_sid, auth_token, http_client=TwilioHttpClient(timeout=10)), sender


def split_message(text: str, limit: int = WHATSAPP_CHARACTER_LIMIT) -> list[str]:
    """WhatsApp through Twilio rejects long bodies, so break on line or word ends."""
    parts, rest = [], text.strip()
    while len(rest) > limit:
        cut = max(rest.rfind("\n", 0, limit), rest.rfind(" ", 0, limit))
        cut = cut if cut > 0 else limit
        parts.append(rest[:cut].strip())
        rest = rest[cut:].strip()
    return parts + [rest] if rest else parts


def send_whatsapp_text(to: str, body: str) -> tuple[bool, str]:
    client, sender = _twilio()
    if not client:
        return False, "Twilio is not configured."
    try:
        for part in split_message(body):
            client.messages.create(from_=sender, body=part, to=whatsapp_address(to))
        return True, "sent"
    except Exception as error:
        print(f"❌ Twilio WhatsApp Sending Error: {error}")
        return False, str(error)


def _twilio_can_download(url: str) -> bool:
    """A message with an unreachable attachment fails completely, so check first."""
    if os.getenv("RENDER_EXTERNAL_URL"):
        return True  # served by this very process on a public address
    if re.match(r"https?://(localhost|127\.|0\.0\.0\.0)", url):
        return False
    try:
        with requests.get(url, timeout=6, stream=True, headers={"ngrok-skip-browser-warning": "1"}) as response:
            return response.ok and "pdf" in response.headers.get("content-type", "")
    except requests.RequestException:
        return False


def send_formatted_whatsapp_ticket(patient_name, date, time, doctor, department, phone, pdf_filename):
    """Sends a beautifully formatted WhatsApp message with the attached PDF link.
    Returns (sent, detail)."""
    client, sender = _twilio()
    if not client:
        print("❌ Missing Twilio variables in .env.")
        return False, "Twilio is not configured."

    base_url = public_base_url()
    pdf_url = f"{base_url}/static/{pdf_filename}" if base_url and pdf_filename else None
    attach = bool(pdf_url) and _twilio_can_download(pdf_url)
    attachment_line = (
        "📎 _Please download your official Appointment Confirmation PDF attached below._\n\n"
        if attach else ""
    )

    message_body = (
        "🏥 *MediForge Clinic & Hospital*\n"
        "━━━━━━━━━━━━━━━━━━━━\n\n"
        f"Dear *{patient_name}*,\n"
        "Your appointment has been successfully confirmed! ✅\n\n"
        f"📅 *Date:* {date}\n"
        f"⏰ *Time:* {time}\n"
        f"👨‍⚕️ *Doctor:* {doctor}\n"
        f"🩺 *Dept:* {department}\n\n"
        f"{attachment_line}"
        "Reply *'Hi'* if you need any further assistance.\n"
        "Get well soon! 💙"
    )

    try:
        extra = {"media_url": [pdf_url]} if attach else {}
        message = client.messages.create(from_=sender, body=message_body, to=whatsapp_address(phone), **extra)
        print(f"✅ WhatsApp Official Ticket sent! SID: {message.sid} (PDF attached: {attach})")
        return True, "sent" if attach else "sent without the PDF because its public address is unreachable"
    except Exception as e:
        print(f"❌ Twilio WhatsApp Sending Error: {e}")
        return False, str(e)
