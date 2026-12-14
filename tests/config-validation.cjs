"use strict";

const assert = require("node:assert/strict");
const { validateSnowflake, normalizeIdList, validateBotConfigInput } = require("../lib/config-validation.cjs");
const idA = "12345678901234567";
const idB = "987654321098765432";
assert.equal(validateSnowflake(idA, "ID"), idA);
assert.equal(normalizeIdList(idA + ", " + idB + "\\n" + idA, "IDs"), idA + "," + idB);
assert.throws(() => validateSnowflake("12345", "ID"), /17 bis 20 Ziffern/);
assert.throws(() => validateSnowflake("12345678901234567890x", "ID"), /17 bis 20 Ziffern/);
assert.throws(() => normalizeIdList(idA + ",falsch", "IDs"), /17 bis 20 Ziffern/);
assert.deepEqual(validateBotConfigInput({
  DISCORD_CLIENT_ID: idA, DISCORD_ALLOWED_USER_IDS: idA + "; " + idB,
  MC_PORT: "019132", MC_HOST: "example.org"
}, ["DISCORD_CLIENT_ID", "DISCORD_ALLOWED_USER_IDS", "MC_PORT", "MC_HOST"]), {
  DISCORD_CLIENT_ID: idA, DISCORD_ALLOWED_USER_IDS: idA + "," + idB,
  MC_PORT: "19132", MC_HOST: "example.org"
});
assert.throws(() => validateBotConfigInput({ MC_PORT: "70000" }, ["MC_PORT"]), /Minecraft-Port/);
assert.throws(() => validateBotConfigInput({ DISCORD_GUILD_ID: "abc" }, ["DISCORD_GUILD_ID"]), /17 bis 20 Ziffern/);
console.log("Config validation tests passed: Discord Snowflakes, ID lists, field lengths and Minecraft port.");
