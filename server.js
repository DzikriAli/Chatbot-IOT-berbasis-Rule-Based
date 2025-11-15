// server.js
// Node.js + Express backend untuk SOBAT-IoT chatbot
// Requirements: node (v14+), npm install express cors

const express = require('express');
const path = require('path');
const fs = require('fs').promises;
const cors = require('cors');

const app = express();
app.use(cors()); // aktifkan jika akses cross-origin (bisa di-nonaktifkan jika tidak perlu)
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

const DATA_PATH = path.join(__dirname, 'data.json');
const HISTORY_PATH = path.join(__dirname, 'history.json');

// util: baca data.json
async function loadData() {
  try {
    const raw = await fs.readFile(DATA_PATH, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    console.error('Gagal baca data.json:', err);
    return { meta: {}, qa: [] };
  }
}

// util: simpan data.json (dipakai pada /api/add)
async function saveData(obj) {
  await fs.writeFile(DATA_PATH, JSON.stringify(obj, null, 2), 'utf8');
}

// util: append history ke file history.json
async function appendHistory(payload) {
  try {
    let existing = [];
    try {
      const raw = await fs.readFile(HISTORY_PATH, 'utf8');
      existing = JSON.parse(raw);
      if (!Array.isArray(existing)) existing = [];
    } catch (e) {
      existing = [];
    }
    existing.push(payload);
    await fs.writeFile(HISTORY_PATH, JSON.stringify(existing, null, 2), 'utf8');
    return true;
  } catch (err) {
    console.error('Gagal menyimpan history:', err);
    return false;
  }
}

// util: normalize text
function normalize(s) {
  return String(s || '').toLowerCase().replace(/[^\w\s]/gi, '').trim();
}

// simple keyword matching scoring
function findBestMatch(msg, qaList) {
  const user = normalize(msg);
  const tokens = user.split(/\s+/).filter(Boolean);
  let best = null;
  let bestScore = 0;

  qaList.forEach(item => {
    let score = 0;
    const kws = (item.keywords || []).map(k => normalize(k));
    // full keyword matches
    kws.forEach(k => {
      if (k && tokens.includes(k)) score += 1;
    });
    // partial question token matches (lower weight)
    const qtokens = normalize(item.question || '').split(/\s+/).filter(Boolean);
    qtokens.forEach(t => {
      if (t && tokens.includes(t)) score += 0.5;
    });
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  });

  return { best, bestScore };
}

// GET all QA (for debugging)
app.get('/api/qa', async (req, res) => {
  const data = await loadData();
  return res.json({ ok: true, qa: data.qa || [] });
});

// POST /api/query { message: "..." }
app.post('/api/query', async (req, res) => {
  try {
    const { message } = req.body;
    if (!message || !String(message).trim()) {
      return res.status(400).json({ error: 'message required' });
    }

    const data = await loadData();
    const qa = data.qa || [];

    const { best, bestScore } = findBestMatch(message, qa);

    // threshold: minimal score 1 => at least one exact keyword match
    if (best && bestScore >= 1) {
      return res.json({ answer: best.answer, matchedId: best.id });
    }

    // no strong match -> provide suggestions (top 5 by simple token overlap)
    // compute simple similarity counts for suggestions
    const suggestions = qa
      .map(item => {
        const a = normalize(item.question || '');
        const common = a.split(/\s+/).filter(w => normalize(message).includes(w)).length;
        return { id: item.id, question: item.question, score: common };
      })
      .filter(x => x.score > 0)
      .sort((a,b) => b.score - a.score)
      .slice(0,5);

    // If still empty, return first few FAQs as fallback
    if (suggestions.length === 0) {
      return res.json({
        answer: "Maaf, saya belum mengerti. Silakan coba kata kunci lain atau pilih dari FAQ berikut.",
        suggestions: qa.slice(0,6).map(x => ({ id: x.id, question: x.question }))
      });
    }

    return res.json({
      answer: "Maaf, saya belum cukup yakin. Mungkin maksud Anda:",
      suggestions
    });
  } catch (err) {
    console.error('/api/query error', err);
    return res.status(500).json({ error: 'internal_server_error' });
  }
});

// POST /api/add { question, answer, keywords: [] }  -> menambahkan Q/A (simple admin)
app.post('/api/add', async (req, res) => {
  try {
    const { question, answer, keywords } = req.body;
    if (!question || !answer) return res.status(400).json({ error: 'question & answer required' });

    const data = await loadData();
    const qa = data.qa || [];
    const nextId = qa.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
    const item = { id: nextId, question, answer, keywords: Array.isArray(keywords) ? keywords : [] };
    qa.push(item);
    data.qa = qa;
    await saveData(data);
    console.log('Added QA id=', nextId);
    return res.json({ ok: true, item });
  } catch (err) {
    console.error('/api/add error', err);
    return res.status(500).json({ error: 'save_failed' });
  }
});

// POST /api/history { history: [...] } -> append to history.json
app.post('/api/history', async (req, res) => {
  try {
    const { history } = req.body;
    if (!Array.isArray(history)) return res.status(400).json({ error: 'history should be array' });
    const payload = { saved_at: new Date().toISOString(), history };
    const ok = await appendHistory(payload);
    if (!ok) return res.status(500).json({ error: 'save_failed' });
    return res.json({ ok: true, saved_at: payload.saved_at });
  } catch (err) {
    console.error('/api/history error', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// health
app.get('/api/ping', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));

// fallback: serve index.html for SPA routing
app.use((req, res, next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api/')) {
    return res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }
  next();
});



const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server berjalan di http://localhost:${PORT} (port ${PORT})`);
  console.log('Endpoints: POST /api/query  GET /api/qa  POST /api/add  POST /api/history  GET /api/ping');
});
