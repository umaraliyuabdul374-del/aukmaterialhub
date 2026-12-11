require('dotenv').config();
const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3000;
const CLASS_REP_CODE = process.env.CLASS_REP_CODE || 'ALQALAM-REP-2026';

const publicDir = path.join(__dirname, 'public');
const uploadsDir = path.join(__dirname, 'uploads');
const dataDir = path.join(__dirname, 'data');
const usersFile = path.join(dataDir, 'users.json');
const materialsFile = path.join(dataDir, 'materials.json');

[publicDir, uploadsDir, dataDir].forEach((dir) => fs.mkdirSync(dir, { recursive: true }));

app.use(cors());
app.use(express.json());
app.use(express.static(publicDir));
app.use('/uploads', express.static(uploadsDir));

function readJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, filePath);
}

function hashPassword(password) {
  return crypto.createHash('sha256').update(String(password)).digest('hex');
}

// ---------- Student Auth Routes ----------
app.post('/api/auth/register', (req, res) => {
  const { regNumber, fullName, department, password } = req.body || {};
  if (!regNumber || !fullName || !department || !password) {
    return res.status(400).json({ error: 'Registration number, full name, department, and password are required.' });
  }

  const users = readJson(usersFile, []);
  const cleanReg = String(regNumber).trim().toUpperCase();

  if (users.some((u) => u.regNumber === cleanReg)) {
    return res.status(409).json({ error: 'An account with this registration number already exists.' });
  }

  const newUser = {
    id: crypto.randomUUID(),
    regNumber: cleanReg,
    fullName: String(fullName).trim(),
    department: String(department).trim(),
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString()
  };

  users.push(newUser);
  writeJson(usersFile, users);

  res.status(201).json({
    user: {
      regNumber: newUser.regNumber,
      fullName: newUser.fullName,
      department: newUser.department
    }
  });
});

app.post('/api/auth/login', (req, res) => {
  const { regNumber, password } = req.body || {};
  const users = readJson(usersFile, []);
  const cleanReg = String(regNumber || '').trim().toUpperCase();
  const user = users.find((u) => u.regNumber === cleanReg && u.passwordHash === hashPassword(password));

  if (!user) {
    return res.status(401).json({ error: 'Invalid registration number or password.' });
  }

  res.json({
    user: {
      regNumber: user.regNumber,
      fullName: user.fullName,
      department: user.department
    }
  });
});

app.post('/api/auth/email-login', (req, res) => {
  const { email, provider } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email or Gmail address.' });
  }

  res.json({
    user: {
      regNumber: cleanEmail,
      fullName: cleanEmail.split('@')[0],
      department: '',
      authMethod: provider || 'email'
    }
  });
});

// ---------- Class Rep PDF Upload ----------
const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, uploadsDir),
  filename: (_, file, cb) => {
    const safeName = file.originalname.replace(/[^A-Za-z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${safeName}`);
  }
});

const upload = multer({
  storage,
  fileFilter: (_, file, cb) => {
    const isPdf = file.mimetype === 'application/pdf' || /\.pdf$/i.test(file.originalname);
    cb(isPdf ? null : new Error('Only PDF files are allowed.'), isPdf);
  },
  limits: { fileSize: 20 * 1024 * 1024 } // 20MB max
});

app.post('/api/rep/upload', upload.single('pdfFile'), (req, res) => {
  const { repCode, repName, department, level, courseCode, title } = req.body || {};

  if (String(repCode || '').trim() !== CLASS_REP_CODE) {
    if (req.file) fs.unlink(req.file.path, () => {});
    return res.status(403).json({ error: 'Invalid Class Rep access code.' });
  }

  if (!req.file) {
    return res.status(400).json({ error: 'Please attach a PDF file.' });
  }

  if (!department || !level || !courseCode) {
    return res.status(400).json({ error: 'Department, level, and course are required.' });
  }

  const materials = readJson(materialsFile, []);
  const record = {
    id: crypto.randomUUID(),
    title: String(title || req.file.originalname).trim(),
    fileName: req.file.filename,
    fileUrl: `/uploads/${req.file.filename}`,
    department: String(department).trim(),
    level: String(level).trim(),
    courseCode: String(courseCode).trim(),
    uploadedBy: String(repName || 'Class Rep').trim(),
    uploadedAt: new Date().toISOString()
  };

  materials.push(record);
  writeJson(materialsFile, materials);

  res.status(201).json({ success: true, material: record });
});

app.get('/api/materials', (req, res) => {
  const { department, level, course } = req.query;
  const materials = readJson(materialsFile, []);

  const filtered = materials.filter((m) => {
    if (department && m.department.toLowerCase() !== String(department).toLowerCase()) return false;
    if (level && !String(m.level).includes(String(level).replace(/\D/g, ''))) return false;
    if (course && !m.courseCode.toLowerCase().includes(String(course).toLowerCase())) return false;
    return true;
  });

  res.json({ materials: filtered });
});

app.listen(PORT, () => {
  console.log(`Al-Qalam Material Hub v2 running at http://localhost:${PORT}`);
});