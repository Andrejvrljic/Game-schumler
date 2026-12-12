# Hinweise für Claude

- **Jede Änderung als Pull Request gegen `main`.** Nie direkt auf `main` pushen. Nach dem Push immer einen PR öffnen (bzw. den offenen PR des Branches aktualisieren).
- Nach Änderungen in `src/` immer `npm run build` ausführen und `docs/app.js` mit committen – die CI bricht sonst ab.
- Deployment: GitHub Actions (`.github/workflows/cloudflare-pages.yml`) veröffentlicht `docs/` auf Cloudflare Pages. `main` = Produktiv-Seite, jeder PR bekommt eine Vorschau-Adresse.
- Sprache der Oberfläche und der Texte: Deutsch.
