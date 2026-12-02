# FrozenRun Desktop für Windows

FrozenRun wird als lokale Windows-Desktop-App betrieben. Es gibt keine öffentliche Weboberfläche und keinen Cloudflare-Tunnel.

## Installation

1. Lade `FrozenRun-Setup-3.0.0.exe` aus dem GitHub-Actions-Artefakt des Builds herunter.
2. Starte die Installationsdatei und wähle den Installationsordner.
3. Starte FrozenRun über die Desktop- oder Startmenü-Verknüpfung.
4. Melde dein Microsoft-/Xbox-Konto über die Geräteanmeldung in der App an.
5. Trage Serverdaten in den Einstellungen ein, falls sie von den voreingestellten Werten abweichen.

## Sicherheit

- Der interne Steuerungsserver bindet standardmäßig ausschließlich an `127.0.0.1`.
- Electron verwendet `contextIsolation`, deaktiviertes `nodeIntegration` und `sandbox`.
- Das lokale Sitzungsgeheimnis wird bei jedem Start zufällig erzeugt und nicht in GitHub gespeichert.
- Minecraft-Authentifizierungsdaten und Einstellungen liegen im Windows-Benutzerprofil unter `%APPDATA%\frozenrun-desktop\`.
- Keine Ports im Router freigeben und keinen öffentlichen Tunnel einrichten.
- Discord-Bot-Funktionen benötigen weiterhin die eigenen Discord-Konfigurationswerte. Tokens niemals in den Quellcode schreiben.

## Verhalten

- Schließen blendet das Fenster in den Infobereich aus; der Bot-Prozess bleibt aktiv.
- Zum vollständigen Beenden im Infobereich auf FrozenRun rechtsklicken und **Beenden** wählen.
- Der Windows-Installer ist derzeit nicht code-signiert. Windows SmartScreen kann deshalb eine Warnung anzeigen.

## Entwicklung

Benötigt Node.js 22 oder neuer:

```powershell
npm install
npm run check
npm run smoke
npm run desktop
npm run dist:win
```

Der Windows-Installer wird zusätzlich über `.github/workflows/windows-installer.yml` gebaut. Ein erfolgreicher Build ist Voraussetzung, bevor ein Installer als geprüft verteilt wird.
