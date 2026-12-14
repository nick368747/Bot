"use strict";

const DISCORD_SINGLE_ID_KEYS = new Set([
  "DISCORD_CLIENT_ID", "DISCORD_GUILD_ID", "DISCORD_CHAT_CHANNEL_ID",
  "DISCORD_LOG_CHANNEL_ID", "DISCORD_DASHBOARD_CHANNEL_ID"
]);
const DISCORD_LIST_ID_KEYS = new Set(["DISCORD_ALLOWED_USER_IDS", "DISCORD_ALLOWED_ROLE_IDS"]);
const MAX_SNOWFLAKE = 18446744073709551615n;

function validateSnowflake(value, label) {
  const id = String(value || "").trim();
  if (!/^\\d{17,20}$/.test(id) || BigInt(id) > MAX_SNOWFLAKE) {
    throw new Error(label + " muss eine gültige Discord-ID mit 17 bis 20 Ziffern sein.");
  }
  return id;
}

function normalizeIdList(value, label) {
  const ids = String(value || "").split(/[,;\\s]+/u).map(item => item.trim()).filter(Boolean);
  return [...new Set(ids.map(id => validateSnowflake(id, label)))].join(",");
}

function validateBotConfigInput(input, allowedKeys) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Die Konfiguration muss ein Objekt sein.");
  const allowed = new Set(allowedKeys);
  const result = {};
  for (const [key, raw] of Object.entries(input)) {
    if (key === "clearKeys") continue;
    if (!allowed.has(key)) throw new Error("Unbekanntes Konfigurationsfeld: " + key);
    if (typeof raw !== "string") throw new Error(key + " muss als Text übergeben werden.");
    const value = raw.trim();
    if (!value) continue;
    const maxLength = key === "DISCORD_TOKEN" ? 256 : 200;
    if (value.length > maxLength) throw new Error(key + " ist zu lang (max. " + maxLength + " Zeichen).");
    if (DISCORD_SINGLE_ID_KEYS.has(key)) result[key] = validateSnowflake(value, key);
    else if (DISCORD_LIST_ID_KEYS.has(key)) {
      result[key] = normalizeIdList(value, key);
      if (!result[key]) throw new Error(key + " enthält keine gültige Discord-ID.");
    } else if (key === "MC_PORT") {
      if (!/^\\d{1,5}$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
        throw new Error("Minecraft-Port muss eine Zahl zwischen 1 und 65535 sein.");
      }
      result[key] = String(Number(value));
    } else result[key] = value;
  }
  return result;
}

module.exports = { DISCORD_SINGLE_ID_KEYS, DISCORD_LIST_ID_KEYS, validateSnowflake, normalizeIdList, validateBotConfigInput };
