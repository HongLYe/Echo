require('dotenv').config();
const { REST, Routes } = require('discord.js');
const commands = require('./commands');

async function deploy() {
  const missing = ['DISCORD_TOKEN', 'CLIENT_ID'].filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
  console.log('🔄 Registering slash commands...');
  await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), {
    body: commands.map((command) => command.data.toJSON()),
  });
  console.log('✅ Slash commands registered successfully!');
}

if (require.main === module) {
  deploy().catch((error) => {
    console.error('❌ Failed to register commands:', error.message);
    process.exitCode = 1;
  });
}
module.exports = { deploy };
