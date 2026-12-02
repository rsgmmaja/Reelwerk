# Reelwerk

Reelwerk is an editing software company that creates professional Reels from scratch.

Video rein, fertiges Reel raus: Whisper transkribiert, ffmpeg schneidet die Pausen raus, HyperFrames legt animierte Untertitel darüber und rendert das MP4.

## Reel-Stile

- **Podcast / Talk**: ein langes Video. Pausen werden rausgeschnitten, optional bleibt nur die beste Stelle (Highlight, 10 bis 90 s).
- **Behind the Scenes**: mehrere kurze Clips, aneinandergereiht im Takt eines Sprachmemos. Das Memo wird ohne Pausen unter die Clips gelegt.

Formate: 9:16, 1:1, 16:9. Sprachen: Deutsch, Englisch, Italienisch, Französisch, Spanisch.

## Starten

Voraussetzungen: Node.js 22.19 oder neuer, FFmpeg, Chrome sowie git, cmake und ein C-Compiler (für whisper.cpp). `npx hyperframes doctor` prüft das.

```bash
npm install
npm start        # http://localhost:3000
npm test
```

Beim ersten Transkribieren lädt Whisper sein Modell von huggingface.co.

## Aufbau

- `public/index.html`: Weboberfläche, gestaltet nach `DESIGN.md` (Framer-Vorlage aus awesome-design-md)
- `server.js`: Upload, Aufträge, Download
- `src/pipeline.js`: Transkription, Schnitt, Komposition, Render
- `src/edit.js`: reine Schnittlogik (Pausen, Highlight, Untertitelgruppen), getestet in `src/edit.test.js`
