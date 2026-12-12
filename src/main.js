// Poker-Coach Live – Kamera, Aufnahme, Änderungserkennung, Sprache und UI.
import { MODELS, analyzeTable, buildSystemPrompt, createClient, estimateCostUSD, CoachError } from "./coach.js";

const $ = (id) => document.getElementById(id);
const SETTINGS_KEY = "pokercoach.settings.v1";
const APIKEY_KEY = "pokercoach.apikey.v1";

const MAX_IMAGE_SIDE = 1568; // gute Kartenlesbarkeit bei vertretbaren Kosten
const THUMB_W = 96;
const THUMB_H = 54;
const SAMPLE_MS = 400;
const MAX_PENDING_MS = 8000; // spätestens nach 8 s Unruhe trotzdem analysieren
const TRANSCRIPT_WINDOW_MS = 90_000;
const SENSITIVITY = { low: 0.012, mid: 0.006, high: 0.003 };
const TRIGGER_WORDS = /\b(coach|couch|kotsch|coatch|was soll ich|was mach(e)? ich|was jetzt|tipp)\b/i;

const ACTION_LABEL = {
  FOLD: "Fold", CHECK: "Check", CALL: "Call", BET: "Bet", RAISE: "Raise", ALL_IN: "All-in",
  CHECK_FOLD: "Check / Fold", CHECK_CALL: "Check / Call", WARTEN: "Warten", KARTEN_ZEIGEN: "Karten zeigen",
};
const STREET_LABEL = {
  preflop: "Preflop", flop: "Flop", turn: "Turn", river: "River", showdown: "Showdown",
  zwischen_haenden: "Zwischen den Händen", unklar: "unklar",
};

// ---------------------------------------------------------------- Zustand
const state = {
  settings: null,
  client: null,
  systemPrompt: "",
  stream: null,
  recorder: null,
  chunks: [],
  recBytes: 0,
  recMime: "",
  startedAt: 0,
  running: false,
  timers: [],
  wakeLock: null,
  recog: null,
  listenBlocked: false,
  // Änderungserkennung
  prevThumb: null,
  baseThumb: null,
  stableCount: 0,
  pendingSince: 0,
  // Analyse
  busy: false,
  queuedUserAsk: false,
  lastAnalysisAt: 0,
  prevAnalysisStartedAt: 0,
  analyses: 0,
  costUSD: 0,
  handLog: [],
  transcript: [],
  holeCards: [],
  holeCardsSetAt: 0,
  lastResult: null,
  lastSpokenKey: "",
  lastSpokenText: "",
  muted: false,
  voice: null,
};

const thumbCanvas = document.createElement("canvas");
thumbCanvas.width = THUMB_W;
thumbCanvas.height = THUMB_H;
const thumbCtx = thumbCanvas.getContext("2d", { willReadFrequently: true });
const frameCanvas = document.createElement("canvas");
const frameCtx = frameCanvas.getContext("2d");

// ---------------------------------------------------------------- Einstellungen
const DEFAULTS = {
  model: "claude-opus-5-5",
  effort: "low",
  game: "nlh",
  players: 6,
  blinds: "",
  stack: "",
  seat: "unten",
  style: "ausgewogen",
  mode: "auto",
  minInterval: 6,
  sensitivity: "mid",
  onlyMyTurn: true,
  listen: true,
  record: true,
  rate: 1.1,
  rememberKey: true,
};
const FIELDS = Object.keys(DEFAULTS);

function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"); } catch { /* ignorieren */ }
  const s = { ...DEFAULTS, ...saved };
  if (!MODELS[s.model]) s.model = DEFAULTS.model;
  return s;
}

function fillForm(s) {
  const modelSel = $("model");
  modelSel.innerHTML = "";
  for (const [id, m] of Object.entries(MODELS)) {
    const o = document.createElement("option");
    o.value = id;
    o.textContent = m.label;
    modelSel.append(o);
  }
  for (const f of FIELDS) {
    const el = $(f);
    if (!el) continue;
    if (el.type === "checkbox") el.checked = !!s[f];
    else el.value = s[f];
  }
  $("rateOut").textContent = Number(s.rate).toFixed(1);
  const key = localStorage.getItem(APIKEY_KEY);
  if (key) $("apiKey").value = key;
}

function readForm() {
  const s = {};
  for (const f of FIELDS) {
    const el = $(f);
    if (el.type === "checkbox") s[f] = el.checked;
    else if (el.type === "number" || el.type === "range") s[f] = Number(el.value);
    else s[f] = el.value.trim();
  }
  s.players = clamp(s.players || 6, 2, 10);
  s.minInterval = clamp(s.minInterval || 6, 2, 120);
  return s;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---------------------------------------------------------------- Hilfen
function toast(msg, ms = 2800) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}

function setStatus(msg, isErr = false) {
  const el = $("status");
  el.textContent = msg;
  el.classList.toggle("err", isErr);
}

const pad = (n) => String(n).padStart(2, "0");
function fmtDuration(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  return (h ? h + ":" : "") + pad(Math.floor((s % 3600) / 60)) + ":" + pad(s % 60);
}
const clock = () => new Date().toLocaleTimeString("de-DE");

const SUIT_SYMBOL = { s: "♠", h: "♥", d: "♦", c: "♣" };
const CARD_RE = /^(10|[AKQJT2-9])([shdc])$/i;

function normCard(c) {
  const m = String(c).trim().match(CARD_RE);
  if (!m) return null;
  const rank = m[1].toUpperCase() === "10" ? "T" : m[1].toUpperCase();
  return rank + m[2].toLowerCase();
}

function cardsHTML(list) {
  const out = [];
  for (const c of list || []) {
    const n = normCard(c);
    if (!n) continue;
    const rank = n[0] === "T" ? "10" : n[0];
    const red = n[1] === "h" || n[1] === "d";
    out.push(`<span class="${red ? "red" : ""}">${rank}${SUIT_SYMBOL[n[1]]}</span>`);
  }
  return out.length ? out.join(" ") : "–";
}

// ---------------------------------------------------------------- Sprache (Ausgabe)
function pickVoice() {
  const voices = speechSynthesis.getVoices().filter((v) => v.lang?.toLowerCase().startsWith("de"));
  state.voice =
    voices.find((v) => /premium|enhanced|natural|neural/i.test(v.name)) ||
    voices.find((v) => /google/i.test(v.name)) ||
    voices.find((v) => v.localService) ||
    voices[0] ||
    null;
}

function speak(text) {
  if (!("speechSynthesis" in window) || !text) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "de-DE";
  if (state.voice) u.voice = state.voice;
  u.rate = state.settings?.rate || 1.1;
  speechSynthesis.speak(u);
  state.lastSpokenText = text;
}

// ---------------------------------------------------------------- Sprache (Eingabe)
function startListening() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    $("heard").textContent = "Spracherkennung wird von diesem Browser nicht unterstützt.";
    return;
  }
  const recog = new SR();
  recog.lang = "de-DE";
  recog.continuous = true;
  recog.interimResults = false;
  recog.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) onHeard(e.results[i][0].transcript.trim());
    }
  };
  recog.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      state.listenBlocked = true;
      $("heard").textContent = "Mikrofon für Spracherkennung nicht erlaubt.";
    }
  };
  recog.onend = () => {
    // Browser beenden die Erkennung regelmäßig – neu starten, solange wir laufen.
    if (state.running && !state.listenBlocked) {
      setTimeout(() => { try { recog.start(); } catch { /* läuft schon */ } }, 400);
    }
  };
  try {
    recog.start();
    state.recog = recog;
  } catch (err) {
    $("heard").textContent = "Spracherkennung konnte nicht starten.";
  }
}

function onHeard(text) {
  if (!text) return;
  const now = Date.now();
  state.transcript.push({ t: now, text });
  pruneTranscript();
  $("heard").textContent = text;
  if (TRIGGER_WORDS.test(text)) requestAnalysis("user");
}

function pruneTranscript() {
  const cutoff = Date.now() - TRANSCRIPT_WINDOW_MS;
  state.transcript = state.transcript.filter((e) => e.t >= cutoff).slice(-20);
}

// ---------------------------------------------------------------- Kamera & Aufnahme
async function openCamera(withAudio) {
  const video = { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } };
  try {
    return await navigator.mediaDevices.getUserMedia({
      video,
      audio: withAudio ? { echoCancellation: true, noiseSuppression: true } : false,
    });
  } catch (err) {
    if (withAudio && err.name !== "NotAllowedError") {
      // Manche Geräte scheitern an Kamera+Mikro gleichzeitig – dann nur Video.
      toast("Mikrofon nicht verfügbar – nehme nur Video auf.");
      return navigator.mediaDevices.getUserMedia({ video, audio: false });
    }
    throw err;
  }
}

function pickRecorderMime() {
  if (!window.MediaRecorder) return null;
  const candidates = [
    "video/mp4;codecs=avc1,mp4a",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
}

function startRecorder(stream) {
  const mime = pickRecorderMime();
  if (mime === null) {
    toast("Dieser Browser kann nicht aufnehmen – Coach läuft trotzdem.");
    return;
  }
  try {
    const rec = new MediaRecorder(stream, {
      ...(mime ? { mimeType: mime } : {}),
      videoBitsPerSecond: 1_500_000,
      audioBitsPerSecond: 64_000,
    });
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size) {
        state.chunks.push(e.data);
        state.recBytes += e.data.size;
      }
    };
    rec.start(5000);
    state.recorder = rec;
    state.recMime = rec.mimeType || mime || "video/webm";
  } catch (err) {
    toast("Aufnahme nicht möglich: " + err.message);
  }
}

async function keepAwake() {
  try {
    if ("wakeLock" in navigator) state.wakeLock = await navigator.wakeLock.request("screen");
  } catch { /* nicht schlimm */ }
}

document.addEventListener("visibilitychange", () => {
  if (state.running && document.visibilityState === "visible") keepAwake();
});

// ---------------------------------------------------------------- Änderungserkennung
function grabThumb(video) {
  thumbCtx.drawImage(video, 0, 0, THUMB_W, THUMB_H);
  const { data } = thumbCtx.getImageData(0, 0, THUMB_W, THUMB_H);
  const n = THUMB_W * THUMB_H;
  const g = new Float32Array(n);
  let sum = 0;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const v = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    g[i] = v;
    sum += v;
  }
  // Helligkeit normalisieren, damit Belichtungsautomatik keine Analyse auslöst
  const mean = sum / n;
  for (let i = 0; i < n; i++) g[i] -= mean;
  return g;
}

function diffFraction(a, b) {
  if (!a || !b) return 1;
  let changed = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 28) changed++;
  return changed / a.length;
}

function sampleTick() {
  const video = $("video");
  if (!state.running || video.readyState < 2) return;
  const cur = grabThumb(video);
  const motion = diffFraction(cur, state.prevThumb);
  state.prevThumb = cur;

  if (state.settings.mode !== "auto") return;

  const threshold = SENSITIVITY[state.settings.sensitivity] ?? SENSITIVITY.mid;
  const change = diffFraction(cur, state.baseThumb);
  const now = Date.now();

  if (change < threshold) {
    state.pendingSince = 0;
    state.stableCount = 0;
    return;
  }
  if (!state.pendingSince) state.pendingSince = now;
  state.stableCount = motion < Math.max(0.003, threshold * 0.6) ? state.stableCount + 1 : 0;

  const settled = state.stableCount >= 2 || now - state.pendingSince > MAX_PENDING_MS;
  const spaced = now - state.lastAnalysisAt >= state.settings.minInterval * 1000;
  if (settled && spaced && !state.busy) requestAnalysis("auto");
}

// ---------------------------------------------------------------- Analyse
function captureFrame(video) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(vw, vh));
  frameCanvas.width = Math.round(vw * scale);
  frameCanvas.height = Math.round(vh * scale);
  frameCtx.drawImage(video, 0, 0, frameCanvas.width, frameCanvas.height);
  return frameCanvas.toDataURL("image/jpeg", 0.85).split(",")[1];
}

async function requestAnalysis(trigger) {
  if (!state.running) return;
  if (state.busy) {
    if (trigger === "user") {
      state.queuedUserAsk = true;
      setStatus("Frage vorgemerkt – KI analysiert gerade …");
    }
    return;
  }
  const video = $("video");
  if (video.readyState < 2 || !video.videoWidth) return;

  state.busy = true;
  state.prevAnalysisStartedAt = state.lastAnalysisAt;
  state.lastAnalysisAt = Date.now();
  state.baseThumb = grabThumb(video);
  state.pendingSince = 0;
  state.stableCount = 0;
  $("scanBar").hidden = false;
  $("askBtn").disabled = true;
  setStatus(trigger === "user" ? "KI schaut auf den Tisch …" : "Änderung erkannt – KI schaut …");

  const t0 = performance.now();
  try {
    pruneTranscript();
    const { result, usage } = await analyzeTable(state.client, state.settings, state.systemPrompt, {
      imageBase64: captureFrame(video),
      trigger,
      holeCards: state.holeCards.filter(Boolean),
      handLog: state.handLog,
      transcript: state.transcript.map((e) => e.text),
    });
    state.analyses++;
    state.costUSD += estimateCostUSD(state.settings.model, usage);
    handleResult(result, trigger);
    setStatus(`Aktualisiert ${clock()} · ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  } catch (err) {
    const msg = err instanceof CoachError ? err.message : "Fehler: " + (err?.message || err);
    setStatus(msg, true);
    if (trigger === "user") speak("Fehler. " + msg);
    if (err instanceof CoachError && /Schlüssel/.test(msg)) toast(msg, 6000);
  } finally {
    state.busy = false;
    $("scanBar").hidden = true;
    $("askBtn").disabled = false;
    updateStats();
    if (state.queuedUserAsk) {
      state.queuedUserAsk = false;
      requestAnalysis("user");
    }
  }
}

function handleResult(r, trigger) {
  state.lastResult = r;

  if (!r.tisch_erkannt) {
    showAdvice({ ...r, empfehlung: "WARTEN" }, "Kein Pokertisch im Bild – Kamera ausrichten.");
    if (trigger === "user") speak("Ich sehe keinen Pokertisch. Bitte Kamera ausrichten.");
    return;
  }

  if (r.neue_hand && state.handLog.length) {
    state.handLog = [];
    // Manuell eingegebene Karten stammen dann vermutlich aus der alten Hand
    if (state.holeCards.some(Boolean) && state.holeCardsSetAt < state.prevAnalysisStartedAt) {
      setHoleCards([]);
      toast("Neue Hand erkannt – bitte deine Karten neu eingeben.");
    }
  }
  state.handLog.push({
    zeit: clock(),
    strasse: r.strasse,
    notiz: r.notiz_fuer_verlauf,
    empfehlung: r.empfehlung,
    betrag: r.betrag,
  });
  state.handLog = state.handLog.slice(-10);

  showAdvice(r, r.begruendung);
  maybeSpeak(r, trigger);
}

function showAdvice(r, reason) {
  const act = $("action");
  act.textContent = ACTION_LABEL[r.empfehlung] || r.empfehlung || "–";
  act.className = "action " + (
    r.empfehlung === "FOLD" || r.empfehlung === "CHECK_FOLD" ? "fold"
      : r.empfehlung === "WARTEN" || r.empfehlung === "KARTEN_ZEIGEN" ? "wait"
        : "go"
  );
  $("amount").textContent = r.betrag || "";
  $("reason").textContent = reason || "";
  $("street").textContent = STREET_LABEL[r.strasse] || r.strasse || "–";
  $("board").innerHTML = cardsHTML(r.board);
  $("pot").textContent = r.pot_schaetzung || "–";
  $("confidence").textContent = Number.isFinite(r.sicherheit) ? `${clamp(r.sicherheit, 0, 100)} %` : "–";
  if (!state.holeCards.some(Boolean)) {
    const seen = (r.meine_karten || []).map(normCard).filter(Boolean);
    if (seen.length) $("reason").textContent += `  (Erkannt: deine Karten ${seen.join(" ")})`;
  }
}

function maybeSpeak(r, trigger) {
  if (state.muted) return;
  let text = (r.ansage || "").trim();
  if (trigger === "user") {
    if (!text) {
      text = r.empfehlung === "WARTEN"
        ? "Gerade nichts zu tun. Warte ab."
        : `${ACTION_LABEL[r.empfehlung] || r.empfehlung}${r.betrag ? " " + r.betrag : ""}.`;
    }
    state.lastSpokenKey = `${r.strasse}|${r.empfehlung}|${r.betrag}`;
    speak(text);
    return;
  }
  if (!text) return;
  if (state.settings.onlyMyTurn && r.ich_bin_am_zug === "nein") return;
  const key = `${r.strasse}|${r.empfehlung}|${r.betrag}`;
  if (key === state.lastSpokenKey || text === state.lastSpokenText) return; // nichts Neues
  state.lastSpokenKey = key;
  speak(text);
}

function updateStats() {
  $("stats").textContent = `${state.analyses} · ca. $${state.costUSD.toFixed(2)}`;
}

// ---------------------------------------------------------------- Kartenauswahl
const RANKS = ["A", "K", "Q", "J", "T", "9", "8", "7", "6", "5", "4", "3", "2"];
const SUITS = ["s", "h", "d", "c"];
let selSlot = -1;
let pickRank = "";

function slotCount() {
  return state.settings?.game === "plo" ? 4 : 2;
}

function setHoleCards(cards) {
  state.holeCards = cards;
  state.holeCardsSetAt = Date.now();
  renderSlots();
}

function renderSlots() {
  const wrap = $("slots");
  wrap.innerHTML = "";
  for (let i = 0; i < slotCount(); i++) {
    const c = state.holeCards[i];
    const b = document.createElement("button");
    b.className = "slot";
    if (c) {
      b.classList.add("filled");
      if (c[1] === "h" || c[1] === "d") b.classList.add("redsuit");
      b.textContent = (c[0] === "T" ? "10" : c[0]) + SUIT_SYMBOL[c[1]];
    } else {
      b.textContent = "+";
    }
    if (i === selSlot) b.classList.add("sel");
    b.onclick = () => {
      selSlot = selSlot === i ? -1 : i;
      pickRank = "";
      renderSlots();
    };
    wrap.append(b);
  }
  renderPicker();
}

function renderPicker() {
  const picker = $("picker");
  picker.hidden = selSlot < 0;
  if (selSlot < 0) return;
  const used = new Set(state.holeCards.filter((c, i) => c && i !== selSlot));
  const ranks = $("ranks");
  ranks.innerHTML = "";
  for (const r of RANKS) {
    const b = document.createElement("button");
    b.className = "pick" + (r === pickRank ? " sel" : "");
    b.textContent = r === "T" ? "10" : r;
    b.onclick = () => { pickRank = r; renderPicker(); };
    ranks.append(b);
  }
  const suits = $("suits");
  suits.innerHTML = "";
  for (const s of SUITS) {
    const b = document.createElement("button");
    b.className = "pick" + (s === "h" || s === "d" ? " redsuit" : "");
    b.textContent = SUIT_SYMBOL[s];
    b.disabled = !pickRank || used.has(pickRank + s);
    b.onclick = () => {
      const cards = state.holeCards.slice(0, slotCount());
      cards[selSlot] = pickRank + s;
      pickRank = "";
      // zum nächsten freien Platz springen
      let next = -1;
      for (let i = 0; i < slotCount(); i++) if (!cards[i]) { next = i; break; }
      selSlot = next;
      setHoleCards(cards);
    };
    suits.append(b);
  }
}

// ---------------------------------------------------------------- Start / Stopp
async function start() {
  const err = $("setupError");
  err.hidden = true;
  const s = readForm();
  const apiKey = $("apiKey").value.trim();

  const fail = (msg) => { err.textContent = msg; err.hidden = false; err.scrollIntoView({ behavior: "smooth", block: "center" }); };
  if (!$("consent").checked) return fail("Bitte bestätige, dass alle am Tisch einverstanden sind.");
  if (!apiKey) return fail("Bitte gib deinen Anthropic-API-Schlüssel ein.");
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return fail("Kamera-Zugriff geht nur über eine sichere https://-Adresse in einem aktuellen Browser.");
  }

  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  if (s.rememberKey) localStorage.setItem(APIKEY_KEY, apiKey);
  else localStorage.removeItem(APIKEY_KEY);

  // Sprachausgabe muss auf iOS durch eine Nutzeraktion freigeschaltet werden
  pickVoice();
  state.settings = s;
  speak("Coach bereit.");

  $("startBtn").disabled = true;
  try {
    state.stream = await openCamera(s.record);
  } catch (e) {
    $("startBtn").disabled = false;
    return fail(
      e.name === "NotAllowedError"
        ? "Kamera-Zugriff wurde verweigert. Bitte in den Browser-Einstellungen erlauben."
        : "Kamera konnte nicht geöffnet werden: " + e.message,
    );
  }
  $("startBtn").disabled = false;

  Object.assign(state, {
    client: createClient(apiKey),
    systemPrompt: buildSystemPrompt(s),
    running: true,
    startedAt: Date.now(),
    chunks: [], recBytes: 0, recorder: null,
    prevThumb: null, baseThumb: null, stableCount: 0, pendingSince: 0,
    busy: false, queuedUserAsk: false, lastAnalysisAt: 0, prevAnalysisStartedAt: 0,
    analyses: 0, costUSD: 0, handLog: [], transcript: [],
    lastResult: null, lastSpokenKey: "", listenBlocked: false,
  });
  setHoleCards([]);
  selSlot = 0;
  renderSlots();

  const video = $("video");
  video.srcObject = state.stream;
  video.onloadedmetadata = () => {
    if (video.videoWidth && video.videoHeight) {
      video.parentElement.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
    }
  };
  await video.play().catch(() => {});

  for (const track of state.stream.getVideoTracks()) {
    track.onended = () => state.running && setStatus("Kamera wurde vom System beendet. Stopp drücken und neu starten.", true);
  }

  if (s.record) startRecorder(state.stream);
  $("muteBtn").textContent = state.muted ? "Ton aus" : "Ton an";
  $("muteBtn").classList.toggle("on", !state.muted);
  if (s.listen) startListening();
  else $("heard").textContent = "Mithören ist aus.";
  keepAwake();
  updateStats();
  showAdvice({ empfehlung: "WARTEN", strasse: "unklar", board: [] }, s.mode === "auto"
    ? "Die KI schaut automatisch, sobald sich am Tisch etwas tut."
    : "Tippe auf „Was soll ich tun?“ oder sag „Coach“.");
  $("action").textContent = "Bereit";
  setStatus("");

  state.timers.push(setInterval(sampleTick, SAMPLE_MS));
  state.timers.push(setInterval(() => {
    const mb = state.recBytes / 1_048_576;
    $("recTime").textContent = fmtDuration(Date.now() - state.startedAt) + (state.recorder ? ` · ${mb.toFixed(0)} MB` : "");
  }, 1000));

  $("setup").hidden = true;
  $("done").hidden = true;
  $("live").hidden = false;
  window.scrollTo(0, 0);
}

async function stop() {
  if (!state.running) return;
  state.running = false;
  state.timers.forEach(clearInterval);
  state.timers = [];
  try { state.recog?.stop(); } catch { /* egal */ }
  state.recog = null;
  if ("speechSynthesis" in window) speechSynthesis.cancel();

  const duration = Date.now() - state.startedAt;
  let blob = null;
  if (state.recorder && state.recorder.state !== "inactive") {
    await new Promise((resolve) => {
      state.recorder.onstop = resolve;
      state.recorder.stop();
    });
  }
  if (state.chunks.length) blob = new Blob(state.chunks, { type: state.recMime.split(";")[0] });
  state.chunks = [];

  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null;
  $("video").srcObject = null;
  try { await state.wakeLock?.release(); } catch { /* egal */ }
  state.wakeLock = null;

  $("summary").textContent = `Dauer ${fmtDuration(duration)} · ${state.analyses} KI-Analysen · ca. $${state.costUSD.toFixed(2)}`;
  const dl = $("download");
  if (dl.href) URL.revokeObjectURL(dl.href);
  if (blob) {
    const ext = blob.type.includes("mp4") ? "mp4" : "webm";
    const d = new Date(state.startedAt);
    dl.href = URL.createObjectURL(blob);
    dl.download = `poker-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.${ext}`;
    dl.textContent = `Video speichern (${(blob.size / 1_048_576).toFixed(0)} MB)`;
    dl.hidden = false;
    $("downloadHint").textContent = "Das Video existiert nur hier im Browser – speichere es, bevor du die Seite schließt. iPhone: landet in der Dateien-App unter Downloads.";
  } else {
    dl.hidden = true;
    dl.removeAttribute("href");
    $("downloadHint").textContent = state.settings.record ? "Es wurde kein Video aufgezeichnet." : "";
  }

  $("live").hidden = true;
  $("done").hidden = false;
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------- Verkabelung
function init() {
  state.settings = loadSettings();
  fillForm(state.settings);
  if ("speechSynthesis" in window) {
    pickVoice();
    speechSynthesis.addEventListener?.("voiceschanged", pickVoice);
  }

  $("rate").addEventListener("input", (e) => ($("rateOut").textContent = Number(e.target.value).toFixed(1)));
  $("startBtn").addEventListener("click", start);
  $("stopBtn").addEventListener("click", () => {
    if (confirm("Session beenden?")) stop();
  });
  $("askBtn").addEventListener("click", () => requestAnalysis("user"));
  $("repeatBtn").addEventListener("click", () => {
    if (state.lastSpokenText) speak(state.lastSpokenText);
    else toast("Noch keine Ansage.");
  });
  $("newHandBtn").addEventListener("click", () => {
    state.handLog = [];
    state.lastSpokenKey = "";
    selSlot = 0;
    setHoleCards([]);
    toast("Neue Hand – gib deine Karten ein.");
  });
  $("clearCards").addEventListener("click", () => {
    selSlot = 0;
    setHoleCards([]);
  });
  $("muteBtn").addEventListener("click", () => {
    state.muted = !state.muted;
    if (state.muted) speechSynthesis.cancel();
    $("muteBtn").textContent = state.muted ? "Ton aus" : "Ton an";
    $("muteBtn").classList.toggle("on", !state.muted);
  });
  $("againBtn").addEventListener("click", () => {
    $("done").hidden = true;
    $("setup").hidden = false;
    window.scrollTo(0, 0);
  });
  window.addEventListener("beforeunload", (e) => {
    if (state.running || !$("download").hidden) e.preventDefault();
  });
}

init();
