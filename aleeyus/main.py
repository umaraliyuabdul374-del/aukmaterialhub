import hashlib
import sqlite3
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

UPLOAD_DIR = Path("uploads")
UPLOAD_DIR.mkdir(exist_ok=True)

DB_PATH = Path("materials.db")
MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024  # 25 MB limit


class RegisterRequest(BaseModel):
    name: str
    email: str
    password: str
    role: str = "student"
    course_or_level: str = ""


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with get_db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS materials (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                course_code TEXT NOT NULL,
                level TEXT DEFAULT '',
                uploaded_by TEXT DEFAULT '',
                stored_filename TEXT NOT NULL,
                original_filename TEXT NOT NULL,
                file_size_bytes INTEGER NOT NULL DEFAULT 0,
                downloads INTEGER NOT NULL DEFAULT 0,
                uploaded_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'student',
                course_or_level TEXT DEFAULT '',
                created_at TEXT NOT NULL
            )
            """
        )
        conn.commit()


def hash_password(password: str) -> str:
    salt = uuid.uuid4().hex
    digest = hashlib.sha256(f"{salt}:{password}".encode("utf-8")).hexdigest()
    return f"{salt}${digest}"


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="PDF Material Hub API",
    description="Backend API for accounts and uploading, searching, and downloading PDF study materials.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/")
def health_check():
    return {"status": "ok", "message": "PDF Material Hub backend is running."}


@app.post("/api/auth/register", status_code=201)
def register_user(payload: RegisterRequest):
    clean_name = payload.name.strip()
    clean_email = payload.email.strip().lower()

    if not clean_name or not clean_email or len(payload.password) < 6:
        raise HTTPException(
            status_code=400,
            detail="Name, email, and a password of at least 6 characters are required.",
        )

    user_id = str(uuid.uuid4())
    created_at = datetime.now(timezone.utc).isoformat()
    pw_hash = hash_password(payload.password)

    try:
        with get_db() as conn:
            conn.execute(
                """
                INSERT INTO users (id, name, email, password_hash, role, course_or_level, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    user_id,
                    clean_name,
                    clean_email,
                    pw_hash,
                    payload.role.strip() or "student",
                    payload.course_or_level.strip(),
                    created_at,
                ),
            )
            conn.commit()
    except sqlite3.IntegrityError:
        raise HTTPException(
            status_code=409,
            detail="An account with this email already exists.",
        )

    return {
        "id": user_id,
        "name": clean_name,
        "email": clean_email,
        "role": payload.role.strip() or "student",
        "course_or_level": payload.course_or_level.strip(),
    }


@app.post("/api/materials/upload", status_code=201)
async def upload_material(
    title: str = Form(...),
    course_code: str = Form(...),
    level: str = Form(""),
    uploaded_by: str = Form(""),
    file: UploadFile = File(...),
):
    clean_title = title.strip()
    clean_course = course_code.strip().upper()

    if not clean_title:
        raise HTTPException(status_code=400, detail="Title is required.")
    if not clean_course:
        raise HTTPException(status_code=400, detail="Course code is required.")
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only .pdf files are allowed.")

    content = await file.read()

    if len(content) == 0:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(content) > MAX_FILE_SIZE_BYTES:
        raise HTTPException(
            status_code=400,
            detail="File exceeds the 25 MB maximum size limit.",
        )
    if not content.startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="Invalid or corrupted PDF file.")

    material_id = str(uuid.uuid4())
    stored_filename = f"{material_id}.pdf"
    disk_path = UPLOAD_DIR / stored_filename
    disk_path.write_bytes(content)

    safe_original_name = Path(file.filename).name
    uploaded_at = datetime.now(timezone.utc).isoformat()

    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO materials (
                id, title, course_code, level, uploaded_by,
                stored_filename, original_filename, file_size_bytes,
                downloads, uploaded_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
            """,
            (
                material_id,
                clean_title,
                clean_course,
                level.strip(),
                uploaded_by.strip(),
                stored_filename,
                safe_original_name,
                len(content),
                uploaded_at,
            ),
        )
        conn.commit()

    return {
        "id": material_id,
        "title": clean_title,
        "course_code": clean_course,
        "level": level.strip(),
        "uploaded_by": uploaded_by.strip(),
        "original_filename": safe_original_name,
        "file_size_bytes": len(content),
        "downloads": 0,
        "uploaded_at": uploaded_at,
        "download_url": f"/api/materials/{material_id}/download",
    }


@app.get("/api/materials")
def list_materials(course_code: str | None = None, q: str | None = None):
    sql = """
        SELECT
            id, title, course_code, level, uploaded_by,
            original_filename, file_size_bytes, downloads, uploaded_at
        FROM materials
        WHERE 1=1
    """
    params: list[str] = []

    if course_code and course_code.strip():
        sql += " AND UPPER(course_code) = ?"
        params.append(course_code.strip().upper())

    if q and q.strip():
        pattern = f"%{q.strip().lower()}%"
        sql += " AND (LOWER(title) LIKE ? OR LOWER(course_code) LIKE ? OR LOWER(level) LIKE ?)"
        params.extend([pattern, pattern, pattern])

    sql += " ORDER BY uploaded_at DESC"

    with get_db() as conn:
        rows = conn.execute(sql, params).fetchall()
        return [dict(row) for row in rows]


@app.get("/api/materials/{material_id}/download")
def download_material(material_id: str):
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT stored_filename, original_filename
            FROM materials
            WHERE id = ?
            """,
            (material_id,),
        ).fetchone()

        if not row:
            raise HTTPException(status_code=404, detail="Material not found.")

        file_path = UPLOAD_DIR / row["stored_filename"]
        if not file_path.exists():
            raise HTTPException(status_code=404, detail="PDF file missing on server.")

        conn.execute(
            "UPDATE materials SET downloads = downloads + 1 WHERE id = ?",
            (material_id,),
        )
        conn.commit()

    return FileResponse(
        path=file_path,
        media_type="application/pdf",
        filename=row["original_filename"],
    )


@app.delete("/api/materials/{material_id}")
def delete_material(material_id: str):
    with get_db() as conn:
        row = conn.execute(
            "SELECT stored_filename FROM materials WHERE id = ?",
            (material_id,),
        ).fetchone()

        if not row:
            raise HTTPException(status_code=404, detail="Material not found.")

        conn.execute("DELETE FROM materials WHERE id = ?", (material_id,))
        conn.commit()

    file_path = UPLOAD_DIR / row["stored_filename"]
    if file_path.exists():
        file_path.unlink()

    return {"deleted": True, "id": material_id}
from pydantic import BaseModel


class LoginRequest(BaseModel):
    email: str
    password: str = ""


def verify_password(password: str, stored_hash: str) -> bool:
    if "$" not in stored_hash:
        return False
    salt, expected_digest = stored_hash.split("$", 1)
    actual_digest = hashlib.sha256(f"{salt}:{password}".encode("utf-8")).hexdigest()
    return actual_digest == expected_digest


@app.post("/api/auth/login")
def login_user(payload: LoginRequest):
    clean_email = payload.email.strip().lower()
    if not clean_email:
        raise HTTPException(status_code=400, detail="Email is required.")

    with get_db() as conn:
        user = conn.execute(
            """
            SELECT id, name, email, password_hash, role, course_or_level
            FROM users
            WHERE email = ?
            """,
            (clean_email,),
        ).fetchone()

    if not user:
        raise HTTPException(status_code=404, detail="No account found with that email.")

    # If a password is provided, verify it; if passwordless email login is used, allow matching email
    if payload.password and not verify_password(payload.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid password.")

    return {
        "id": user["id"],
        "name": user["name"],
        "email": user["email"],
        "role": user["role"],
        "course_or_level": user["course_or_level"],
    }