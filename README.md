# Poker-Coach Live

Eine Webseite fürs Handy: Die Rückkamera filmt den Pokertisch von oben und zeichnet die ganze Session auf, bis du auf Stopp drückst. Eine KI (Claude) schaut mit und sagt dir über die Kopfhörer, was du als Nächstes machen solltest.

> Nur für private Runden, in denen **alle Mitspieler einverstanden** sind. In Casinos, Pokerclubs, Turnieren und online ist so ein Hilfsmittel verboten.

## Was die Seite macht

- **Kamera:** Rückkamera, live, bis zu 1080p. Der Bildschirm bleibt an (Wake Lock).
- **Aufnahme:** Video und Ton der ganzen Session. Am Ende kannst du die Aufnahme als Datei speichern (MP4 oder WebM, ca. 0,7 GB pro Stunde).
- **KI-Analyse:** Wenn sich am Tisch etwas ändert (neue Karten, Chips), schickt die Seite ein Standbild an Claude. Du kannst auch auf „Was soll ich tun?“ tippen oder „Coach“ sagen.
- **Mikrofon:** Die Spracherkennung hört Ansagen am Tisch mit (z. B. „Raise auf 40“) und gibt sie der KI als Zusatzinfo.
- **Kopfhörer:** Die Empfehlung wird kurz vorgelesen, zum Beispiel „Bet 80. Du hast ein Set.“ Auf dem Bildschirm stehen dazu Begründung, Board, Pot und wie sicher sich die KI ist.
- **Deine Karten:** Verdeckte Karten sieht die Kamera nicht. Du tippst sie in der Kartenauswahl ein oder hältst sie kurz in die Kamera.
- **Fairness:** Die KI soll nur öffentliche Infos und deine eigenen Karten nutzen. Sieht sie aus Versehen fremde Karten, soll sie diese ignorieren.

## Benutzung

1. Öffne die Seite über **https://**. Ohne https erlauben Browser keinen Kamerazugriff.
2. Bestätige das Einverständnis aller Mitspieler.
3. Gib deinen Anthropic-API-Schlüssel ein (platform.claude.com → API Keys). Der Schlüssel wird nur in deinem Browser gespeichert und direkt an die Anthropic-API geschickt.
4. Stell Blinds, Spielerzahl und deinen Sitzplatz im Bild ein, verbinde die Kopfhörer und tippe auf **Kamera starten**.

## Kosten (ungefähr)

Pro Analyse werden ein Bild und ein kurzer Text verschickt.

| Modell | pro Analyse | bei ~150 Analysen/Stunde |
|---|---|---|
| Claude Opus 5.5 (Standard) | ca. 2–3 Cent | ca. 3–5 $ |
| Claude Sonnet 5.5 | ca. 1–1,5 Cent | ca. 1,5–2,5 $ |
| Claude Haiku 5.5 | < 0,1 Cent | ca. 0,10 $ |

Im Modus „Nur wenn ich frage“ wird es deutlich günstiger. Die Seite zeigt eine laufende Kostenschätzung an.

## Veröffentlichung (GitHub + Cloudflare Pages)

Bei jedem Push auf `main` baut GitHub Actions die Seite und lädt `docs/` zu Cloudflare Pages hoch. Die Seite ist dann unter `https://poker-coach-live.pages.dev` erreichbar. Jeder Pull Request bekommt eine eigene Vorschau-Adresse, die als Kommentar im PR erscheint.

Einmalig einrichten: Unter GitHub → Repository → **Settings → Secrets and variables → Actions → New repository secret** zwei Secrets anlegen:

| Name | Wert |
|---|---|
| `CLOUDFLARE_API_TOKEN` | API-Token aus Cloudflare (My Profile → API Tokens) mit der Berechtigung **Account → Cloudflare Pages → Edit** |
| `CLOUDFLARE_ACCOUNT_ID` | Account-ID (Cloudflare-Dashboard → Workers & Pages, rechte Spalte) |

Das Pages-Projekt `poker-coach-live` legt der Workflow beim ersten Lauf selbst an. Eine eigene Domain kannst du danach im Cloudflare-Dashboard unter dem Projekt → Custom domains verbinden.

## Entwicklung

```bash
npm install
npm run build   # bündelt src/ → docs/app.js
npm run serve   # lokaler Server auf http://localhost:8080
```

- `src/coach.js`: Prompt, JSON-Schema und Claude-API-Aufruf (Bild + strukturierte Antwort, Fallback-Modell bei fälschlicher Ablehnung)
- `src/main.js`: Kamera, Aufnahme, Änderungserkennung, Spracherkennung und Sprachausgabe, Oberfläche
- `docs/`: fertige statische Seite (z. B. für GitHub Pages)
