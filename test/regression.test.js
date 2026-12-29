const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

const originalLoad = Module._load;
let search = async () => [{ title: 'Song', url: 'https://youtu.be/abc', durationRaw: '1:00' }];
let stream = async () => ({ stream: {}, type: 'raw' });
const players = [];
const voice = {
  AudioPlayerStatus: { Idle: 'idle', Playing: 'playing', Paused: 'paused' },
  VoiceConnectionStatus: { Ready: 'ready', Destroyed: 'destroyed' },
  createAudioPlayer() {
    const player = new EventEmitter();
    player.state = { status: 'idle' };
    player.play = () => { player.state.status = 'playing'; };
    player.stop = () => { player.state.status = 'idle'; };
    players.push(player);
    return player;
  },
  createAudioResource: () => ({ volume: { setVolume() {} } }),
  joinVoiceChannel: ({ channelId }) => ({ joinConfig: { channelId }, state: { status: 'ready' }, subscribe() {}, destroy() { this.state.status = 'destroyed'; } }),
  entersState: async () => {},
};
Module._load = function(request, parent, isMain) {
  if (request === '@discordjs/voice') return voice;
  if (request === 'play-dl') return { search: (...args) => search(...args), stream: (...args) => stream(...args), video_info: async () => { throw new Error('unavailable'); } };
  return originalLoad.call(this, request, parent, isMain);
};
const MusicQueue = require('../MusicQueue');
const playCommand = require('../play');
Module._load = originalLoad;
const channel = (id = 'one') => ({ id, guild: { id: 'guild', members: { me: {} }, voiceAdapterCreator: {} }, permissionsFor: () => ({ has: () => true }) });
function interaction(id = 'one') {
  const voiceChannel = channel(id);
  return { member: { voice: { channel: voiceChannel } }, guild: voiceChannel.guild, guildId: 'guild', channel: { send: async () => {} }, user: { username: 'tester' }, options: { getString: () => 'song' }, reply: async function (value) { this.response = value; }, deferReply: async () => {}, editReply: async function (value) { this.response = value; } };
}

test('deployment reports missing configuration before making a request', async () => {
  const token = process.env.DISCORD_TOKEN;
  const clientId = process.env.CLIENT_ID;
  delete process.env.DISCORD_TOKEN;
  delete process.env.CLIENT_ID;
  try {
    await assert.rejects(require('../deploy-commands').deploy(), /DISCORD_TOKEN.*CLIENT_ID/);
  } finally {
    if (token !== undefined) process.env.DISCORD_TOKEN = token;
    if (clientId !== undefined) process.env.CLIENT_ID = clientId;
  }
});
test('queue retains player listeners after disconnect and advances a later session', async () => {
  const queue = new MusicQueue();
  await queue.join(channel(), null);
  await queue.addSong('first');
  await queue.start();
  queue._destroyConnection();
  await queue.join(channel(), null);
  queue.playing = false;
  await queue.addSong('second');
  await queue.start();
  await queue.addSong('third');
  queue.player.emit('idle');
  await new Promise(setImmediate);
  assert.equal(queue.current.title, 'Song');
  assert.equal(queue.songs.length, 0);
  queue.stop();
});
test('failed lookup does not leave an orphan queue or connection', async () => {
  search = async () => [];
  const queues = new Map();
  const request = interaction();
  await playCommand.execute(request, queues);
  assert.equal(queues.size, 0);
  search = async () => [{ title: 'Song', url: 'https://youtu.be/abc', durationRaw: '1:00' }];
});
test('rejects requests from a different active voice channel', async () => {
  const queue = new MusicQueue();
  await queue.join(channel('one'), null);
  const queues = new Map([['guild', queue]]);
  const request = interaction('two');
  await playCommand.execute(request, queues);
  assert.match(typeof request.response === 'string' ? request.response : request.response.content, /channel/i);
  assert.equal(queue.songs.length, 0);
  queue.stop();
});
test('stream preparation failure resets playback state', async () => {
  stream = async () => { throw new Error('unavailable'); };
  const queue = new MusicQueue();
  await queue.addSong('song');
  await queue.start();
  assert.equal(queue.playing, false);
  assert.equal(queue.current, null);
  queue.stop();
  stream = async () => ({ stream: {}, type: 'raw' });
});

test('command registry has all eight unique commands', () => {
  const commands = require('../commands');
  assert.deepEqual(commands.map((command) => command.data.toJSON().name).sort(),
    ['nowplaying', 'pause', 'play', 'queue', 'resume', 'skip', 'stop', 'volume']);
});
test('provider failure leaves active playback intact', async () => {
  const queue = new MusicQueue();
  await queue.join(channel(), null);
  await queue.addSong('first');
  await queue.start();
  const current = queue.current;
  search = async () => { throw new Error('provider failure'); };
  try {
    const queues = new Map([['guild', queue]]);
    await playCommand.execute(interaction(), queues);
    assert.equal(queues.get('guild'), queue);
    assert.equal(queue.current, current);
    assert.equal(queue.playing, true);
  } finally {
    search = async () => [{ title: 'Song', url: 'https://youtu.be/abc', durationRaw: '1:00' }];
    queue.stop();
  }
});
test('failed initial stream removes queue and connection', async () => {
  stream = async () => { throw new Error('unavailable'); };
  try {
    const queues = new Map();
    const request = interaction();
    await playCommand.execute(request, queues);
    assert.equal(queues.size, 0);
    assert.match(request.response, /Error/);
  } finally {
    stream = async () => ({ stream: {}, type: 'raw' });
  }
});
test('stopping while a stream is loading prevents it from starting', async () => {
  let resolveStream;
  stream = () => new Promise((resolve) => { resolveStream = resolve; });
  try {
    const queue = new MusicQueue();
    await queue.addSong('song');
    const pending = queue.start();
    queue.stop();
    resolveStream({ stream: {}, type: 'raw' });
    assert.equal(await pending, false);
    assert.equal(queue.playing, false);
    assert.equal(queue.current, null);
  } finally {
    stream = async () => ({ stream: {}, type: 'raw' });
  }
});

test('idle playback disconnects and an error advances once', async () => {
  const originalSetTimeout = global.setTimeout;
  const originalClearTimeout = global.clearTimeout;
  let disconnect;
  global.setTimeout = (callback) => { disconnect = callback; return 1; };
  global.clearTimeout = () => {};
  try {
    const queue = new MusicQueue();
    await queue.join(channel(), null);
    await queue.addSong('first');
    await queue.start();
    await queue.addSong('second');
    const connection = queue.connection;
    queue.player.emit('error', new Error('simulated'));
    queue.player.emit('idle');
    await new Promise(setImmediate);
    assert.equal(queue.songs.length, 0);
    assert.equal(queue.playing, true);
    queue.player.emit('idle');
    assert.equal(queue.playing, false);
    disconnect();
    assert.equal(connection.state.status, 'destroyed');
    assert.equal(queue.connection, null);
    queue.stop();
  } finally {
    global.setTimeout = originalSetTimeout;
    global.clearTimeout = originalClearTimeout;
  }
});
test('same-channel request adds to existing playback', async () => {
  const queue = new MusicQueue();
  await queue.join(channel(), null);
  await queue.addSong('first');
  await queue.start();
  try {
    const request = interaction();
    await playCommand.execute(request, new Map([['guild', queue]]));
    assert.match(request.response, /Added to queue/);
    assert.equal(queue.songs.length, 1);
  } finally { queue.stop(); }
});
test('unavailable video URL does not leave a queue', async () => {
  const queues = new Map();
  const request = interaction();
  request.options.getString = () => 'https://youtu.be/missing';
  await playCommand.execute(request, queues);
  assert.equal(queues.size, 0);
  assert.match(request.response, /unavailable/);
});

test('a pending song lookup keeps an idle voice connection alive', async () => {
  let resolveSearch;
  let lookupStarted;
  const started = new Promise((resolve) => { lookupStarted = resolve; });
  const originalSetTimeout = global.setTimeout;
  const originalClearTimeout = global.clearTimeout;
  let timers = 0;
  global.setTimeout = () => { timers++; return timers; };
  global.clearTimeout = () => {};
  try {
    const queue = new MusicQueue();
    await queue.join(channel(), null);
    await queue.addSong('first');
    await queue.start();
    search = () => { lookupStarted(); return new Promise((resolve) => { resolveSearch = resolve; }); };
    const pending = playCommand.execute(interaction(), new Map([['guild', queue]]));
    await started;
    queue.player.emit('idle');
    assert.equal(timers, 0);
    resolveSearch([{ title: 'Next', url: 'https://youtu.be/next', durationRaw: '1:00' }]);
    await pending;
    assert.equal(queue.current.title, 'Next');
    assert.ok(queue.connection);
    queue.stop();
  } finally {
    search = async () => [{ title: 'Song', url: 'https://youtu.be/abc', durationRaw: '1:00' }];
    global.setTimeout = originalSetTimeout;
    global.clearTimeout = originalClearTimeout;
  }
});
