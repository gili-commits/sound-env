import dotenv from 'dotenv';
dotenv.config({ override: true });
import express from 'express';
import multer from 'multer';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const upload = multer({ dest: 'uploads/' });

app.use(express.json());
app.use(express.static('public'));

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const openai = new OpenAI({ 
  apiKey: process.env.GROQ_API_KEY,
  baseURL: 'https://api.groq.com/openai/v1'
});

// SQLite
const db = new Database('memories.db');
db.exec(`
  CREATE TABLE IF NOT EXISTS memories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transcription TEXT,
    analysis TEXT,
    user_feedback TEXT,
    environment_label TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

// ניתוח הקלטה
app.post('/analyze', upload.single('audio'), async (req, res) => {
  const filePath = req.file.path;
  const mimeToExt = {
    'audio/webm': '.webm',
    'audio/mp4': '.m4a',
    'audio/x-m4a': '.m4a',
    'audio/mp4a-latm': '.m4a',
    'audio/aac': '.m4a',
    'audio/mpeg': '.mp3',
    'audio/ogg': '.ogg',
    'audio/wav': '.wav',
    'audio/flac': '.flac',
    'audio/opus': '.opus',
  };
  const ext = mimeToExt[req.file.mimetype] || path.extname(req.file.originalname) || '.webm';
  const namedPath = filePath + ext;
  fs.renameSync(filePath, namedPath);

  try {
    // שלב 1: תמלול עם Whisper
    const transcription = await openai.audio.transcriptions.create({
      file: fs.createReadStream(namedPath),
      model: 'whisper-large-v3',
      response_format: 'verbose_json',
    });

    const rawText = transcription.text || '';

    // שלב 2: שליפת זיכרונות קודמים
    const memories = db.prepare(`
      SELECT transcription, analysis, user_feedback, environment_label
      FROM memories
      WHERE user_feedback IS NOT NULL
      ORDER BY created_at DESC
      LIMIT 8
    `).all();

    const memoryContext = memories.length
      ? memories.map(m =>
          `הקלטה: "${m.transcription}"\nניתוח: ${m.analysis}\nמה למדתי: ${m.user_feedback}${m.environment_label ? `\nתווית: ${m.environment_label}` : ''}`
        ).join('\n\n---\n\n')
      : 'אין זיכרונות עדיין.';

    // שלב 3: ניתוח עם Claude
    const response = await anthropic.messages.create({
      model: 'claude-haiku-4-5',
      max_tokens: 600,
      system: `אתה מנתח סביבות קוליות. תמלול Whisper מכיל את כל הצלילים שנקלטו — לא רק דיבור.
      
למדת מהמשתמש בעבר:
${memoryContext}

נתח את הסביבה בעברית. כלול:
1. סוג הסביבה הסבירה
2. רמת רעש / אנרגיה
3. מה הצלילים מרמזים על הפעילות או המקום
4. אם רלוונטי — השווה לסביבות שלמדת בעבר

היה ספציפי וקצר (3-5 משפטים).`,
      messages: [{
        role: 'user',
        content: `תמלול Whisper: "${rawText}"\n\nנתח את הסביבה.`
      }]
    });

    const analysis = response.content[0].text;

    // שלב 4: שמור רשומה
    const result = db.prepare(`
      INSERT INTO memories (transcription, analysis) VALUES (?, ?)
    `).run(rawText, analysis);

    fs.unlinkSync(namedPath);
    res.json({ transcription: rawText, analysis, recordId: result.lastInsertRowid });

  } catch (err) {
    if (fs.existsSync(namedPath)) fs.unlinkSync(namedPath);
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// שמירת פידבק
app.post('/feedback', (req, res) => {
  const { recordId, user_feedback, environment_label } = req.body;
  db.prepare(`
    UPDATE memories SET user_feedback = ?, environment_label = ? WHERE id = ?
  `).run(user_feedback, environment_label, recordId);
  res.json({ ok: true });
});

// היסטוריה
app.get('/history', (req, res) => {
  const rows = db.prepare(`
    SELECT * FROM memories ORDER BY created_at DESC LIMIT 20
  `).all();
  res.json(rows);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`פועל על פורט ${PORT}`));
