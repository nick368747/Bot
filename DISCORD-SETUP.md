# Discord-Anbindung für FrozenRun

FrozenRun läuft ausschließlich als lokale Windows-Desktop-App. Es gibt keinen Render-Dienst und kein öffentliches Webportal. Discord wird direkt von FrozenRun auf deinem PC verbunden.

## Discord in FrozenRun einrichten

1. Öffne FrozenRun und gehe zu **Entwicklermodus**.
2. Trage dort Bot-Token und Application ID ein.
3. Trage optional die Server-ID und die Kanal-IDs ein.
4. Lege unter **Berechtigungen** die erlaubten Discord-Benutzer- oder Rollen-IDs fest.
5. Klicke auf **Zugangsdaten sicher speichern** und starte FrozenRun neu.

Die Zugangsdaten werden mit Windows DPAPI über Electron `safeStorage` verschlüsselt im Windows-Benutzerprofil gespeichert. Sie gehören nicht in GitHub, Screenshots oder Chat-Nachrichten.

## Benötigte Discord-Einstellungen

- `DISCORD_TOKEN`: Bot-Token aus dem Discord Developer Portal.
- `DISCORD_CLIENT_ID`: Application ID der Discord-App.
- `DISCORD_GUILD_ID` (optional): Server-ID. Wenn gesetzt, werden Slash-Befehle nur für diesen Server registriert.
- `DISCORD_CHAT_CHANNEL_ID` (optional): Kanal, in den Minecraft-Chatmeldungen gespiegelt werden.
- `DISCORD_LOG_CHANNEL_ID` (optional): Kanal für Fehler, Warnungen und wichtige Statusmeldungen.
- `DISCORD_DASHBOARD_CHANNEL_ID` (empfohlen): Kanal für das dauerhafte FrozenRun-Control-Center und die Live-Uptime-Anzeige.
- `DISCORD_ALLOWED_USER_IDS` (optional): Kommagetrennte Discord-Benutzer-IDs, die den Bot steuern dürfen.
- `DISCORD_ALLOWED_ROLE_IDS` (optional): Kommagetrennte Rollen-IDs, die den Bot steuern dürfen.

Wenn keine Benutzer- oder Rollen-IDs konfiguriert sind, erfordern Steuerbefehle die Berechtigung **Server verwalten / Manage Server**. Wenn eine Allowlist konfiguriert ist, müssen Benutzer- oder Rollen-ID darin enthalten sein.

## Discord Developer Portal

1. Öffne im Discord Developer Portal deine Anwendung und gehe zu **Bot**.
2. Kopiere den Bot-Token direkt in den Entwicklermodus von FrozenRun.
3. Wenn du Minecraft-Chatmeldungen aus Discord-Kanälen einlesen möchtest, aktiviere unter **Privileged Gateway Intents** den **Message Content Intent**.
4. Lade den Bot mit den Scopes `bot` und `applications.commands` auf deinen Discord-Server ein.
5. Gib ihm im Dashboard-Kanal mindestens **View Channel**, **Send Messages**, **Read Message History** und **Embed Links**. Für Steuerbefehle gelten zusätzlich die konfigurierten Benutzer-/Rollenrechte.

## Slash-Befehle

- `/dashboard`: erstellt oder aktualisiert das dauerhafte Discord-Control-Center.
- `/uptime`: erstellt oder aktualisiert die Live-Uptime-Anzeige.
- `/bot-status`: Online-Status, Koordinaten, Uptime und Laufstatus.
- `/bot-start`, `/bot-stop`, `/bot-reconnect`.
- `/bot-home`, `/bot-run`, `/bot-stoprun`.
- `/mc-command befehl:...`.

Das Control-Center kann Minecraft direkt über Discord-Schaltflächen steuern. Der Discord-Presence-Status zeigt Minecraft-Status und Koordinaten. Eingehender Minecraft-Chat kann in den konfigurierten Discord-Chat-Kanal gespiegelt werden. Es gibt bewusst keine freie Discord-zu-Minecraft-Chatübertragung.

## Sicherheit und Betrieb

- FrozenRun bindet seinen internen HTTP-Server ausschließlich an `127.0.0.1`; er ist nicht als öffentlicher Webdienst gedacht.
- Öffentliche Gast-Statusendpunkte und Webportal-Links wurden entfernt.
- Steuerbefehle und Dashboard-Buttons prüfen die Benutzer-/Rollen-Allowlist oder andernfalls die Server-Manage-Berechtigung.
- Keine Tokens in Logs, Screenshots, Quellcode oder Issues veröffentlichen. Falls ein Token offengelegt wurde, im Developer Portal zurücksetzen.
- FrozenRun muss auf dem PC laufen, damit der Discord-Bot online bleibt.