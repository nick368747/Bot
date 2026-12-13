# FrozenRun Desktop für Windows

FrozenRun ist eine lokale Windows-App mit direkter Discord-Anbindung. Es gibt keinen Render-Dienst, keinen Cloudflare-Tunnel und kein öffentliches Webportal. Der interne Steuerungsserver ist nur für die App auf demselben PC erreichbar.

## Installation

1. Lade den aktuellen Windows-Installer aus den GitHub-Releases herunter.
2. Starte die Installationsdatei und wähle den Installationsordner.
3. Starte FrozenRun über die Desktop- oder Startmenü-Verknüpfung.
4. Öffne den **Entwicklermodus** und trage Discord-Token, Application ID und gewünschte Kanal-IDs ein.
5. Speichere die Zugangsdaten und starte FrozenRun neu.
6. Wenn du Minecraft-Funktionen nutzt, melde zusätzlich dein Microsoft-/Xbox-Konto über die Geräteanmeldung in der App an.

## Sicherheit

- Der interne Steuerungsserver bindet fest ausschließlich an `127.0.0.1`.
- Öffentliche Gast-Statusendpunkte sind deaktiviert.
- Electron verwendet `contextIsolation`, deaktiviertes `nodeIntegration` und `sandbox`.
- Discord-Geheimnisse werden mit Windows DPAPI über Electron `safeStorage` verschlüsselt im Windows-Benutzerprofil gespeichert.
- Das lokale Sitzungsgeheimnis wird bei jedem Start zufällig erzeugt und nicht in GitHub gespeichert.
- Minecraft-Authentifizierungsdaten und Einstellungen liegen im Windows-Benutzerprofil unter `%APPDATA%\frozenrun-desktop\`.
- Keine Ports im Router freigeben und keinen öffentlichen Tunnel einrichten.

## Verhalten

- Discord-Befehle und das Discord-Control-Center funktionieren nur, solange FrozenRun auf deinem PC läuft.
- Schließen blendet das Fenster in den Infobereich aus; der Bot-Prozess bleibt aktiv.
- Zum vollständigen Beenden im Infobereich auf FrozenRun rechtsklicken und **Beenden** wählen.
- Der Windows-Installer ist derzeit nicht code-signiert. Windows SmartScreen kann deshalb eine Warnung anzeigen.

## Entwicklung

Benötigt Node.js 24 oder neuer für lokale Entwicklung und den Build:

```powershell
npm install
npm run check
npm run smoke
npm run desktop
npm run dist:win
```

Der Windows-Installer wird über `.github/workflows/windows-installer.yml` gebaut. Ein erfolgreicher Build allein ersetzt keinen Funktionstest mit einem echten Discord-Botkonto.