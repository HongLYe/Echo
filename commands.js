const play = require('./play');
const { skip, stop, pause, resume, queueCmd, volume, nowplaying } = require('./playback-commands');

module.exports = [play, skip, stop, pause, resume, queueCmd, volume, nowplaying];
