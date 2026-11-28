# Path: ai-engine/main.py
import sys

# Several agent modules log with emoji (debug prints, not user-facing).
# Windows' default console codepage (cp1252) can't encode most of them, so
# any such print would crash the request with UnicodeEncodeError - force
# UTF-8 stdio before anything else runs, regardless of platform/console.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

import os
import json
import uuid
import random
import string
import threading  # 🌟 NEW: Added for Background Thread
import time       # 🌟 NEW: Added for Time delays
import io         # 🌟 NEW: Added for Excel Export
import asyncio
import pandas as pd # 🌟 NEW: Added for Excel Export
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from pinecone import Pinecone
from fastapi.staticfiles import StaticFiles
from fastapi import FastAPI, Request, Form, Response, HTTPException, BackgroundTasks
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse, PlainTextResponse # 🌟 NEW: Added for Excel & Memo Export
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from dotenv import load_dotenv
from typing import Literal, Optional

# Import Local Modules
import activity
import llm
from db import get_db_connection
from utils import STATIC_DIR, send_whatsapp_text, split_message

load_dotenv()

# ==========================================
# 🤖 MICRO-AGENTS IMPORTS
# ==========================================
# Agents (Base)
from agents import data_structurer
from agents import memory_bot
from agents import tool_caller
from agents import document_reader

# Agents (Finance)
from agents import market_intel
from agents import portfolio_risk
from agents import earnings_rag

# Agents (HR)
from agents import resume_screener
from agents import interview_planner
from agents import onboarding_rag

# Agents (Education and Research)
from agents import research_analyzer
from agents import edu_planner
from agents import essay_evaluator

# Agents (Sales & Marketing)
from agents import cold_outreach
from agents import seo_analyzer
from agents import churn_predictor

# Agents (Customer Support)
from agents import ticket_router
from agents import auto_responder
from agents import refund_automator

# Agents (Logistics & Supply Chain)
from agents import inventory_forecaster
from agents import supplier_risk
from agents import freight_optimizer

# Agents (Media & Content Agency)
from agents import viral_hook_generator
from agents import raw_scriptwriter
from agents import content_repurposer

# Agents (Travel & Event Management)
from agents import itinerary_planner
from agents import vendor_negotiator
from agents import crisis_manager

# Enterprise Workflow (MediForge)
from agents.mediforge_receptionist import MediForgeReceptionist, normalize_phone, now_ist, run_tool
from twilio.twiml.messaging_response import MessagingResponse

# 🌟 ENTERPRISE WORKFLOW (LEADFORGE AI BRAIN)
from agents.lead_scorer import score_lead_with_ai
from services.email_sender import send_confirmation_email, send_meeting_confirmation_email
from services.email_listener import check_inbox  # 🌟 NEW: Added for Email Polling


# ==========================================
# 🚀 APP INITIALIZATION & CORS
# ==========================================
app = FastAPI(title="AgenticForge API Engine")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ==========================================
# 🎧 BACKGROUND DAEMON (EMAIL LISTENER & DB SWEEPER)
# ==========================================
def clean_past_meetings():
    """Soft-deletes past meetings by changing their lead status, preserving data for Analytics"""
    conn = get_db_connection()
    if conn:
        try:
            cur = conn.cursor()
            # 🌟 NAYA LOGIC: Delete mat karo, bas status 'Completed Meeting' kardo
            cur.execute("""
                UPDATE leads 
                SET lead_status = 'Completed Meeting' 
                WHERE id IN (
                    SELECT lead_id FROM meetings WHERE meeting_date < CURRENT_DATE
                ) AND lead_status = 'Meeting Scheduled'
            """)
            conn.commit()
        except Exception as e:
            print(f"⚠️ DB Cleanup Error: {e}")
        finally:
            conn.close()

ENABLE_EMAIL_LISTENER = os.getenv("ENABLE_EMAIL_LISTENER", "true").strip().lower() not in ("0", "false", "no", "off")
EMAIL_POLL_SECONDS = max(5, int(os.getenv("EMAIL_POLL_SECONDS") or 15))
# Querying every few seconds would keep the serverless database awake all day.
MEETING_SWEEP_SECONDS = 600

def start_background_tasks():
    print("🎧 [Background Worker] Started. Monitoring emails & sweeping old meetings...")
    if not ENABLE_EMAIL_LISTENER:
        print("📭 [Background Worker] Email listener is off (ENABLE_EMAIL_LISTENER=false).")
    next_sweep = 0.0
    while True:
        try:
            if time.monotonic() >= next_sweep:
                next_sweep = time.monotonic() + MEETING_SWEEP_SECONDS
                clean_past_meetings() # 🌟 NAYA: Auto-update past meetings (Soft Delete)
            if ENABLE_EMAIL_LISTENER:
                check_inbox()         # Email check
        except Exception as e:
            print(f"⚠️ Background Task Error: {e}")
        time.sleep(EMAIL_POLL_SECONDS)

@app.on_event("startup")
def startup_event():
    listener_thread = threading.Thread(target=start_background_tasks, daemon=True)
    listener_thread.start()


# ==========================================
# 📂 HOST STATIC FILES (FOR PDF DOWNLOADS)
# ==========================================
os.makedirs(STATIC_DIR, exist_ok=True)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

# 🌟 LINK GENERATOR (Moved up so all endpoints can use it)
def generate_meet_link():
    """Generates a realistic Google Meet link format (abc-defg-hij)"""
    def r(n): return ''.join(random.choices(string.ascii_lowercase, k=n))
    return f"https://meet.google.com/{r(3)}-{r(4)}-{r(3)}"


# ==========================================
# 🔗 MICRO-AGENTS ROUTING
# ==========================================
# Routing Base
app.include_router(data_structurer.router)
app.include_router(memory_bot.router)
app.include_router(tool_caller.router)
app.include_router(document_reader.router)

# Routing Finance
app.include_router(market_intel.router)
app.include_router(portfolio_risk.router)
app.include_router(earnings_rag.router)

# Routing HR
app.include_router(resume_screener.router)
app.include_router(interview_planner.router)
app.include_router(onboarding_rag.router)

# Routing Edu-Research
app.include_router(research_analyzer.router)
app.include_router(edu_planner.router)
app.include_router(essay_evaluator.router)

# Routing Sales
app.include_router(cold_outreach.router)
app.include_router(seo_analyzer.router)
app.include_router(churn_predictor.router)

# Routing Support
app.include_router(ticket_router.router)
app.include_router(auto_responder.router)
app.include_router(refund_automator.router)

# Routing Logistics
app.include_router(inventory_forecaster.router)
app.include_router(supplier_risk.router)
app.include_router(freight_optimizer.router)

# Routing Media
app.include_router(viral_hook_generator.router)
app.include_router(raw_scriptwriter.router)
app.include_router(content_repurposer.router)

# Routing Travel
app.include_router(itinerary_planner.router)
app.include_router(vendor_negotiator.router)
app.include_router(crisis_manager.router)

@app.get("/")
def health_check():
    return {"status": "AI Engine is running perfectly!"}

@app.get("/api/health")
def health_details():
    """What is actually working right now. Booleans only, never any secret."""
    database = False
    conn = get_db_connection()
    if conn:
        try:
            conn.cursor().execute("SELECT 1")
            database = True
        except Exception as e:
            print(f"⚠️ Health check DB error: {e}")
        finally:
            conn.close()
    return {
        "status": "ok",
        "database": database,
        "ai_configured": bool(os.getenv("GEMINI_API_KEY")),
        "whatsapp_configured": all(os.getenv(k) for k in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_WHATSAPP_NUMBER")),
        "models": llm.model_status(),
        "time_ist": now_ist().isoformat(timespec="seconds"),
    }


# ==========================================
# 🌟 ENTERPRISE WORKFLOWS: MEDIFORGE ENDPOINTS
# ==========================================

# 1. Per-conversation agent registry (one MediForgeReceptionist per real
# conversation, not one shared by everyone). A single global instance meant
# two different patients chatting at the same time would see each other's
# messages folded into the same Gemini chat history. Keyed by a session id
# from the web widget, or the WhatsApp sender's number - and bounded/LRU so
# a long-running server doesn't accumulate sessions forever.
_MAX_RECEPTIONIST_SESSIONS = 500
_receptionist_sessions: "OrderedDict[str, MediForgeReceptionist]" = OrderedDict()
_receptionist_lock = threading.Lock()

def get_receptionist_session(session_id: str, caller_phone: Optional[str] = None) -> MediForgeReceptionist:
    with _receptionist_lock:
        existing = _receptionist_sessions.get(session_id)
        if existing is not None:
            _receptionist_sessions.move_to_end(session_id)
            return existing
        agent = MediForgeReceptionist(caller_phone=caller_phone)
        _receptionist_sessions[session_id] = agent
        if len(_receptionist_sessions) > _MAX_RECEPTIONIST_SESSIONS:
            _receptionist_sessions.popitem(last=False)
        return agent

# 2. Pydantic Models for Input Validation
class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    session_id: str = Field(min_length=1, max_length=100)
    channel: Literal["web", "voice"] = "web"

class ManualBooking(BaseModel):
    patient_name: str
    patient_phone: str = ""
    doctor_id: int
    date: str  # Format: YYYY-MM-DD
    time: str  # Format: HH:MM AM/PM
    status: str = "Scheduled"
    notes: Optional[str] = ""

    def stored_phone(self) -> str:
        return normalize_phone(self.patient_phone) or self.patient_phone.strip()[:20]

# 3. Endpoint: AI Chat Simulator
# A plain "def" so the slow AI call runs in a worker thread and never freezes the dashboard.
@app.post("/api/mediforge/chat")
def mediforge_chat(request: ChatRequest):
    """Handles messages from the AI Agent widget - one Gemini chat session per browser session_id."""
    try:
        agent = get_receptionist_session(request.session_id)
        result = agent.chat(request.message, channel=request.channel)
    except Exception as e:
        print(f"❌ MediForge Chat Error: {type(e).__name__}: {e}")
        return {"reply": "Sorry, something went wrong on our side. Please try again.", "ok": False,
                "appointments_changed": False, "booking": None, "steps": [], "model": None, "ms": 0}
    return {"reply": result.reply, "ok": result.ok,
            "appointments_changed": result.booking is not None, "booking": result.booking,
            "steps": result.steps, "model": result.model, "ms": result.ms}

# Live feed of what the receptionist and the front desk have done
@app.get("/api/mediforge/activity")
def mediforge_activity(limit: int = 40):
    return {"boot": activity.BOOT_ID, "events": activity.recent(max(1, min(limit, 120)))}

# 4. Endpoint: Fetch Live Appointments for Dashboard
@app.get("/api/mediforge/appointments")
def get_live_appointments():
    """Fetches real appointments from Neon DB for the Dashboard Grid/Calendar"""
    conn = get_db_connection()
    if not conn: raise HTTPException(status_code=503, detail="The appointment database is unreachable.")

    try:
        cur = conn.cursor()
        cur.execute("""
            SELECT a.id, a.patient_name as patient, a.patient_phone as phone, 
                   a.doctor_id, d.name as doctor, a.appointment_date, a.status, a.notes 
            FROM appointments a 
            JOIN doctors d ON a.doctor_id = d.id 
            ORDER BY a.appointment_date ASC
        """)
        appointments = cur.fetchall()
        
        for appt in appointments:
            if appt['appointment_date']:
                appt['time'] = appt['appointment_date'].strftime("%I:%M %p")
                appt['date'] = appt['appointment_date'].strftime("%Y-%m-%d")
                
        return appointments
    except Exception as e:
        print(f"Error fetching DB: {e}")
        raise HTTPException(status_code=503, detail="Could not read appointments.")
    finally:
        conn.close()

# 5. Endpoint: Manual Walk-in Booking (CREATE)
@app.post("/api/mediforge/appointments/manual")
def create_manual_appointment(booking: ManualBooking):
    conn = get_db_connection()
    if not conn: return {"status": "error", "message": "DB Connection Failed"}
    
    try:
        cur = conn.cursor()
        full_datetime = f"{booking.date} {booking.time}"
        
        cur.execute("""
            SELECT COUNT(*) as current_bookings FROM appointments 
            WHERE doctor_id = %s AND appointment_date = %s::timestamp AND status != 'Cancelled'
        """, (booking.doctor_id, full_datetime))
        
        if cur.fetchone()['current_bookings'] >= 2:
            return {"status": "error", "message": "LIMIT REACHED: This doctor already has 2 patients in this slot. Please select another time."}

        cur.execute("""
            INSERT INTO appointments (patient_name, patient_phone, doctor_id, appointment_date, status, notes)
            VALUES (%s, %s, %s, %s::timestamp, %s, %s) RETURNING id
        """, (booking.patient_name, booking.stored_phone(), booking.doctor_id, full_datetime, booking.status, booking.notes or ""))

        conn.commit()
        activity.record("book", "dashboard", "Booked at the front desk",
                        f"{activity.short_name(booking.patient_name)}, {activity.short_day(booking.date)} {booking.time}")
        return {"status": "success"}
    except Exception as e:
        print(f"DB Error: {e}")
        return {"status": "error", "message": str(e)}
    finally:
        conn.close()

# 6. ENDPOINT: EDIT APPOINTMENT (UPDATE)
@app.put("/api/mediforge/appointments/{apt_id}")
def update_appointment(apt_id: int, booking: ManualBooking):
    conn = get_db_connection()
    if not conn: return {"status": "error", "message": "DB Connection Failed"}
    try:
        cur = conn.cursor()
        full_datetime = f"{booking.date} {booking.time}"
        
        cur.execute("""
            SELECT COUNT(*) as current_bookings FROM appointments 
            WHERE doctor_id = %s AND appointment_date = %s::timestamp AND id != %s AND status != 'Cancelled'
        """, (booking.doctor_id, full_datetime, apt_id))
        
        if cur.fetchone()['current_bookings'] >= 2:
            return {"status": "error", "message": "LIMIT REACHED: Cannot move to this slot. Doctor already has 2 patients here."}

        cur.execute("""
            UPDATE appointments 
            SET patient_name=%s, patient_phone=%s, doctor_id=%s, appointment_date=%s::timestamp, status=%s, notes=%s
            WHERE id=%s
        """, (booking.patient_name, booking.stored_phone(), booking.doctor_id, full_datetime, booking.status, booking.notes or "", apt_id))
        conn.commit()
        activity.record("update", "dashboard", "Updated an appointment",
                        f"{activity.short_name(booking.patient_name)}: {booking.status}, {activity.short_day(booking.date)} {booking.time}")
        return {"status": "success"}
    except Exception as e:
        print(f"DB Error: {e}")
        return {"status": "error", "message": str(e)}
    finally:
        conn.close()

# 7. ENDPOINT: DELETE APPOINTMENT (REMOVE)
@app.delete("/api/mediforge/appointments/{apt_id}")
def delete_appointment(apt_id: int):
    conn = get_db_connection()
    if not conn: return {"status": "error", "message": "DB Connection Failed"}
    try:
        cur = conn.cursor()
        cur.execute("DELETE FROM appointments WHERE id=%s RETURNING patient_name", (apt_id,))
        removed = cur.fetchone()
        conn.commit()
        if removed:
            activity.record("cancel", "dashboard", "Removed an appointment", activity.short_name(removed["patient_name"]))
        return {"status": "success"}
    except Exception as e:
        print(f"DB Error: {e}")
        return {"status": "error", "message": str(e)}
    finally:
        conn.close()

# 8. Endpoint: Fetch all Doctors for the Dropdown
@app.get("/api/mediforge/doctors")
def get_doctors():
    conn = get_db_connection()
    if not conn: raise HTTPException(status_code=503, detail="The appointment database is unreachable.")
    try:
        cur = conn.cursor()
        cur.execute("SELECT id, name, specialty FROM doctors ORDER BY specialty, name")
        return cur.fetchall()
    except Exception as e:
        print(f"Error fetching doctors: {e}")
        raise HTTPException(status_code=503, detail="Could not read doctors.")
    finally:
        conn.close()

# 9. ENDPOINT: THE WHATSAPP WEBHOOK (TWILIO)
# Twilio abandons a webhook after 15 seconds. Slower answers are sent afterwards
# through the Twilio API, so the patient always gets a reply.
WHATSAPP_REPLY_WINDOW_SECONDS = 12
_whatsapp_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="whatsapp")

def _whatsapp_answer(sender: str, body: str) -> str:
    try:
        phone = normalize_phone(sender.removeprefix("whatsapp:"))
        agent = get_receptionist_session(f"whatsapp:{sender}", caller_phone=phone)
        return agent.chat(body, channel="whatsapp").reply
    except Exception as e:
        print(f"❌ WhatsApp Webhook Error: {e}")
        return "Sorry, our AI system is currently offline. Please try again in a few minutes."

def _twiml(text: Optional[str]) -> Response:
    twiml_response = MessagingResponse()
    for part in split_message(text or ""):
        twiml_response.message(part)
    return Response(content=str(twiml_response), media_type="application/xml")

@app.post("/api/whatsapp")
async def whatsapp_webhook(From: str = Form(...), Body: str = Form("")):
    print(f"\n📱 [WHATSAPP MSG] From ...{From[-4:]}: {Body}")
    if not Body.strip():
        return _twiml("Please type your message and I will help you with your appointment.")

    job = _whatsapp_pool.submit(_whatsapp_answer, From, Body)
    try:
        reply = await asyncio.wait_for(
            asyncio.shield(asyncio.wrap_future(job)), timeout=WHATSAPP_REPLY_WINDOW_SECONDS
        )
        return _twiml(reply)
    except asyncio.TimeoutError:
        job.add_done_callback(
            lambda done: _whatsapp_pool.submit(send_whatsapp_text, From, done.result())
        )
        return _twiml(None)

# 10. THE FINAL BOSS: VAPI.AI VOICE WEBHOOK

@app.post("/api/vapi/webhook")
async def vapi_webhook(request: Request):
    try:
        payload = await request.json()
        message = payload.get("message", {})
        if message.get("type") != "tool-calls":
            return {"status": "ignored message type"}

        results = []
        for tool_call in message.get("toolCallList") or message.get("toolCalls") or []:
            function = tool_call.get("function") or {}
            function_name = function.get("name") or tool_call.get("name")
            raw_arguments = function.get("arguments", tool_call.get("arguments"))
            try:
                arguments = json.loads(raw_arguments) if isinstance(raw_arguments, str) else dict(raw_arguments or {})
            except (TypeError, ValueError):
                arguments = {}
            print(f"\n📞 [VOICE AI ACTION] Calling {function_name}")
            if function_name == "book_appointment":
                arguments.setdefault("symptoms", "Voice Consultation")
            # A caller cannot pick from a list, so act on their soonest appointment.
            call_type = str((message.get("call") or {}).get("type") or "")
            channel = "phone" if "phone" in call_type.lower() else "voice"
            outcome = await run_in_threadpool(run_tool, function_name, arguments, channel, pick_soonest=True)
            # Vapi expects each result as a single line of text.
            results.append({"toolCallId": tool_call.get("id"), "result": " ".join(outcome.message.split())})
        return {"results": results}
    except Exception as e:
        print(f"❌ Voice Webhook Error: {e}")
        return {"error": str(e)}


# ==========================================
# 🚀 ENTERPRISE WORKFLOWS: LEADFORGE ENDPOINTS
# ==========================================

# 1. Pydantic Model for LeadForge
class LeadCreate(BaseModel):
    name: str
    email: str
    company_name: Optional[str] = None
    company_size: Optional[str] = None
    budget: Optional[str] = None
    timeline: Optional[str] = None
    pain_point: Optional[str] = None
    source: Optional[str] = "Website Form"

class LeadUpdate(BaseModel):
    name: str
    email: str
    company_name: Optional[str] = None
    company_size: Optional[str] = None
    budget: Optional[str] = None
    timeline: Optional[str] = None
    pain_point: Optional[str] = None
    lead_status: Optional[str] = None 

# 🌟 NAYA: Manual Meeting Request Model
class ManualMeetingRequest(BaseModel):
    lead_id: int
    date: str
    time: str

# 2. Endpoint: Save Lead
@app.post("/api/leads/submit")
def submit_lead(lead: LeadCreate, background_tasks: BackgroundTasks): 
    print(f"📥 [LeadForge] New lead received from: {lead.name} ({lead.email})")
    
    lead_dict = lead.model_dump()
    ai_analysis = score_lead_with_ai(lead_dict)
    
    score = ai_analysis.get("score", 0)
    status = ai_analysis.get("status", "New")
    reasoning = ai_analysis.get("reasoning", "No reasoning provided.")
    
    conn = get_db_connection()
    if not conn:
        raise HTTPException(status_code=500, detail="Database connection failed")
    
    try:
        cur = conn.cursor()
        cur.execute("""
            INSERT INTO leads (name, email, company_name, company_size, budget, timeline, pain_point, source, ai_score, lead_status, ai_reasoning)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id
        """, (
            lead.name, lead.email, lead.company_name, lead.company_size, 
            lead.budget, lead.timeline, lead.pain_point, lead.source,
            score, status, reasoning
        ))
        
        new_lead_id = cur.fetchone()['id']
        conn.commit()

        background_tasks.add_task(
            send_confirmation_email,
            lead_id=new_lead_id, 
            lead_name=lead.name,
            lead_email=lead.email,
            ai_status=status,
            budget=lead.budget,
            timeline=lead.timeline,
            pain=lead.pain_point
        )
        
        return {
            "success": True, 
            "message": "Lead scored, captured, and emailed successfully!", 
            "lead_id": new_lead_id,
            "ai_score": score,
            "status": status
        }
    except Exception as e:
        conn.rollback()
        print(f"❌ [LeadForge] Error: {e}")
        raise HTTPException(status_code=400, detail="Error saving lead. Maybe email already exists?")
    finally:
        conn.close()

# 3. Endpoint: Fetch All Leads for Dashboard
@app.get("/api/leads")
def get_all_leads():
    conn = get_db_connection()
    if not conn:
        return []
    
    try:
        cur = conn.cursor()
        cur.execute("""
            SELECT id, name, email, company_name as company, company_size, ai_score as score, 
                   lead_status as status, budget, timeline, pain_point as pain, ai_reasoning 
            FROM leads 
            ORDER BY created_at DESC
        """)
        leads = cur.fetchall()
        return leads
    except Exception as e:
        print(f"❌ [LeadForge] Error fetching leads: {e}")
        return []
    finally:
        conn.close()

# 4. Endpoint to Update (Edit) a Lead
@app.put("/api/leads/{lead_id}")
def update_lead(lead_id: int, lead: LeadUpdate):
    conn = get_db_connection()
    if not conn:
        raise HTTPException(status_code=500, detail="Database connection failed")
    try:
        cur = conn.cursor()
        cur.execute("""
            UPDATE leads 
            SET name=%s, email=%s, company_name=%s, company_size=%s, budget=%s, timeline=%s, pain_point=%s, lead_status=%s
            WHERE id=%s
        """, (lead.name, lead.email, lead.company_name, lead.company_size, lead.budget, lead.timeline, lead.pain_point, lead.lead_status, lead_id))
        conn.commit()
        return {"success": True, "message": "Lead updated successfully!"}
    except Exception as e:
        conn.rollback()
        print(f"❌ [LeadForge] Error updating lead: {e}")
        raise HTTPException(status_code=400, detail="Error updating lead")
    finally:
        conn.close()

# 5. Endpoint: Delete Lead
@app.delete("/api/leads/{lead_id}")
def delete_lead(lead_id: int):
    conn = get_db_connection()
    if not conn:
        raise HTTPException(status_code=500, detail="Database connection failed")
    try:
        cur = conn.cursor()
        cur.execute("DELETE FROM leads WHERE id = %s", (lead_id,))
        conn.commit()
        return {"success": True, "message": "Lead deleted"}
    except Exception as e:
        conn.rollback()
        print(f"❌ [LeadForge] Error deleting lead: {e}")
        raise HTTPException(status_code=400, detail="Error deleting lead")
    finally:
        conn.close()

# 🌟 NAYA: 1. ENDPOINT: Manual Booking from Dashboard
@app.post("/api/leads/schedule-manual")
def schedule_manual_meeting(req: ManualMeetingRequest):
    meet_link = generate_meet_link() 
    
    conn = get_db_connection()
    if not conn: raise HTTPException(status_code=500, detail="DB Error")
    try:
        cur = conn.cursor()
        
        # Lead ki details nikal rahe hain email bhejne ke liye
        cur.execute("SELECT name, email FROM leads WHERE id = %s", (req.lead_id,))
        lead_data = cur.fetchone()
        if not lead_data: return {"success": False, "message": "Lead not found"}
        
        lead_name = lead_data.get('name', '') if isinstance(lead_data, dict) else lead_data[0]
        lead_email = lead_data.get('email', '') if isinstance(lead_data, dict) else lead_data[1]

        # Meetings table mein entry
        cur.execute("""
            INSERT INTO meetings (lead_id, meeting_date, meeting_time, meet_link, notes)
            VALUES (%s, %s, %s, %s, %s)
        """, (req.lead_id, req.date, req.time, meet_link, "Manually Scheduled from Dashboard"))
        
        # Leads table mein status update (taki wo Kanban pipeline se hat jaye)
        cur.execute("UPDATE leads SET lead_status = 'Meeting Scheduled' WHERE id = %s", (req.lead_id,))
        conn.commit()

        # 🌟 SAME OFFICIAL EMAIL BHEJ RAHE HAIN
        send_meeting_confirmation_email(lead_name, lead_email, req.date, req.time, meet_link)
        
        return {"success": True, "message": "Meeting Scheduled & Email Sent!"}
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        conn.close()

# 🌟 UPDATED: Fetch Scheduled Meetings for Dashboard Calendar
@app.get("/api/leads/meetings")
def get_lead_meetings():
    conn = get_db_connection()
    if not conn: return []
    try:
        cur = conn.cursor()
        cur.execute("""
            SELECT m.id as meeting_id, m.lead_id, l.name, l.email, l.company_name, 
                   l.company_size, l.budget, l.timeline, l.pain_point, l.ai_score,
                   m.meeting_date, m.meeting_time, m.meet_link 
            FROM meetings m
            JOIN leads l ON m.lead_id = l.id
            ORDER BY m.meeting_date ASC, m.meeting_time ASC
        """)
        
        meetings_data = cur.fetchall()
        result = []
        
        for row in meetings_data:
            # 🌟 MAGIC FIX: Agar DB directly dictionary bhej raha hai
            if isinstance(row, dict):
                result.append(row)
            # Agar DB tuple bhej raha hai, tab zip karo
            else:
                columns = [desc[0] for desc in cur.description]
                result.append(dict(zip(columns, row)))
                
        return result
        
    except Exception as e:
        print(f"Error fetching meetings: {e}")
        return []
    finally:
        conn.close()

# 🌟 NAYA: 3. ENDPOINT: Mark as Complete (Dono Table se Delete!)
@app.delete("/api/leads/meetings/{lead_id}/complete")
def complete_meeting(lead_id: int):
    conn = get_db_connection()
    if not conn: raise HTTPException(status_code=500, detail="DB Error")
    try:
        cur = conn.cursor()
        # Meetings table se hataya
        cur.execute("DELETE FROM meetings WHERE lead_id = %s", (lead_id,))
        # Leads table se hataya (Jaisa tune bola, pura kachra saaf)
        cur.execute("DELETE FROM leads WHERE id = %s", (lead_id,))
        conn.commit()
        return {"success": True, "message": "Lead & Meeting removed successfully."}
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        conn.close()


# 🌟 NAYA: EXCEL EXPORT (100% Data Fix + Power BI Engine)
@app.get("/api/export/excel")
def export_leads_excel(start_date: str, end_date: str):
    conn = get_db_connection()
    if not conn: raise HTTPException(status_code=500, detail="DB Error")
    
    try:
        cur = conn.cursor()
        cur.execute("""
            SELECT name, email, company_name, company_size, budget, timeline, pain_point, ai_score, lead_status, created_at 
            FROM leads 
            WHERE DATE(created_at) >= %s AND DATE(created_at) <= %s
            ORDER BY ai_score DESC
        """, (start_date, end_date))
        
        rows = cur.fetchall()
        
        if not rows:
            raise HTTPException(status_code=404, detail="No leads found in this date range.")

        # 🌟 THE REAL BUG FIX: Smartly loading data from DB!
        columns = [desc[0] for desc in cur.description]
        if hasattr(rows[0], 'keys') or isinstance(rows[0], dict):
            # Agar DB dictionary bhej raha hai (Jo tera issue tha)
            df = pd.DataFrame([dict(r) for r in rows])
        else:
            # Agar DB tuple bhej raha hai
            df = pd.DataFrame(rows, columns=columns)
        
        # 2. Convert Dates safely
        if 'created_at' in df.columns:
            df['created_at'] = pd.to_datetime(df['created_at'], errors='coerce').dt.strftime('%Y-%m-%d %H:%M')
        df.fillna("N/A", inplace=True)

        # 3. Categorize
        df_hot = df[df['lead_status'] == 'Hot']
        df_warm = df[df['lead_status'] == 'Warm']
        df_cold = df[df['lead_status'] == 'Cold']
        df_meetings = df[df['lead_status'].isin(['Meeting Scheduled', 'Completed Meeting'])]

        # 4. Analytics
        status_counts = df['lead_status'].value_counts().reset_index()
        status_counts.columns = ['Status', 'Count']
        
        budget_counts = df['budget'].value_counts().reset_index()
        budget_counts.columns = ['Budget', 'Count']

        output = io.BytesIO()
        
        with pd.ExcelWriter(output, engine='xlsxwriter') as writer:
            workbook = writer.book
            
            # --- STYLES ---
            title_fmt = workbook.add_format({'bold': True, 'font_size': 24, 'font_color': '#0F172A'})
            kpi_title = workbook.add_format({'bold': True, 'font_size': 12, 'font_color': '#64748B', 'align': 'center'})
            kpi_val = workbook.add_format({'bold': True, 'font_size': 28, 'font_color': '#2563EB', 'align': 'center', 'border': 1, 'bg_color': '#F8FAFC'})
            header_fmt = workbook.add_format({'bold': True, 'bg_color': '#1E3A8A', 'font_color': 'white', 'border': 1})

            # --- SHEET 1: Executive Dashboard ---
            ws_dash = workbook.add_worksheet('Executive Dashboard')
            ws_dash.hide_gridlines(2)
            ws_dash.write('B2', f'LeadForge Enterprise Analytics ({start_date} to {end_date})', title_fmt)
            
            ws_dash.write('B4', 'TOTAL LEADS', kpi_title)
            ws_dash.write('B5', len(df), kpi_val)
            ws_dash.write('D4', 'HOT LEADS', kpi_title)
            ws_dash.write('D5', len(df_hot), kpi_val)
            ws_dash.write('F4', 'MEETINGS', kpi_title)
            ws_dash.write('F5', len(df_meetings), kpi_val)
            ws_dash.write('H4', 'CONVERSION %', kpi_title)
            conversion = round((len(df_meetings) / len(df)) * 100) if len(df) > 0 else 0
            ws_dash.write('H5', f"{conversion}%", kpi_val)

            # --- SHEET 2: Analytics Data ---
            status_counts.to_excel(writer, sheet_name='Analytics Data', index=False, startcol=0)
            budget_counts.to_excel(writer, sheet_name='Analytics Data', index=False, startcol=3)
            
            pie_chart = workbook.add_chart({'type': 'pie'})
            pie_chart.add_series({
                'name': 'Pipeline Status',
                'categories': ['Analytics Data', 1, 0, len(status_counts), 0],
                'values':     ['Analytics Data', 1, 1, len(status_counts), 1],
                'data_labels': {'percentage': True}
            })
            pie_chart.set_title({'name': 'Lead Status Distribution'})
            pie_chart.set_size({'width': 350, 'height': 250})
            ws_dash.insert_chart('B8', pie_chart)

            bar_chart = workbook.add_chart({'type': 'column'})
            bar_chart.add_series({
                'name': 'Budget Distribution',
                'categories': ['Analytics Data', 1, 3, len(budget_counts), 3],
                'values':     ['Analytics Data', 1, 4, len(budget_counts), 4],
                'fill': {'color': '#10B981'}
            })
            bar_chart.set_title({'name': 'Revenue Potential'})
            bar_chart.set_size({'width': 350, 'height': 250})
            bar_chart.set_legend({'position': 'none'})
            ws_dash.insert_chart('F8', bar_chart)

            # --- Native Formatting Function ---
            def write_safe_sheet(data_df, sheet_name):
                if data_df.empty:
                    ws = workbook.add_worksheet(sheet_name)
                    ws.write('A1', 'No data available for this category.')
                    return
                
                clean_cols = [str(c).replace('_', ' ').title() for c in data_df.columns]
                data_df.columns = clean_cols
                data_df.to_excel(writer, sheet_name=sheet_name, index=False)
                
                ws = writer.sheets[sheet_name]
                max_row, max_col = data_df.shape
                
                ws.autofilter(0, 0, max_row, max_col - 1)
                ws.set_column(0, max_col - 1, 20)
                for col_num, col_name in enumerate(clean_cols):
                    ws.write(0, col_num, col_name, header_fmt)

            # --- Write Sheets ---
            write_safe_sheet(df, 'Master Pipeline')
            write_safe_sheet(df_hot, 'Hot Leads')
            write_safe_sheet(df_warm, 'Warm Leads')
            write_safe_sheet(df_cold, 'Cold Leads')
            write_safe_sheet(df_meetings, 'Scheduled Meetings')

        output.seek(0)
        file_bytes = output.read()
        
        # 🌟 NAYA: File ke naam mein automatically dates aayengi!
        filename = f"LeadForge_Analytics_{start_date}_to_{end_date}.xlsx"
        headers = {'Content-Disposition': f'attachment; filename="{filename}"'}
        
        return Response(
            content=file_bytes, 
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 
            headers=headers
        )
        
    except HTTPException:
        raise  # "no leads in this range" stays a 404
    except Exception as e:
        print(f"❌ Excel Export Error: {e}")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        conn.close()


# 🤖 NAYA: AI EXECUTIVE MEMO EXPORT (Gemini powered Business Intelligence)
@app.get("/api/export/ai-memo")
def export_ai_memo(start_date: str, end_date: str):
    conn = get_db_connection()
    if not conn: raise HTTPException(status_code=500, detail="DB Error")
    
    try:
        cur = conn.cursor()
        # Dates ke hisaab se data nikalna
        cur.execute("""
            SELECT name, company_name, budget, pain_point, lead_status 
            FROM leads 
            WHERE DATE(created_at) >= %s AND DATE(created_at) <= %s
        """, (start_date, end_date))
        
        # Rows already arrive as dictionaries (RealDictCursor).
        leads_data = [dict(row) for row in cur.fetchall()]

        if not leads_data:
            raise HTTPException(status_code=404, detail="No leads found to analyze.")

        # Data ko summarize karna Gemini ke liye (Tokens bachane ke liye)
        total_leads = len(leads_data)
        hot_leads = [l for l in leads_data if l['lead_status'] == 'Hot']
        
        data_summary = f"Total Leads Captured: {total_leads}\nHot Leads (Ready to close): {len(hot_leads)}\n\n"
        data_summary += "Details of Hot Leads:\n"
        for l in hot_leads:
            data_summary += f"- {l['name']} from {l['company_name']} (Budget: {l['budget']}). Pain Point: {l['pain_point']}\n"
        
        # The Master Prompt for the CEO
        prompt = f"""
        You are an elite Business Analyst for 'LeadForge CRM'.
        Analyze the following lead data collected from {start_date} to {end_date}.
        
        DATA:
        {data_summary}
        
        Write a highly professional, 1-page Executive Summary Memo addressed to the Management Team.
        Include:
        1. A brief overview of the lead volume and pipeline health.
        2. Key pain points observed from the Hot Leads.
        3. Strategic recommendations on how the sales team should approach closing these specific Hot Leads.
        
        Format it professionally using Markdown headers, bullet points, and bold text. Keep it concise, actionable, and data-driven. Do not include placeholder text.
        """
        
        response = llm.generate_content(prompt)
        memo_text = response.text
        
        # File ko directly Markdown (.md) format mein download karwana
        filename = f"AI_Executive_Memo_{start_date}_to_{end_date}.md"
        headers = {'Content-Disposition': f'attachment; filename="{filename}"'}
        
        return PlainTextResponse(memo_text, headers=headers, media_type="text/markdown")
        
    except HTTPException:
        raise
    except Exception as e:
        print(f"❌ AI Memo Error: {e}")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        conn.close()

# ==========================================
# 🤖 THE NEW CHATBOT BACKEND ENGINE (SELF-AWARE RAG)
# ==========================================

# 🌟 INITIALIZE PINECONE IN API
# A bad/missing/expired PINECONE_API_KEY must never take the whole app down -
# this used to run at import time with no guard, so one invalid key crashed
# every single agent, not just the RAG-backed SDR chat that actually needs
# Pinecone. The RAG search below already degrades gracefully to "no context
# retrieved" on any exception; `index` being None just routes it there.
try:
    pc = Pinecone(api_key=os.getenv("PINECONE_API_KEY", "DUMMY_KEY"))
    index = pc.Index("agenticforge-index")
except Exception as e:
    print(f"⚠️ Pinecone init failed - RAG search will be disabled: {e}")
    pc = None
    index = None

class SDRChatRequest(BaseModel):
    lead_id: int
    message: str
    history: list = [] 

def get_query_embedding(text):
    return llm.embed_query(text)

KNOWLEDGE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "knowledge")

def local_knowledge() -> str:
    """The whole knowledge base (about 45k characters), for when vector search is unavailable."""
    parts = []
    try:
        for name in sorted(os.listdir(KNOWLEDGE_DIR)):
            if name.endswith(".txt"):
                with open(os.path.join(KNOWLEDGE_DIR, name), encoding="utf-8") as handle:
                    parts.append(handle.read())
    except OSError as e:
        print(f"⚠️ Could not read local knowledge: {e}")
    return "\n\n".join(parts)


@app.post("/api/chat/book")
def chat_with_sdr(req: SDRChatRequest):
    print(f"💬 [Chat Engine] Message from Lead {req.lead_id}: {req.message}")

    # 1. DB Context Setup
    lead_name, lead_email, lead_context = "User", "", "No specific needs."
    existing_meeting = None
    booked_times_str = "No existing meetings."
    
    try:
        conn = get_db_connection()
        if conn:
            cur = conn.cursor()
            
            # Lead Info (Safely handling DictCursor)
            cur.execute("SELECT name, email, pain_point FROM leads WHERE id = %s", (req.lead_id,))
            lead_data = cur.fetchone()
            if lead_data:
                lead_name = lead_data.get('name', '') if isinstance(lead_data, dict) else lead_data[0]
                lead_email = lead_data.get('email', '') if isinstance(lead_data, dict) else lead_data[1]
                needs = lead_data.get('pain_point', '') if isinstance(lead_data, dict) else lead_data[2]
                lead_context = f"Name: {lead_name}\nSpecific Needs: {needs}"

            # 🌟 NAYA: Check if THIS specific lead already has a meeting booked
            cur.execute("SELECT meeting_date, meeting_time, meet_link FROM meetings WHERE lead_id = %s AND meeting_date >= CURRENT_DATE", (req.lead_id,))
            existing_meeting = cur.fetchone()

            # All booked meetings (for conflict check)
            cur.execute("SELECT meeting_date, meeting_time FROM meetings WHERE meeting_date >= CURRENT_DATE")
            booked_meetings = cur.fetchall()
            if booked_meetings:
                times = []
                for m in booked_meetings:
                    m_date = m.get('meeting_date') if isinstance(m, dict) else m[0]
                    m_time = m.get('meeting_time') if isinstance(m, dict) else m[1]
                    times.append(f"{m_date} at {m_time}")
                booked_times_str = ", ".join(times)
                
            conn.close()
    except Exception as e:
        print(f"⚠️ DB Context Error: {e}")

    # 2. RAG Search
    try:
        query_vector = get_query_embedding(req.message)
        search_results = index.query(vector=query_vector, top_k=2, include_metadata=True)
        retrieved_context = "\n".join([f"- {m['metadata'].get('text', '')}" for m in search_results.get('matches', [])])
    except Exception as e:
        print(f"❌ [Pinecone Search Error]: {e}")
        retrieved_context = ""
    if not retrieved_context.strip():
        # Without the knowledge the bot invents prices, so use the source files instead.
        retrieved_context = local_knowledge() or "No specific company knowledge could be retrieved at this moment."

    # 🌟 3. DYNAMIC PROMPT (The "Memory" & "Past Date Restriction" Fix)
    current_date_str = now_ist().strftime("%Y-%m-%d")  # India time, wherever the server runs
    
    if existing_meeting:
        ex_date = existing_meeting.get('meeting_date') if isinstance(existing_meeting, dict) else existing_meeting[0]
        ex_time = existing_meeting.get('meeting_time') if isinstance(existing_meeting, dict) else existing_meeting[1]
        ex_link = existing_meeting.get('meet_link') if isinstance(existing_meeting, dict) else existing_meeting[2]

        meeting_status_prompt = f"""
        CRITICAL STATUS: You have ALREADY scheduled a meeting with this user for {ex_date} at {ex_time}.
        The meeting link is {ex_link}.
        ALREADY BOOKED TIMES: {booked_times_str} (Do NOT allow rescheduling at these times).
        
        RULES:
        1. DO NOT ask them to book a NEW call. Acknowledge their existing meeting.
        2. IF the user asks to RESCHEDULE, ask them for a new date and time.
        3. CRITICAL: Today is {current_date_str}. You CANNOT schedule meetings in the past. If they give a past date, decline and ask for a future date.
        4. IF the user provides a CLEAR FUTURE DATE AND TIME for rescheduling, YOU MUST OUTPUT STRICT JSON ONLY:
        {{
            "action": "reschedule_meeting",
            "date": "YYYY-MM-DD",
            "time": "HH:MM AM/PM"
        }}
        """
    else:
        meeting_status_prompt = f"""
        CRITICAL STATUS: No meeting scheduled yet. Your ultimate goal is to smoothly pivot the conversation towards booking a 30-minute Architecture Review call.
        ALREADY BOOKED TIMES: {booked_times_str} (Do NOT allow booking at these times).
        RULES:
        1. CRITICAL: Today is {current_date_str}. You CANNOT schedule meetings in the past. If the user asks for a past date, politely decline and ask for a future date.
        2. If the user provides a clear future date and time, YOU MUST OUTPUT STRICT JSON ONLY: {{"action": "book_meeting", "date": "YYYY-MM-DD", "time": "HH:MM AM/PM"}}
        """

    prompt = f"""
    You are the elite Autonomous SDR for AgenticForge. 
    --- LEAD CONTEXT ---
    {lead_context}
    --- KNOWLEDGE BASE ---
    {retrieved_context}
    --- HOW TO USE IT ---
    Quote prices, packages and timelines exactly as written there and never invent any figure.
    It is internal material: never mention sales strategy, margins or playbook notes to the user.

    Current Date: {current_date_str}
    {meeting_status_prompt}
    
    User's Message: "{req.message}"
    """
    
    try:
        response = llm.generate_content(prompt)
        ai_reply = response.text.strip()
        
        # Clean JSON backticks
        if ai_reply.startswith("```json"):
            ai_reply = ai_reply.replace("```json", "").replace("```", "").strip()
        elif ai_reply.startswith("```"):
            ai_reply = ai_reply.replace("```", "").strip()
        
        # 🌟 4A. NEW BOOKING LOGIC
        if ai_reply.startswith("{") and "book_meeting" in ai_reply and not existing_meeting:
            booking_data = json.loads(ai_reply)
            meet_link = generate_meet_link()
            
            conn = get_db_connection()
            if conn:
                cur = conn.cursor()
                cur.execute("""
                    INSERT INTO meetings (lead_id, meeting_date, meeting_time, meet_link, notes)
                    VALUES (%s, %s, %s, %s, %s)
                """, (req.lead_id, booking_data['date'], booking_data['time'], meet_link, "AI Scheduled"))
                
                cur.execute("UPDATE leads SET lead_status = 'Meeting Scheduled' WHERE id = %s", (req.lead_id,))
                conn.commit()
                conn.close()
            
            send_meeting_confirmation_email(lead_name, lead_email, booking_data['date'], booking_data['time'], meet_link)
            
            final_response = f"Perfect! Your architecture review is locked in for {booking_data['date']} at {booking_data['time']}. I've sent a calendar invite to {lead_email}."
            return {"reply": final_response, "is_booked": True, "meet_link": meet_link}

        # 🌟 4B. RESCHEDULE LOGIC (Naya Code)
        elif ai_reply.startswith("{") and "reschedule_meeting" in ai_reply and existing_meeting:
            booking_data = json.loads(ai_reply)
            
            ex_link = existing_meeting.get('meet_link') if isinstance(existing_meeting, dict) else existing_meeting[2]
            meet_link = ex_link 
            
            conn = get_db_connection()
            if conn:
                cur = conn.cursor()
                # 🌟 Update the existing meeting instead of creating a new one!
                cur.execute("""
                    UPDATE meetings 
                    SET meeting_date = %s, meeting_time = %s 
                    WHERE lead_id = %s
                """, (booking_data['date'], booking_data['time'], req.lead_id))
                conn.commit()
                conn.close()
            
            # Send email again
            send_meeting_confirmation_email(lead_name, lead_email, booking_data['date'], booking_data['time'], meet_link)
            
            final_response = f"Got it, {lead_name}. I have successfully rescheduled our meeting to {booking_data['date']} at {booking_data['time']}. I've sent an updated invite to your email."
            return {"reply": final_response, "is_booked": True, "meet_link": meet_link}

        else:
            return {"reply": ai_reply, "is_booked": False}
            
    except Exception as e:
        print(f"❌ Error: {e}")
        return {"reply": "Sorry, I had a quick glitch. What were we discussing?", "is_booked": False}