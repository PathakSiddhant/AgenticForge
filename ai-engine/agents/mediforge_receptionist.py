# Path: ai-engine/agents/mediforge_receptionist.py
"""MediForge AI receptionist: the booking tools and the Gemini tool calling loop.

All three channels share the same tools. Web chat, browser voice and WhatsApp go
through MediForgeReceptionist.chat(); the Vapi voice webhook calls run_tool().

The tool loop is driven here instead of by the SDK so that a failed model call
can be retried (on another model if needed) without running a tool twice, and so
that a booking which already happened is always reported to the patient.
"""
import re
import threading
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from time import monotonic

from google.genai import types

import activity
import llm
from db import get_db_connection
from utils import generate_appointment_pdf, send_formatted_whatsapp_ticket

IST = timezone(timedelta(hours=5, minutes=30))

SLOTS = [
    "09:00 AM", "09:30 AM", "10:00 AM", "10:30 AM", "11:00 AM", "11:30 AM",
    "12:00 PM", "12:30 PM", "01:00 PM", "01:30 PM", "02:00 PM", "02:30 PM",
    "03:00 PM", "03:30 PM", "04:00 PM", "04:30 PM",
]
SLOT_TIMES = [datetime.strptime(slot, "%I:%M %p").time() for slot in SLOTS]

MAX_PATIENTS_PER_SLOT = 2          # per doctor
SAME_DAY_BUFFER = timedelta(minutes=30)
SAME_DAY_CLOSES_AT = 16            # 4 PM IST
BOOKING_HORIZON_DAYS = 90
MAX_TOOL_ROUNDS = 6
MAX_HISTORY = 40

SPECIALTY_KEYWORDS = {
    "Cardiology": (r"cardi", r"heart", r"dil\b"),
    "Dermatology": (r"derma", r"skin", r"hair", r"acne", r"rash"),
    "Neurology": (r"neuro", r"brain", r"head ?ache", r"migraine", r"nerve", r"sar ?dard"),
    "General Physician": (r"general", r"physician", r"fever", r"cold\b", r"cough", r"bukhar", r"gp\b"),
    "Orthopedics": (r"ortho", r"bone", r"joint", r"fracture", r"knee", r"back ?pain"),
    "Pediatrics": (r"pa?ediatric", r"child", r"baby", r"kids?\b", r"bach+[ae]"),
}


# ==========================================
# PARSING HELPERS
# ==========================================
def now_ist() -> datetime:
    """Current wall clock time in India. The database stores IST wall clock times."""
    return datetime.now(IST).replace(tzinfo=None)


def parse_date(value: str) -> date | None:
    value = str(value or "").strip()
    for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%d-%m-%Y", "%d/%m/%Y"):
        try:
            return datetime.strptime(value, fmt).date()
        except ValueError:
            continue
    return None


def parse_time(value: str) -> time | None:
    text = re.sub(r"(?<=\d)\.(?=\d)", ":", str(value or "").strip().upper())  # "11.30"
    text = re.sub(r"\s+", " ", text.replace(".", ""))                          # "A.M."
    for fmt in ("%I:%M %p", "%I:%M%p", "%I %p", "%I%p"):
        try:
            return datetime.strptime(text, fmt).time()
        except ValueError:
            continue
    for fmt in ("%H:%M:%S", "%H:%M", "%H"):
        try:
            parsed = datetime.strptime(text, fmt).time()
        except ValueError:
            continue
        # "4:30" with no AM or PM means the afternoon: the clinic is shut at 4:30 AM.
        return parsed.replace(hour=parsed.hour + 12) if 1 <= parsed.hour <= 5 else parsed
    return None


def normalize_phone(value: str) -> str | None:
    """Indian mobile numbers become 10 digits; longer international ones are kept."""
    digits = re.sub(r"\D", "", str(value or ""))
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    return digits if 10 <= len(digits) <= 15 else None


def resolve_specialty(text: str, available: list[str]) -> str | None:
    wanted = str(text or "").strip().lower()
    if not wanted:
        return None
    for name in available:
        if wanted == name.lower():
            return name
    for name in available:
        if wanted in name.lower() or name.lower() in wanted:
            return name
    for name, patterns in SPECIALTY_KEYWORDS.items():
        if name in available and any(re.search(r"\b" + p, wanted) for p in patterns):
            return name
    return None


def _clock(value: time) -> str:
    return value.strftime("%I:%M %p")


def _pretty_day(value: date) -> str:
    return f"{value:%A}, {value.day} {value:%B %Y}"


# ==========================================
# DATABASE HELPERS
# ==========================================
class ToolProblem(Exception):
    """A request the tools must refuse. The text tells the model what to do next."""


@contextmanager
def _database():
    conn = get_db_connection()
    if conn is None:
        raise ToolProblem("FAILED: The appointment database is unreachable. Apologise and ask the patient to try again shortly.")
    try:
        yield conn.cursor()
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _specialty_or_problem(cur, text: str) -> str:
    cur.execute("SELECT DISTINCT specialty FROM doctors ORDER BY specialty")
    available = [row["specialty"] for row in cur.fetchall()]
    specialty = resolve_specialty(text, available)
    if not specialty:
        raise ToolProblem(f"FAILED: No department matches '{text}'. Available departments: {', '.join(available)}.")
    return specialty


def _day_or_problem(value: str) -> date:
    day = parse_date(value)
    today = now_ist().date()
    if not day:
        raise ToolProblem(f"FAILED: '{value}' is not a valid date. Use YYYY-MM-DD.")
    if day < today:
        raise ToolProblem(f"FAILED: {day} is in the past. Today is {today} ({today:%A}). Ask for an upcoming date.")
    if day > today + timedelta(days=BOOKING_HORIZON_DAYS):
        raise ToolProblem(f"FAILED: Bookings open only for the next {BOOKING_HORIZON_DAYS} days.")
    return day


def _slot_or_problem(date_text: str, time_text: str) -> datetime:
    day = _day_or_problem(date_text)
    slot = parse_time(time_text)
    if slot not in SLOT_TIMES:
        raise ToolProblem("FAILED: Invalid time. Slots run every 30 minutes from 09:00 AM to 04:30 PM.")
    when = datetime.combine(day, slot)
    if when <= now_ist() + SAME_DAY_BUFFER:
        raise ToolProblem(f"FAILED: {_clock(slot)} on {day} has passed or starts within 30 minutes. Offer a later slot or another day.")
    return when


def _slot_load(cur, specialty: str, day: date) -> tuple[list, dict]:
    """Doctors of a department and how many patients each already has per time on a day."""
    cur.execute("SELECT id, name FROM doctors WHERE specialty = %s ORDER BY id", (specialty,))
    doctors = cur.fetchall()
    cur.execute(
        """
        SELECT a.doctor_id, a.appointment_date, COUNT(*) AS booked
        FROM appointments a JOIN doctors d ON d.id = a.doctor_id
        WHERE d.specialty = %s AND a.appointment_date >= %s AND a.appointment_date < %s
          AND COALESCE(a.status, '') <> 'Cancelled'
        GROUP BY a.doctor_id, a.appointment_date
        """,
        (specialty, day, day + timedelta(days=1)),
    )
    load = {(row["doctor_id"], row["appointment_date"].time()): row["booked"] for row in cur.fetchall()}
    return doctors, load


def _open_slots(cur, specialty: str, day: date) -> list[str]:
    doctors, load = _slot_load(cur, specialty, day)
    earliest = now_ist() + SAME_DAY_BUFFER
    return [
        _clock(slot)
        for slot in SLOT_TIMES
        if datetime.combine(day, slot) > earliest
        and any(load.get((doc["id"], slot), 0) < MAX_PATIENTS_PER_SLOT for doc in doctors)
    ]


def _pick_doctor(cur, specialty: str, when: datetime, preferred: str = "") -> dict:
    """The preferred doctor if free, otherwise the least busy one. Locks the slot
    until commit so two bookings arriving together cannot overfill it."""
    cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"{specialty}|{when.isoformat()}",))
    doctors, load = _slot_load(cur, specialty, when.date())
    free = [d for d in doctors if load.get((d["id"], when.time()), 0) < MAX_PATIENTS_PER_SLOT]
    if not free:
        others = _open_slots(cur, specialty, when.date())
        hint = f"Open times that day: {', '.join(others)}." if others else "That day is full, offer another day."
        raise ToolProblem(f"FAILED: Every {specialty} doctor is full at {_clock(when.time())} on {when.date()}. {hint}")
    wanted = re.sub(r"[^a-z]", "", str(preferred or "").lower().removeprefix("dr"))
    if wanted:
        for doctor in free:
            if wanted in re.sub(r"[^a-z]", "", doctor["name"].lower()):
                return doctor
    return min(free, key=lambda d: (load.get((d["id"], when.time()), 0), d["id"]))


def _appointments_for(cur, phone: str, upcoming: bool = True) -> list:
    today = datetime.combine(now_ist().date(), time.min)
    comparison, order = (">=", "ASC") if upcoming else ("<", "DESC")
    cur.execute(
        f"""
        SELECT a.id, a.patient_name, a.appointment_date, a.doctor_id, d.name AS doctor, d.specialty
        FROM appointments a JOIN doctors d ON d.id = a.doctor_id
        WHERE RIGHT(regexp_replace(a.patient_phone, '[^0-9]', '', 'g'), 10) = %s
          AND COALESCE(a.status, '') NOT IN ('Cancelled', 'Completed')
          AND a.appointment_date {comparison} %s
        ORDER BY a.appointment_date {order} LIMIT 5
        """,
        (phone[-10:], today),
    )
    return cur.fetchall()


def _describe(row: dict) -> str:
    when = row["appointment_date"]
    return (f"{row['patient_name']} with {row['doctor']} ({row['specialty']}) on "
            f"{when.date()} ({when:%A}) at {_clock(when.time())}")


def _phone_or_problem(value: str) -> str:
    phone = normalize_phone(value)
    if not phone:
        raise ToolProblem(f"FAILED: '{value}' is not a valid phone number. Ask for the 10 digit mobile number.")
    return phone


def _one_upcoming(cur, phone: str, on_date: str, pick_soonest: bool) -> dict:
    rows = _appointments_for(cur, phone)
    if not rows:
        raise ToolProblem("FAILED: No upcoming appointment found for this phone number.")
    if on_date:
        day = parse_date(on_date)
        matching = [r for r in rows if r["appointment_date"].date() == day]
        if not matching:
            raise ToolProblem(f"FAILED: Nothing on {on_date}. Upcoming: " + "; ".join(map(_describe, rows)))
        rows = matching
    if len(rows) > 1 and not pick_soonest and not on_date:
        raise ToolProblem("FAILED: Several upcoming appointments. Ask which date is meant: " + "; ".join(map(_describe, rows)))
    return rows[0]


# ==========================================
# TOOLS
# ==========================================
@dataclass
class ToolResult:
    message: str                  # read by the model (or spoken by Vapi)
    booking: dict | None = None   # set only when the appointment book changed
    detail: str = ""              # one line for the dashboard, without phone numbers
    ok: bool = True


# What each tool is called on the dashboard: (kind, done, not done)
TOOL_LABELS = {
    "check_availability": ("check", "Checked open slots", "Could not check slots"),
    "book_appointment": ("book", "Booked an appointment", "Did not book"),
    "lookup_appointment": ("lookup", "Looked up a patient", "Could not look up"),
    "cancel_appointment": ("cancel", "Cancelled an appointment", "Did not cancel"),
    "reschedule_appointment": ("reschedule", "Moved an appointment", "Did not move"),
}


def _short_day(value: date) -> str:
    return activity.short_day(value)


def _reason(problem: str) -> str:
    """The first sentence of a refusal, without the instructions meant for the model."""
    text = problem.removeprefix("FAILED:").strip()
    return re.split(r"(?<=[.?!])\s", text)[0]


def _deliver_ticket(patient: str, phone: str, doctor: str, department: str, when: datetime) -> tuple[str | None, bool, str]:
    """Creates the PDF slip and sends it on WhatsApp. Neither step can undo a booking."""
    day, clock = when.date().isoformat(), _clock(when.time())
    try:
        filename, _ = generate_appointment_pdf(
            patient_name=patient, date=day, time=clock, doctor=doctor, department=department, phone=phone
        )
    except Exception as error:
        print(f"[MediForge] PDF generation failed: {error}")
        filename = None
    try:
        sent, detail = send_formatted_whatsapp_ticket(
            patient_name=patient, date=day, time=clock, doctor=doctor,
            department=department, phone=phone, pdf_filename=filename,
        )
    except Exception as error:
        sent, detail = False, str(error)
    if not sent:
        print(f"[MediForge] WhatsApp ticket not sent: {detail}")
    return (f"/static/{filename}" if filename else None), sent, detail


def _booking_result(action: str, appointment_id: int, patient: str, phone: str,
                    doctor: str, department: str, when: datetime, verb: str) -> ToolResult:
    slip_url, sent, _ = _deliver_ticket(patient, phone, doctor, department, when)
    notice = (
        "A WhatsApp ticket with the PDF details has been sent to the patient's number."
        if sent else
        "The WhatsApp message could NOT be sent. Do not say it was sent; say the booking is confirmed "
        "and that the front desk or the website chat can provide the PDF slip."
    )
    return ToolResult(
        message=(f"SUCCESS: Appointment {verb} for {patient} with {doctor} ({department}) on "
                 f"{_pretty_day(when.date())} at {_clock(when.time())}. {notice}"),
        detail=f"{activity.short_name(patient)} with {doctor}, {_short_day(when.date())} {_clock(when.time())}",
        booking={
            "action": action, "id": appointment_id, "patient": patient, "doctor": doctor,
            "department": department, "date": when.date().isoformat(), "time": _clock(when.time()),
            "slip_url": slip_url, "whatsapp_sent": sent,
        },
    )


def check_availability(specialty_category: str = "", target_date: str = "") -> ToolResult:
    print(f"[AI TOOL] check_availability {specialty_category} on {target_date}")
    day = _day_or_problem(target_date)
    with _database() as cur:
        specialty = _specialty_or_problem(cur, specialty_category)
        slots = _open_slots(cur, specialty, day)
        cur.execute("SELECT name FROM doctors WHERE specialty = %s ORDER BY id", (specialty,))
        doctors = ", ".join(row["name"] for row in cur.fetchall())
    if not slots:
        now = now_ist()
        if day == now.date() and now.hour >= SAME_DAY_CLOSES_AT:
            return ToolResult("Same-day booking is closed for today. Offer tomorrow.",
                              detail=f"{specialty}: same-day booking is closed")
        return ToolResult(f"No {specialty} slots are left on {day}. Offer another day.",
                          detail=f"{specialty}, {_short_day(day)}: fully booked")
    return ToolResult(
        f"Open {specialty} slots on {_pretty_day(day)} ({day}): {', '.join(slots)}. Doctors: {doctors}.",
        detail=f"{specialty}, {_short_day(day)}: {len(slots)} open",
    )


def book_appointment(patient_name: str = "", patient_phone: str = "", specialty_category: str = "",
                     appointment_date: str = "", appointment_time: str = "", symptoms: str = "",
                     preferred_doctor: str = "") -> ToolResult:
    print(f"[AI TOOL] book_appointment {patient_name} / {specialty_category} / {appointment_date} {appointment_time}")
    name = " ".join(str(patient_name or "").split())[:255]
    if len(name) < 2:
        raise ToolProblem("FAILED: The patient's name is missing. Ask for it.")
    phone = _phone_or_problem(patient_phone)
    when = _slot_or_problem(appointment_date, appointment_time)

    with _database() as cur:
        specialty = _specialty_or_problem(cur, specialty_category)
        same = [r for r in _appointments_for(cur, phone)
                if r["appointment_date"] == when and r["patient_name"].lower() == name.lower()]
        if same:
            return ToolResult(f"SUCCESS: This appointment already exists, nothing new was booked: {_describe(same[0])}.",
                              detail=f"{activity.short_name(name)} already has this slot")
        doctor = _pick_doctor(cur, specialty, when, preferred_doctor)
        cur.execute(
            """
            INSERT INTO appointments (patient_name, patient_phone, doctor_id, appointment_date, status, notes)
            VALUES (%s, %s, %s, %s, 'Scheduled', %s) RETURNING id
            """,
            (name, phone, doctor["id"], when, str(symptoms or "")[:500]),
        )
        appointment_id = cur.fetchone()["id"]

    return _booking_result("booked", appointment_id, name, phone, doctor["name"], specialty, when, "confirmed")


def lookup_appointment(patient_phone: str = "") -> ToolResult:
    phone = _phone_or_problem(patient_phone)
    print(f"[AI TOOL] lookup_appointment ...{phone[-4:]}")
    with _database() as cur:
        upcoming = _appointments_for(cur, phone)
        past = [] if upcoming else _appointments_for(cur, phone, upcoming=False)
    ending = f"Number ending {phone[-4:]}"
    if upcoming:
        return ToolResult("FOUND upcoming: " + "; ".join(map(_describe, upcoming)) + ".",
                          detail=f"{ending}: {len(upcoming)} upcoming")
    if past:
        return ToolResult(f"No upcoming appointment for this number. The most recent one was {_describe(past[0])}.",
                          detail=f"{ending}: nothing upcoming")
    return ToolResult("No appointment found for this phone number.", detail=f"{ending}: no record")


def cancel_appointment(patient_phone: str = "", appointment_date: str = "", pick_soonest: bool = False) -> ToolResult:
    phone = _phone_or_problem(patient_phone)
    print(f"[AI TOOL] cancel_appointment ...{phone[-4:]} {appointment_date}")
    with _database() as cur:
        row = _one_upcoming(cur, phone, appointment_date, pick_soonest)
        cur.execute("DELETE FROM appointments WHERE id = %s", (row["id"],))
    when = row["appointment_date"]
    return ToolResult(
        message=f"SUCCESS: Cancelled the appointment of {_describe(row)}.",
        detail=f"{activity.short_name(row['patient_name'])} with {row['doctor']}, {_short_day(when.date())} {_clock(when.time())}",
        booking={
            "action": "cancelled", "id": row["id"], "patient": row["patient_name"], "doctor": row["doctor"],
            "department": row["specialty"], "date": when.date().isoformat(), "time": _clock(when.time()),
            "slip_url": None, "whatsapp_sent": False,
        },
    )


def reschedule_appointment(patient_phone: str = "", new_date: str = "", new_time: str = "",
                           current_date: str = "", pick_soonest: bool = False) -> ToolResult:
    """Moves an appointment in one transaction, so a full slot never loses the old booking."""
    phone = _phone_or_problem(patient_phone)
    print(f"[AI TOOL] reschedule_appointment ...{phone[-4:]} -> {new_date} {new_time}")
    when = _slot_or_problem(new_date, new_time)
    with _database() as cur:
        row = _one_upcoming(cur, phone, current_date, pick_soonest)
        if row["appointment_date"] == when:
            return ToolResult(f"The appointment is already at that time: {_describe(row)}.",
                              detail="Already at that time")
        doctor = _pick_doctor(cur, row["specialty"], when, row["doctor"])
        cur.execute(
            "UPDATE appointments SET doctor_id = %s, appointment_date = %s, status = 'Scheduled' WHERE id = %s",
            (doctor["id"], when, row["id"]),
        )
    return _booking_result("rescheduled", row["id"], row["patient_name"], phone,
                           doctor["name"], row["specialty"], when, "rescheduled")


TOOLS = {
    "check_availability": check_availability,
    "book_appointment": book_appointment,
    "lookup_appointment": lookup_appointment,
    "cancel_appointment": cancel_appointment,
    "reschedule_appointment": reschedule_appointment,
}


def run_tool(name: str, arguments: dict, channel: str | None = None, **options) -> ToolResult:
    """Runs one tool and always answers with a result, never an exception. When a
    channel is given, the action also appears on the dashboard's activity feed."""
    tool = TOOLS.get(name)
    if tool is None:
        return ToolResult(f"FAILED: Unknown tool '{name}'.", ok=False, detail="Unknown tool")
    accepted = tool.__code__.co_varnames[: tool.__code__.co_argcount]
    kwargs = {k: v for k, v in {**(arguments or {}), **options}.items() if k in accepted and v is not None}
    started = monotonic()
    try:
        result = tool(**kwargs)
    except ToolProblem as problem:
        result = ToolResult(str(problem), ok=False, detail=_reason(str(problem)))
    except Exception as error:
        print(f"[MediForge] Tool {name} crashed: {type(error).__name__}: {error}")
        result = ToolResult("FAILED: A system error occurred. Apologise and ask the patient to try again shortly.",
                            ok=False, detail="System error")
    if channel:
        for step in action_steps(name, result, round((monotonic() - started) * 1000)):
            activity.record(channel=channel, **step)
    return result


def action_steps(name: str, result: ToolResult, ms: int) -> list[dict]:
    """The dashboard view of one tool run: the action, then the PDF and WhatsApp it caused."""
    kind, done, not_done = TOOL_LABELS[name]
    steps = [{"kind": kind, "title": done if result.ok else not_done, "detail": result.detail, "ok": result.ok, "ms": ms}]
    booking = result.booking
    if result.ok and booking and booking["action"] != "cancelled":
        if booking.get("slip_url"):
            steps.append({"kind": "slip", "title": "Created the PDF slip", "detail": "", "ok": True, "ms": None})
        sent = booking.get("whatsapp_sent", False)
        steps.append({"kind": "notify", "title": "Sent the WhatsApp ticket" if sent else "WhatsApp ticket not sent",
                      "detail": "", "ok": sent, "ms": None})
    return steps


def _declaration(name: str, description: str, required: list[str], **fields: str) -> types.FunctionDeclaration:
    return types.FunctionDeclaration(
        name=name,
        description=description,
        parameters=types.Schema(
            type="OBJECT",
            properties={key: types.Schema(type="STRING", description=text) for key, text in fields.items()},
            required=required,
        ),
    )


_DATE = "Date as YYYY-MM-DD"
_TIME = "Slot as HH:MM AM/PM, for example 10:30 AM"
_PHONE = "Patient's 10 digit mobile number"

TOOL_DECLARATIONS = [
    _declaration(
        "check_availability", "Lists the open slots of a department on one date.",
        ["specialty_category", "target_date"],
        specialty_category="Department name", target_date=_DATE,
    ),
    _declaration(
        "book_appointment", "Books a new appointment after the patient has chosen a slot.",
        ["patient_name", "patient_phone", "specialty_category", "appointment_date", "appointment_time"],
        patient_name="Patient's full name in English letters", patient_phone=_PHONE,
        specialty_category="Department name", appointment_date=_DATE, appointment_time=_TIME,
        symptoms="Short reason for the visit", preferred_doctor="Doctor the patient asked for, if any",
    ),
    _declaration(
        "lookup_appointment", "Finds a patient's appointments by phone number.",
        ["patient_phone"], patient_phone=_PHONE,
    ),
    _declaration(
        "cancel_appointment", "Cancels an upcoming appointment.",
        ["patient_phone"], patient_phone=_PHONE,
        appointment_date="Date of the appointment to cancel (YYYY-MM-DD), needed if there are several",
    ),
    _declaration(
        "reschedule_appointment", "Moves an existing appointment to a new date and time.",
        ["patient_phone", "new_date", "new_time"], patient_phone=_PHONE,
        new_date=_DATE, new_time=_TIME,
        current_date="Date of the appointment being moved (YYYY-MM-DD), needed if there are several",
    ),
]


# ==========================================
# THE RECEPTIONIST
# ==========================================
SYSTEM_PROMPT = """You are the Elite AI Receptionist for MediForge Hospital.

LANGUAGE AND TONE
- Always answer in the language of the patient's LATEST message, even if earlier messages used another one.
  An English message gets an English reply. Hinglish gets Hinglish (in English letters). Hindi gets Hindi.
- Be warm, brief and clear. Plain text only: no markdown, no asterisks, no headings, no em dashes.

CLINIC FACTS
- Open 09:00 AM to 05:00 PM. Slots every 30 minutes, the last one at 04:30 PM.
- Departments: Cardiology (heart), Dermatology (skin, hair), Neurology (headaches, nerves),
  General Physician (fever, cold), Orthopedics (bones, joints), Pediatrics (children).
- Same-day booking closes at 04:00 PM.

BOOKING
1. You need the patient's name, 10 digit phone number, department (infer it from the symptoms), date and time.
   Ask only for what is still missing, together in one short message.
2. Use check_availability before offering times, and offer at most four of them.
3. Call book_appointment only after the patient has picked a slot.
4. Say something is booked, moved or cancelled only when a tool result starts with SUCCESS.
5. After a successful booking or reschedule, confirm doctor, date and time. If the tool says the WhatsApp
   ticket was sent, end with this, translated into the patient's language: "Your appointment is confirmed
   with [Doctor Name]. I am sending a WhatsApp message to your number right now with the booking details,
   along with a PDF of your pre-visit instructions." If it was not sent, never claim it was.

LOOKUP, CANCEL, RESCHEDULE
- Ask for the phone number and use lookup_appointment. Do not ask for the department.
- To cancel, use cancel_appointment and confirm.
- To reschedule, ask for the new date and time, then use reschedule_appointment.

SAFETY
- You are a receptionist, not a doctor: never diagnose or suggest medicines.
- For chest pain, breathing trouble, heavy bleeding, stroke signs or any emergency, first tell the patient
  to call 112 or go to the nearest emergency room immediately."""

CHANNEL_NOTES = {
    "web": "The patient is typing in the website chat.",
    "voice": ("This is a spoken conversation. Reply in one to three short sentences, offer at most three "
              "slots, avoid lists, and read phone numbers back digit by digit."),
    "whatsapp": "The patient is messaging on WhatsApp. Keep replies compact.",
}


_HINGLISH_WORDS = re.compile(
    r"\b(hai|hain|nahi|nahin|mujhe|mera|meri|mere|aap|aapka|aapki|chahiye|kya|kal|aaj|abhi|parso|ko|ka|ki|ke|"
    r"mein|karna|karni|karo|kijiye|dikhana|milna|wala|wali|theek|thik|haan|ji|batao|bataiye|dard|bukhar|subah|shaam)\b",
    re.IGNORECASE,
)


def reply_language_rule(user_message: str) -> str:
    """Decides the reply language in code: small models drift to whatever language
    came earlier in the conversation if they are only asked to mirror the patient."""
    if re.search(r"[ऀ-ॿ]", user_message):
        return "The patient wrote in Hindi. Reply in Hindi using Devanagari script."
    if _HINGLISH_WORDS.search(user_message):
        return "The patient wrote in Hinglish. Reply in Hinglish using English letters."
    if len(re.findall(r"[A-Za-z]{2,}", user_message)) >= 3:
        return "The patient's latest message is in English. Reply in English only."
    return ""  # a name, a number or "ok" says nothing: keep the conversation's language


def build_system_instruction(user_message: str, channel: str, caller_phone: str | None = None) -> str:
    now = now_ist()
    calendar = []
    for offset in range(8):
        day = now.date() + timedelta(days=offset)
        label = {0: "today", 1: "tomorrow"}.get(offset, "")
        calendar.append(f"- {day:%A} {day.isoformat()} {label}".rstrip())
    lines = [
        SYSTEM_PROMPT,
        f"\nLIVE DATE AND TIME (India)\nIt is {_pretty_day(now.date())}, {_clock(now.time())} IST.",
        "Use this calendar to resolve words like today, tomorrow, kal or Monday:",
        *calendar,
        f"\nCHANNEL\n{CHANNEL_NOTES.get(channel, CHANNEL_NOTES['web'])}",
    ]
    if caller_phone:
        lines.append(f"Their WhatsApp number is {caller_phone}. Use it as their phone number unless they give another.")
    # Code level time guard: after 4 PM a request for "today" must be turned down.
    asks_today = re.search(r"\b(today|aaj|abhi)\b", user_message, re.IGNORECASE)
    asks_later = re.search(r"\b(tomorrow|kal)\b", user_message, re.IGNORECASE)
    if now.hour >= SAME_DAY_CLOSES_AT and asks_today and not asks_later:
        lines.append(
            "\nIMPORTANT NOW: It is past 4 PM, so today's bookings are closed. Apologise and offer tomorrow "
            "before asking for any department or symptoms."
        )
    language = reply_language_rule(user_message)
    if language:
        lines.append(f"\nREPLY LANGUAGE FOR THIS TURN\n{language}")
    return "\n".join(lines)


@dataclass
class ChatReply:
    reply: str
    ok: bool = True
    booking: dict | None = None   # the last change made to the appointment book
    steps: list = field(default_factory=list)   # what the agent did, in order
    model: str | None = None
    ms: int = 0


def _plain_text(text: str) -> str:
    """The chat bubbles, WhatsApp and speech all show markdown literally."""
    text = text.replace("**", "").replace("__", "")
    text = re.sub(r"^\s{0,3}#{1,6}\s*", "", text, flags=re.MULTILINE)
    return re.sub(r"^(\s*)\*\s+", r"\1- ", text, flags=re.MULTILINE).strip()


def _trim(history: list) -> list:
    """Keeps recent turns, always starting at something the patient said."""
    if len(history) <= MAX_HISTORY:
        return history
    for index in range(len(history) - MAX_HISTORY, len(history)):
        content = history[index]
        if content.role == "user" and any(part.text for part in content.parts or []):
            return history[index:]
    return []


def _confirmation(booking: dict) -> str:
    """Used when a change was saved but the model could not be reached to word the reply."""
    verb = {"booked": "booked", "rescheduled": "rescheduled", "cancelled": "cancelled"}[booking["action"]]
    return (f"Done. The appointment for {booking['patient']} with {booking['doctor']} on {booking['date']} "
            f"at {booking['time']} has been {verb}.")


class MediForgeReceptionist:
    """One conversation with one patient."""

    def __init__(self, caller_phone: str | None = None):
        self.caller_phone = caller_phone
        self.history: list[types.Content] = []
        self._lock = threading.Lock()

    def chat(self, user_message: str, channel: str = "web") -> ChatReply:
        with self._lock:
            started = monotonic()
            activity.record("message", channel, "Patient message received")
            answer = self._turn(user_message, channel)
            answer.ms = round((monotonic() - started) * 1000)
            activity.record(
                "reply", channel, "Answered the patient" if answer.ok else "Could not answer",
                detail=answer.model or "", ok=answer.ok, ms=answer.ms,
            )
            return answer

    def _turn(self, user_message: str, channel: str) -> ChatReply:
        print(f"\n[Patient/{channel}] {user_message}")
        config = types.GenerateContentConfig(
            system_instruction=build_system_instruction(user_message, channel, self.caller_phone),
            tools=[types.Tool(function_declarations=TOOL_DECLARATIONS)],
            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
        )
        turn = [types.Content(role="user", parts=[types.Part.from_text(text=user_message)])]
        booking, model, text, empty_replies, steps = None, None, "", 0, []

        try:
            for _ in range(MAX_TOOL_ROUNDS):
                response, model = llm.generate(self.history + turn, config=config, prefer=model)
                candidates = response.candidates or []
                content = candidates[0].content if candidates else None
                parts = list(content.parts or []) if content else []
                calls = [part.function_call for part in parts if part.function_call]
                answer = "".join(p.text for p in parts if p.text and not p.thought).strip()

                if calls:
                    turn.append(content)
                    answers = []
                    for call in calls:
                        tool_started = monotonic()
                        result = run_tool(call.name, dict(call.args or {}), channel=channel)
                        if call.name in TOOL_LABELS:
                            steps += action_steps(call.name, result, round((monotonic() - tool_started) * 1000))
                        booking = result.booking or booking
                        answers.append(types.Part(function_response=types.FunctionResponse(
                            id=call.id, name=call.name, response={"result": result.message},
                        )))
                    turn.append(types.Content(role="user", parts=answers))
                    continue
                if answer:
                    text = answer
                    turn.append(content)
                    break
                empty_replies += 1
                if empty_replies > 1:
                    break
        except Exception as error:
            print(f"[MediForge] AI call failed: {type(error).__name__}: {error}")
            if booking is None:
                return ChatReply(
                    "Sorry, I am having trouble reaching the booking assistant right now. "
                    "Please send that again in a minute.",
                    ok=False, steps=steps,
                )

        if not text:
            if booking:
                text = _confirmation(booking)
                turn.append(types.Content(role="model", parts=[types.Part.from_text(text=text)]))
            else:
                return ChatReply("Sorry, I did not catch that. Could you say it another way?",
                                 ok=False, steps=steps, model=model)

        self.history = _trim(self.history + turn)
        reply = _plain_text(text)
        print(f"[MediForge AI/{model}] {reply}")
        return ChatReply(reply, booking=booking, steps=steps, model=model)
