const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFile } = require('child_process');

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const DATA_DIR = path.join(__dirname, 'data');
const AUDIO_DIR = path.join(DATA_DIR, 'audio');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');

for (const dir of [DATA_DIR, AUDIO_DIR]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}
if (!fs.existsSync(HISTORY_FILE)) fs.writeFileSync(HISTORY_FILE, '[]');

app.use('/audio', express.static(AUDIO_DIR));

function readHistory() {
  try {
    return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
  } catch (e) {
    return [];
  }
}

function writeHistory(list) {
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(list, null, 2));
}

function convertToWav(mp3Path, wavPath) {
  return new Promise((resolve, reject) => {
    execFile('ffmpeg', ['-y', '-i', mp3Path, wavPath], (err) => {
      if (err) return reject(err);
      resolve();
    });
  });
}

// POST /api/tts  body: { apiKey, text, voiceId, modelId, languageCode, format }
app.post('/api/tts', async (req, res) => {
  const { apiKey, text, voiceId, modelId, languageCode, format } = req.body || {};

  if (!apiKey) return res.status(400).json({ error: 'ElevenLabs API kaliti kerak.' });
  if (!text) return res.status(400).json({ error: "Matn bo'sh bo'lmasligi kerak." });
  if (!voiceId) return res.status(400).json({ error: 'Ovoz tanlanmagan.' });

  const wantWav = format === 'wav';

  try {
    const body = {
      text,
      model_id: modelId || 'eleven_multilingual_v2',
      voice_settings: {
        stability: 0.5,
        similarity_boost: 0.75,
      },
    };
    if (languageCode) body.language_code = languageCode;

    const elResponse = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
          'Content-Type': 'application/json',
          Accept: 'audio/mpeg',
        },
        body: JSON.stringify(body),
      }
    );

    if (!elResponse.ok) {
      let detail = '';
      try {
        const errJson = await elResponse.json();
        detail = errJson?.detail?.message || JSON.stringify(errJson);
      } catch (e) {
        detail = await elResponse.text();
      }
      return res
        .status(elResponse.status)
        .json({ error: `ElevenLabs xatosi: ${detail || elResponse.statusText}` });
    }

    const arrayBuffer = await elResponse.arrayBuffer();
    const mp3Buffer = Buffer.from(arrayBuffer);

    // Save to history + disk
    const id = crypto.randomBytes(8).toString('hex');
    const mp3Path = path.join(AUDIO_DIR, `${id}.mp3`);
    fs.writeFileSync(mp3Path, mp3Buffer);

    let finalBuffer = mp3Buffer;
    let contentType = 'audio/mpeg';
    let audioUrl = `/audio/${id}.mp3`;

    if (wantWav) {
      const wavPath = path.join(AUDIO_DIR, `${id}.wav`);
      try {
        await convertToWav(mp3Path, wavPath);
        finalBuffer = fs.readFileSync(wavPath);
        contentType = 'audio/wav';
        audioUrl = `/audio/${id}.wav`;
      } catch (e) {
        console.error('WAV konvertatsiya xatosi, MP3 qaytarilmoqda:', e.message);
      }
    }

    const history = readHistory();
    history.unshift({
      id,
      text: text.slice(0, 500),
      voiceId,
      voiceName: req.body.voiceName || '',
      languageCode: languageCode || '',
      format: contentType === 'audio/wav' ? 'wav' : 'mp3',
      audioUrl,
      createdAt: new Date().toISOString(),
    });
    writeHistory(history.slice(0, 100)); // keep last 100

    res.set('Content-Type', contentType);
    res.set('X-Audio-Id', id);
    res.send(finalBuffer);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server xatosi: so'rovni bajarib bo'lmadi." });
  }
});

// GET /api/voices  - fetch available voices for the given key (passed as header)
app.get('/api/voices', async (req, res) => {
  const apiKey = req.header('xi-api-key');
  if (!apiKey) return res.status(400).json({ error: 'API kalit kerak.' });

  try {
    const elResponse = await fetch('https://api.elevenlabs.io/v1/voices', {
      headers: { 'xi-api-key': apiKey },
    });
    if (!elResponse.ok) {
      return res
        .status(elResponse.status)
        .json({ error: "Ovozlar ro'yxatini olib bo'lmadi." });
    }
    const data = await elResponse.json();
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server xatosi.' });
  }
});

// GET /api/history - list generation history
app.get('/api/history', (req, res) => {
  res.json(readHistory());
});

// DELETE /api/history/:id - remove one history entry + its audio files
app.delete('/api/history/:id', (req, res) => {
  const { id } = req.params;
  const history = readHistory();
  const idx = history.findIndex((h) => h.id === id);
  if (idx === -1) return res.status(404).json({ error: 'Topilmadi.' });

  for (const ext of ['mp3', 'wav']) {
    const p = path.join(AUDIO_DIR, `${id}.${ext}`);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
  history.splice(idx, 1);
  writeHistory(history);
  res.json({ ok: true });
});

// DELETE /api/history - clear all history
app.delete('/api/history', (req, res) => {
  const history = readHistory();
  for (const h of history) {
    for (const ext of ['mp3', 'wav']) {
      const p = path.join(AUDIO_DIR, `${h.id}.${ext}`);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  }
  writeHistory([]);
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`TTS server http://localhost:${PORT} portida ishlamoqda`);
});
