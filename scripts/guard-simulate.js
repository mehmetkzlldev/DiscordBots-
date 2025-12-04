// scripts/guard-simulate.js
// Usage:
// TOKEN=your_bot_token SIM_GUILD_ID=... SIM_USER_ID=... node scripts/guard-simulate.js

const { Client, GatewayIntentBits } = require('discord.js');
const EnhancedGuard = require('../src/guard/enhancedGuard');

const token = process.env.TOKEN || process.env.DISCORD_TOKEN;
const guildId = process.env.SIM_GUILD_ID;
const userId = process.env.SIM_USER_ID;
const action = process.env.SIM_ACTION || 'CHANNEL_DELETE';
const attempts = parseInt(process.env.SIM_ATTEMPTS || '6', 10);
const delayMs = parseInt(process.env.SIM_DELAY_MS || '300', 10);

if (!token || !guildId || !userId) {
  console.error('Missing env: TOKEN, SIM_GUILD_ID, SIM_USER_ID are required');
  process.exit(1);
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once('ready', async () => {
  console.log('Client ready. Running guard simulation...');
  const guard = new EnhancedGuard(client);

  let count = 0;
  const id = setInterval(() => {
    count++;
    const limited = guard.isRateLimited(guildId, userId, action);
    console.log(`Sim ${count}/${attempts} -> isRateLimited returned: ${limited}`);
    if (count >= attempts) {
      clearInterval(id);
      console.log('Simulation finished. Exiting in 2s');
      setTimeout(() => process.exit(0), 2000);
    }
  }, delayMs);
});

client.login(token).catch((e) => {
  console.error('Login error', e);
  process.exit(1);
});
