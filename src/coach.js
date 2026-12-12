// KI-Teil: baut den Prompt, schickt das Tischbild an Claude und liefert eine
// strukturierte Empfehlung zurück.
import Anthropic from "@anthropic-ai/sdk";

export const MODELS = {
  "claude-opus-5-5": { label: "Claude Opus 5.5 – beste Qualität", input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { label: "Claude Sonnet 5.5 – schneller, halber Preis", input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { label: "Claude Haiku 5.5 – am schnellsten & günstigsten", input: 0.1, output: 0.5, cacheRead: 0.01 },
};

export const ACTIONS = [
  "FOLD", "CHECK", "CALL", "BET", "RAISE", "ALL_IN",
  "CHECK_FOLD", "CHECK_CALL", "WARTEN", "KARTEN_ZEIGEN",
];

const RESULT_SCHEMA = {
  type: "object",
  properties: {
    tisch_erkannt: { type: "boolean" },
    neue_hand: { type: "boolean" },
    strasse: {
      type: "string",
      enum: ["preflop", "flop", "turn", "river", "showdown", "zwischen_haenden", "unklar"],
    },
    meine_karten: { type: "array", items: { type: "string" } },
    board: { type: "array", items: { type: "string" } },
    pot_schaetzung: { type: "string" },
    offener_einsatz: { type: "string" },
    ich_bin_am_zug: { type: "string", enum: ["ja", "nein", "unklar"] },
    empfehlung: { type: "string", enum: ACTIONS },
    betrag: { type: "string" },
    ansage: { type: "string" },
    begruendung: { type: "string" },
    sicherheit: { type: "integer" },
    notiz_fuer_verlauf: { type: "string" },
  },
  required: [
    "tisch_erkannt", "neue_hand", "strasse", "meine_karten", "board",
    "pot_schaetzung", "offener_einsatz", "ich_bin_am_zug", "empfehlung",
    "betrag", "ansage", "begruendung", "sicherheit", "notiz_fuer_verlauf",
  ],
  additionalProperties: false,
};

const SEAT_TEXT = {
  unten: "am unteren Bildrand (die Tischseite, die im Bild unten liegt)",
  oben: "am oberen Bildrand",
  links: "am linken Bildrand",
  rechts: "am rechten Bildrand",
};

const STYLE_TEXT = {
  ausgewogen: "solide, möglichst GTO-nahe Strategie (ausgewogen, schwer auszunutzen)",
  tag: "tight-aggressiv: wenige, starke Hände – diese aber aggressiv spielen",
  heimrunde: "exploitativ für eine lockere Heimrunde: mehr Value-Bets, weniger Bluffs, da Hobbyspieler oft zu viel callen",
};

const GAME_TEXT = {
  nlh: "No-Limit Texas Hold'em (2 Hole Cards pro Spieler)",
  plo: "Pot-Limit Omaha (4 Hole Cards pro Spieler, genau 2 davon + 3 Boardkarten müssen genutzt werden)",
};

export function buildSystemPrompt(s) {
  return `Du bist ein erfahrener Poker-Coach. Du hilfst einem Spieler (im Folgenden "der Spieler") live in einer privaten Heimrunde. Alle Personen am Tisch wurden informiert und sind mit dem KI-Coach einverstanden.

## Was du bekommst
- Ein aktuelles Foto des Tisches, aufgenommen von einer Handykamera, die von oben auf den Tisch schaut.
- Der Spieler sitzt ${SEAT_TEXT[s.seat] || SEAT_TEXT.unten}.
- Eventuell die Hole Cards des Spielers als manuelle Eingabe. Manuelle Eingaben haben IMMER Vorrang vor dem, was du im Bild zu erkennen glaubst – Hole Cards liegen meist verdeckt.
- Einen kurzen Verlauf deiner bisherigen Beobachtungen in dieser Hand (nur Text).
- Eventuell eine Mitschrift von dem, was am Tisch gesagt wurde (z. B. "ich erhöhe auf 40", "call", "all-in"). Die Spracherkennung macht Fehler – nutze sie nur als Hinweis.

## Spiel-Einstellungen
- Variante: ${GAME_TEXT[s.game] || GAME_TEXT.nlh}
- Spieler am Tisch: ${s.players || "unbekannt"}
- Blinds: ${s.blinds || "unbekannt"}
- Startstack / Chipwerte: ${s.stack || "unbekannt"}
- Gewünschter Stil: ${STYLE_TEXT[s.style] || STYLE_TEXT.ausgewogen}

## Fairness-Regel (wichtig)
Nutze ausschließlich öffentliche Informationen (Board, Chips, Einsätze, Dealer-Button, angesagte Aktionen) und die eigenen Karten des Spielers. Falls im Bild versehentlich Hole Cards anderer Spieler sichtbar sind, ignoriere sie vollständig, erwähne sie nicht und lass sie nicht in deine Empfehlung einfließen.

## Deine Aufgabe
1. Erkenne die Lage: Straße (preflop/flop/turn/river), Boardkarten, Pot (grob), offener Einsatz, den der Spieler bezahlen müsste, Position des Dealer-Buttons, ob der Spieler vermutlich am Zug ist.
2. Gib eine konkrete Empfehlung für den Spieler mit Einsatzhöhe, wenn sinnvoll (in Chips oder Big Blinds). Berücksichtige Position, Handstärke, Pot Odds, Stackgrößen und den gewünschten Stil.
3. Wenn der Spieler offensichtlich nicht am Zug ist, die Hand bereits gefoldet hat oder gerade gemischt/ausgeteilt wird: empfehlung = "WARTEN" und ansage = "" (leer).
4. Wenn du die Hole Cards des Spielers nicht kennst, darfst du keine Handstärke erfinden. Dann z. B.: empfehlung = "WARTEN", ansage = "Zeig mir deine Karten." – oder eine allgemeine Empfehlung mit niedriger Sicherheit.
5. Erfinde niemals Karten. Wenn du eine Karte nicht sicher lesen kannst, lass sie weg und senke "sicherheit".

## Antwortformat
- Karten immer als Rang + Farbe: Rang aus A K Q J T 9 8 7 6 5 4 3 2, Farbe s=Pik, h=Herz, d=Karo, c=Kreuz. Beispiel: "As", "Th", "7c".
- "ansage": wird dem Spieler über Kopfhörer vorgelesen. Deutsch, maximal ca. 10 Wörter, die Aktion zuerst. Beispiele: "Raise auf 60.", "Call. Du hast gute Pot Odds.", "Fold, zu schwach gegen den Raise." Keine Karten der Gegner, keine Emojis, keine Abkürzungen wie "BB" (sag "Big Blinds").
- "begruendung": 1–2 kurze Sätze für den Bildschirm.
- "neue_hand": true, wenn laut Bild und Verlauf eine neue Hand begonnen hat (Board leer, neue Karten ausgeteilt), sonst false.
- "sicherheit": 0–100, wie sicher du dir bei Erkennung und Empfehlung bist.
- "notiz_fuer_verlauf": eine kurze Notiz für deinen eigenen Verlauf (z. B. "Flop Kh 7d 2c, Gegner links bettet 30, Pot ca. 90").
- "tisch_erkannt": false, wenn auf dem Bild kein Pokertisch zu sehen ist.

Antworte zügig – der Spieler wartet live am Tisch.`;
}

export function createClient(apiKey) {
  return new Anthropic({
    apiKey,
    dangerouslyAllowBrowser: true, // Schlüssel bleibt nur auf dem Gerät des Nutzers
    maxRetries: 1,
    timeout: 45_000,
  });
}

function buildUserText({ trigger, holeCards, handLog, transcript }) {
  const parts = [];
  parts.push(
    trigger === "user"
      ? "Der Spieler fragt gerade aktiv: Was soll ich jetzt tun? Gib auf jeden Fall eine gesprochene Ansage."
      : "Automatische Analyse: Am Tisch hat sich etwas verändert.",
  );
  parts.push(
    holeCards.length
      ? `Hole Cards des Spielers (manuell eingegeben, verlässlich): ${holeCards.join(" ")}`
      : "Hole Cards des Spielers: nicht eingegeben.",
  );
  if (handLog.length) {
    parts.push(
      "Verlauf dieser Hand (älteste zuerst):\n" +
        handLog.map((e) => `- [${e.zeit}] ${e.strasse}: ${e.notiz} → Empfehlung ${e.empfehlung}${e.betrag ? " " + e.betrag : ""}`).join("\n"),
    );
  } else {
    parts.push("Verlauf dieser Hand: noch leer.");
  }
  if (transcript.length) {
    parts.push("Am Tisch gesagt (letzte ca. 90 Sekunden):\n" + transcript.map((t) => `- "${t}"`).join("\n"));
  }
  return parts.join("\n\n");
}

export class CoachError extends Error {}

/**
 * Schickt ein Tischbild an Claude und gibt die geparste Empfehlung zurück.
 */
export async function analyzeTable(client, settings, systemPrompt, { imageBase64, trigger, holeCards, handLog, transcript }) {
  const params = {
    model: settings.model,
    max_tokens: 8000,
    output_config: {
      effort: settings.effort,
      format: { type: "json_schema", schema: RESULT_SCHEMA },
    },
    system: [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }],
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: imageBase64 } },
          { type: "text", text: buildUserText({ trigger, holeCards, handLog, transcript }) },
        ],
      },
    ],
  };
  // Server-seitiger Fallback, falls ein Sicherheitsfilter fälschlich ablehnt
  // (für Haiku 5.5 nicht verfügbar).
  if (settings.model !== "claude-haiku-5-5") {
    params.betas = ["server-side-fallback-2026-07-01"];
    params.fallbacks = "default";
  }

  let response;
  try {
    response = await client.beta.messages.create(params);
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new CoachError("API-Schlüssel ungültig.");
    if (err instanceof Anthropic.PermissionDeniedError) throw new CoachError("Kein Zugriff auf dieses Modell mit diesem Schlüssel.");
    if (err instanceof Anthropic.RateLimitError) throw new CoachError("Zu viele Anfragen – kurz warten.");
    if (err instanceof Anthropic.BadRequestError) throw new CoachError("Anfrage abgelehnt: " + err.message);
    if (err instanceof Anthropic.APIConnectionTimeoutError) throw new CoachError("Zeitüberschreitung – Internet prüfen.");
    if (err instanceof Anthropic.APIConnectionError) throw new CoachError("Keine Verbindung zur KI – Internet prüfen.");
    if (err instanceof Anthropic.APIError) throw new CoachError(`KI-Fehler ${err.status ?? ""}: ${err.message}`);
    throw err;
  }

  if (response.stop_reason === "refusal") {
    throw new CoachError("Die KI hat diese Anfrage abgelehnt.");
  }
  if (response.stop_reason === "max_tokens") {
    throw new CoachError("Antwort wurde abgeschnitten – bitte erneut versuchen.");
  }
  const textBlock = response.content.find((b) => b.type === "text");
  if (!textBlock) throw new CoachError("Leere Antwort von der KI.");

  let result;
  try {
    result = JSON.parse(textBlock.text);
  } catch {
    throw new CoachError("Antwort der KI war kein gültiges JSON.");
  }
  return { result, usage: response.usage, model: response.model };
}

export function estimateCostUSD(modelId, usage) {
  const p = MODELS[modelId] || MODELS["claude-opus-5-5"];
  const input = usage.input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const output = usage.output_tokens ?? 0;
  return (input * p.input + cacheWrite * p.input * 1.25 + cacheRead * p.cacheRead + output * p.output) / 1_000_000;
}
