const { SlashCommandBuilder, PermissionFlagsBits } = require("discord.js");
const MusicQueue = require("./MusicQueue");

const pendingRequests = new Map();

module.exports = {
  data: new SlashCommandBuilder()
    .setName("play")
    .setDescription("Play a song from YouTube (URL or search query)")
    .addStringOption((opt) =>
      opt
        .setName("query")
        .setDescription("YouTube URL or song name to search")
        .setRequired(true)
    ),

  async execute(interaction, queues) {
    // Check voice channel permissions before deferring
    const voiceChannel = interaction.member?.voice?.channel;
    if (!voiceChannel) {
      return interaction.reply({ 
        content: "❌ You must be in a voice channel!", 
        ephemeral: true 
      });
    }

    // Check bot permissions
    const botPermissions = voiceChannel.permissionsFor(interaction.guild.members.me);
    if (!botPermissions.has(PermissionFlagsBits.Connect) || !botPermissions.has(PermissionFlagsBits.Speak)) {
      return interaction.reply({ 
        content: "❌ I don't have permission to connect or speak in that voice channel!", 
        ephemeral: true 
      });
    }

    await interaction.deferReply({ ephemeral: false });

    const guildId = interaction.guildId;
    const previous = pendingRequests.get(guildId) || Promise.resolve();
    const current = previous.catch(() => {}).then(() => executePlay(interaction, queues, voiceChannel));
    pendingRequests.set(guildId, current);
    try {
      return await current;
    } finally {
      if (pendingRequests.get(guildId) === current) pendingRequests.delete(guildId);
    }
  },
};

async function executePlay(interaction, queues, voiceChannel) {
    const existingQueue = queues.get(interaction.guildId);
    if (existingQueue?.connection && existingQueue.connection.joinConfig.channelId !== voiceChannel.id) {
      return interaction.editReply("❌ Join my voice channel before adding songs.");
    }

    const query = interaction.options.getString("query");
    const guildId = interaction.guildId;

    if (!queues.has(guildId)) {
      queues.set(guildId, new MusicQueue());
    }

    const queue = queues.get(guildId);

    try {
      queue.holdIdleDisconnect();
      // Join voice if not already connected
      if (!queue.connection) {
        await queue.join(voiceChannel, interaction.channel);
      }

      const song = await queue.addSong(query);
      if (queues.get(guildId) !== queue) {
        queue.stop();
        throw new Error("Playback was stopped.");
      }
      song.requestedBy = interaction.user.username;

      const wasPlaying = queue.playing;
      const started = await queue.start();
      if (!started) throw new Error("Unable to start playback.");

      if (wasPlaying) {
        await interaction.editReply(
          `✅ Added to queue: **${song.title}** \`[${song.duration}]\` — requested by **${song.requestedBy}**`
        );
      } else {
        await interaction.editReply(
          `▶️ Starting: **${song.title}** \`[${song.duration}]\``
        );
      }
    } catch (err) {
      console.error("Play command error:", err);
      if (!queue.playing && queue.songs.length === 0) {
        queue.stop();
        if (queues.get(guildId) === queue) queues.delete(guildId);
      }
      
      // Sanitize error message for users
      let userFriendlyError = "An unexpected error occurred. Please try again.";
      
      if (err.message) {
        // Don't expose internal errors to users
        if (err.message.includes("No results")) {
          userFriendlyError = err.message;
        } else if (err.message.includes("expired") || err.message.includes("unavailable")) {
          userFriendlyError = err.message;
        } else if (err.message.includes("Rate limit")) {
          userFriendlyError = err.message;
        } else if (err.message.includes("permission")) {
          userFriendlyError = err.message;
        }
      }
      
      await interaction.editReply(`❌ Error: ${userFriendlyError}`);
    } finally {
      queue.releaseIdleDisconnect();
    }
 }
