# FrozenRun auf dem Raspberry Pi mit Windows-Fernsteuerung

Diese Anleitung trennt den Betrieb in zwei Geräte:

- **Raspberry Pi OS Lite (64-Bit):** Minecraft-Bot, Discord-Anbindung und HTTP-API laufen dauerhaft als systemd-Dienst.
- **Windows-PC:** Die Steuerungssoftware ruft die API im Heimnetz auf.

Die API verwendet den vorhandenen Bot-Lebenszyklus und die vorhandene Befehlswarteschlange. Es wird keine zweite Minecraft-Verbindung geöffnet.

## API

Basisadresse: `http://<PI-IP>:10000/api/remote`

Alle Endpunkte benötigen den Header `Authorization: Bearer <REMOTE_API_TOKEN>`.

| Methode | Pfad | Funktion |
|---|---|---|
| GET | `/status` | Bot-, Discord-, Verbindungs-, Koordinaten- und Chatstatus |
| POST | `/auth` | Microsoft-Geräteanmeldung auf dem Pi starten |
| GET | `/auth` | Anmeldestatus und ggf. Gerätecode abrufen |
| POST | `/start` | Minecraft-Bot starten |
| POST | `/stop` | Minecraft-Bot stoppen |
| POST | `/reconnect` | Verbindung neu aufbauen |
| POST | `/chat` | Einen Minecraft-Slash-Befehl senden (nur Befehle mit `/`) |
| GET | `/metrics` | CPU- und Speichermetriken |

Chat-Nachrichten ohne führenden Slash werden absichtlich abgelehnt. Das entspricht der bisherigen FrozenRun-Steuerungslogik.

## 1. Raspberry Pi vorbereiten

Empfohlen: Raspberry Pi OS Lite **64-Bit** und eine feste DHCP-Zuweisung im Router, damit die IP-Adresse des Pi gleich bleibt.

Pakete und Node.js 24 installieren:

```bash
sudo apt update
sudo apt install -y git curl ca-certificates build-essential python3 make g++
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs
node --version
npm --version
```

Die Node-Version muss mindestens 24 sein.

Dienstkonto und Verzeichnisse anlegen:

```bash
sudo useradd --system --create-home --home-dir /opt/frozenrun --shell /usr/sbin/nologin frozenrun
sudo mkdir -p /var/lib/frozenrun
sudo chown -R frozenrun:frozenrun /opt/frozenrun /var/lib/frozenrun
```

Repository auf einen eigenen Pi-Branch auschecken (bis zur Freigabe den unten genannten Feature-Branch verwenden):

```bash
sudo -u frozenrun git clone --branch feature/raspberry-pi-remote-control https://github.com/nick368747/Bot.git /opt/frozenrun
cd /opt/frozenrun
sudo -u frozenrun npm install --omit=dev
```

## 2. Umgebungsvariablen und Token setzen

Zwei starke, zufällige Geheimnisse erzeugen:

```bash
openssl rand -hex 32
openssl rand -hex 32
```

Das erste Ergebnis als `WEB_PASSWORD`, das zweite als `REMOTE_API_TOKEN` verwenden. Die Werte nicht in Git einchecken und nicht in Screenshots oder Discord posten.

Konfigurationsdatei anlegen:

```bash
sudo install -o root -g root -m 600 /dev/null /etc/frozenrun.env
sudo nano /etc/frozenrun.env
```

Beispielinhalt (Platzhalter durch eigene Werte ersetzen):

```dotenv
WEB_PASSWORD=HIER_EIN_EIGENES_LANGES_PASSWORT
REMOTE_API_TOKEN=HIER_DEN_ZWEITEN_ZUFAELLIGEN_TOKEN_EINTRAGEN
HOST=0.0.0.0
PORT=10000

# Nur für ein vertrauenswürdiges, abgeschottetes Heimnetz:
REMOTE_API_ALLOW_HTTP=true

DATA_DIR=/var/lib/frozenrun
MC_PROFILES_FOLDER=/var/lib/frozenrun/minecraft-auth
RESET_MINECRAFT_LOGIN=false
MC_HOST=blockbande.de
MC_PORT=19132
MC_USERNAME=DEIN_MINECRAFT_BENUTZERNAME

# Discord ist optional. Nur ausfüllen, wenn Discord genutzt wird:
DISCORD_TOKEN=
DISCORD_CLIENT_ID=
DISCORD_GUILD_ID=
DISCORD_CHAT_CHANNEL_ID=
DISCORD_LOG_CHANNEL_ID=
DISCORD_DASHBOARD_CHANNEL_ID=
DISCORD_ALLOWED_USER_IDS=
DISCORD_ALLOWED_ROLE_IDS=
```

`WEB_PASSWORD` ist aktuell eine Startvoraussetzung des vorhandenen Programms, auch wenn du auf dem Pi nur die API verwendest. Bewahre das Passwort sicher auf.

**Sicherheit bei HTTP:** `REMOTE_API_ALLOW_HTTP=true` erlaubt Bearer-Token-Zugriff über unverschlüsseltes HTTP. Das ist nur als einfache Lösung für ein vertrauenswürdiges Heimnetz gedacht: keine Portweiterleitung am Router, kein Gast-WLAN und kein fremdes WLAN verwenden. Ein Bearer-Token kann bei HTTP im Netzwerk mitgelesen werden. Für Zugriffe außerhalb des Heimnetzes oder in nicht vertrauenswürdigen Netzen stattdessen VPN (z. B. Tailscale/WireGuard) oder HTTPS mit vertrauenswürdigem Zertifikat verwenden und `REMOTE_API_ALLOW_HTTP=false` setzen.

## 3. systemd-Dienst einrichten

Datei anlegen:

```bash
sudo nano /etc/systemd/system/frozenrun.service
```

Inhalt:

```ini
[Unit]
Description=FrozenRun Minecraft AFK Bot
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=frozenrun
Group=frozenrun
WorkingDirectory=/opt/frozenrun
EnvironmentFile=/etc/frozenrun.env
ExecStart=/usr/bin/node /opt/frozenrun/index.js
Restart=always
RestartSec=10
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
ReadWritePaths=/var/lib/frozenrun

[Install]
WantedBy=multi-user.target
```

Dienst starten und Autostart aktivieren:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now frozenrun
sudo systemctl status frozenrun
```

Logs live ansehen:

```bash
sudo journalctl -u frozenrun -f
```

Pi-IP anzeigen:

```bash
hostname -I
```

Wenn UFW aktiv ist, den API-Port nur aus deinem eigenen LAN freigeben. Beispiel für ein typisches Heimnetz; das Subnetz ggf. anpassen:

```bash
sudo ufw allow from 192.168.178.0/24 to any port 10000 proto tcp
```

Am Router **keine** Portweiterleitung für Port 10000 einrichten.

## 4. Microsoft-Anmeldung beim ersten Start

Der Pi läuft headless. Die Microsoft-Geräteanmeldung kann deshalb über die geschützte API gestartet werden:

1. Windows-Client sendet `POST /api/remote/auth`.
2. Anschließend regelmäßig `GET /api/remote/auth` abfragen, bis `auth.userCode` gesetzt ist.
3. `auth.verificationUri` im Browser öffnen und den Gerätecode eingeben.
4. Weiter `GET /api/remote/auth` abfragen, bis `auth.status` den Wert `ready` hat.
5. Danach `POST /api/remote/start` senden.

Die Anmeldedaten werden im persistenten Ordner `/var/lib/frozenrun/minecraft-auth` gespeichert. Der Pi muss während der Anmeldung Internetzugang haben.

## 5. Windows-Steuerungssoftware (Node.js / Electron)

Der folgende Code ist für den **Electron-Main-Prozess** bzw. einen Node.js-Prozess gedacht (Node 24 hat `fetch eingebaut). Den Token nicht in HTML/Renderer-Code oder in eine öffentliche Konfigurationsdatei schreiben. Lade ihn z. B. aus einer geschützten lokalen Konfiguration oder einer Windows-Credential-Store-Integration.

```js
class PiRemoteBot {
  constructor({ host, token, port = 10000 }) {
    if (!host || !token) throw new Error("Pi-Adresse und API-Token fehlen.");
    this.baseUrl = `http://${host}:${port}/api/remote`;
    this.token = token;
  }

  async request(path, { method = "GET", body } = {}) {
    const response = await fetch(this.baseUrl + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000)
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || `Pi-API Fehler: HTTP ${response.status}`);
    }
    return data;
  }

  status() {
    return this.request("/status");
  }

  beginMicrosoftLogin() {
    return this.request("/auth", { method: "POST" });
  }

  authStatus() {
    return this.request("/auth");
  }

  start() {
    return this.request("/start", { method: "POST" });
  }

  stop() {
    return this.request("/stop", { method: "POST" });
  }

  reconnect() {
    return this.request("/reconnect", { method: "POST" });
  }

  sendCommand(command) {
    const value = String(command || "").trim();
    if (!value.startsWith("/")) {
      throw new Error("Nur Minecraft-Befehle mit führendem / sind erlaubt.");
    }
    if (value.length > 256) throw new Error("Befehl ist zu lang.");
    return this.request("/chat", {
      method: "POST",
      body: { message: value }
    });
  }
}

// Beispiel: Host und Token aus deiner sicheren Windows-Konfiguration laden.
const piBot = new PiRemoteBot({
  host: "192.168.178.50", // IP-Adresse deines Raspberry Pi
  token: process.env.PI_BOT_TOKEN
});

// Beispiele aus Button-Handlern:
// const status = await piBot.status();
// await piBot.start();
// await piBot.stop();
// await piBot.sendCommand("/say FrozenRun ist online");
```

Wenn deine Windows-Oberfläche den Renderer-Prozess nutzt, rufe diese Klasse über einen IPC-Handler im Electron-Main-Prozess auf. Gib den Token niemals über `preload` als globale Variable an die Webseite weiter.

## 6. Updates auf dem Pi

Wenn neue Änderungen freigegeben und in den verwendeten Branch gemergt wurden:

```bash
cd /opt/frozenrun
sudo -u frozenrun git pull --ff-only
sudo -u frozenrun npm install --omit=dev
sudo systemctl restart frozenrun
sudo journalctl -u frozenrun -n 100 --no-pager
```

Solange die Änderung nur auf dem Feature-Branch liegt, bleibt sie unabhängig von `main`. Erst nach Review und ausdrücklicher Freigabe sollte der Branch gemergt werden.
