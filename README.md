# Reelwerk

Reelwerk is an editing software company that creates professional Reels from scratch.

Video rein, fertiges Reel raus: Whisper transkribiert, ffmpeg schneidet die Pausen raus, HyperFrames legt animierte Untertitel darüber und rendert das MP4.

## Reel-Stile

- **Podcast / Talk**: ein langes Video. Pausen werden rausgeschnitten, optional bleibt nur die beste Stelle (Highlight, 10 bis 90 s).
- **Behind the Scenes**: mehrere kurze Clips, aneinandergereiht im Takt eines Sprachmemos. Das Memo wird ohne Pausen unter die Clips gelegt.

Formate: 9:16, 1:1, 16:9. Sprachen: Deutsch, Englisch, Italienisch, Französisch, Spanisch.

## Extras (Podcast / Talk)

- **Zweite Kamera**: gleiche Aufnahme aus anderem Winkel hochladen. Der Ton wird automatisch synchronisiert (bis ±30 s Versatz), an jedem zweiten Schnitt wechselt der Winkel.
- **Text hinter dem Kopf**: die Person wird freigestellt, Schlagzeilen liegen dahinter. Läuft auf der CPU, das Rendern dauert deutlich länger (ca. 3 Minuten für 15 Sekunden).

## Ablauf

1. **Analysieren**: Whisper transkribiert, Namen und Fachbegriffe werden korrigiert (z. B. „Realwork“ → „Reelwerk“), abgebrochene Satzanfänge und Pausen werden zum Schneiden markiert, lange Wörter als Schlagwörter vorgeschlagen.
2. **Editor**: Im Transkript per Klick Wörter schneiden, betonen, ändern oder anhören. Der Player zeigt das gesprochene Wort an.
3. **Rendern**: Schnitt mit ffmpeg, Motion Design mit HyperFrames: Wort-für-Wort-Untertitel, animierte Schlagwort-Karten, Zoom-Sprünge an jedem Schnitt, Fortschrittsbalken. Danach weiter anpassen und neu rendern.

## Starten

Voraussetzungen: Node.js 22.19 oder neuer, FFmpeg, Chrome sowie git, cmake und ein C-Compiler (für whisper.cpp). `npx hyperframes doctor` prüft das.

```bash
npm install
npm start        # http://localhost:3000
npm test
```

Beim ersten Transkribieren lädt Whisper sein Modell von huggingface.co.

## Online stellen (Railway)

1. Auf [railway.com](https://railway.com) anmelden (mit GitHub), Hobby-Plan wählen.
2. **New Project → Deploy from GitHub repo → rsgmmaja/Reelwerk**. Railway findet das `Dockerfile` selbst. Unter *Settings → Source* den Branch wählen, der online gehen soll.
3. Unter **Variables** anlegen:
   - `APP_PASSWORD` = ein langes Passwort. Ohne diese Variable ist die Seite für alle offen.
   - `ANTHROPIC_API_KEY` (optional, von console.anthropic.com): Claude wählt Schlagwörter, B-Roll-Momente und zusätzliche Versprecher. Ohne Key werden lange Wörter betont.
   - `PEXELS_API_KEY` (optional, kostenlos auf pexels.com/api): passende Stock-Videos als B-Roll werden automatisch geladen.
4. Optional unter **Volumes**: ein Volume mit Mount-Pfad `/app/data` anlegen, damit laufende Aufträge einen Neustart überleben.
5. Unter **Settings → Networking → Generate Domain** die Web-Adresse erzeugen. Der erste Build dauert ca. 10 Minuten (Whisper wird gebaut und das Sprachmodell geladen).

Beim Öffnen fragt der Browser nach Benutzername und Passwort: Benutzername ist egal, Passwort ist `APP_PASSWORD`.

Grenzen: Uploads bis 500 MB, Aufnahmen bis 10 Minuten, Aufträge laufen nacheinander, Dateien werden nach 24 Stunden gelöscht.

## Aufbau

- `public/index.html`: Weboberfläche, gestaltet nach `DESIGN.md` (Framer-Vorlage aus awesome-design-md)
- `server.js`: Upload, Aufträge, Download
- `src/pipeline.js`: Transkription, Schnitt, Komposition, Render
- `src/edit.js`: reine Schnittlogik (Pausen, Highlight, Untertitelgruppen), getestet in `src/edit.test.js`
