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
  Module._load = function(request, parent, isMain) {
    if (request === 'dotenv') return { config() {} };
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    await assert.rejects(require('../deploy-commands').deploy(), /DISCORD_TOKEN.*CLIENT_ID/);
  } finally {
    Module._load = originalLoad;
    if (token !== undefined) process.env.DISCORD_TOKEN = token;
    if (clientId !== undefined) process.env.CLIENT_ID = clientId;
  }
});

test('deployment sends the shared command registry to the application route', async () => {
  const deploymentPath = require.resolve('../deploy-commands');
  const cachedDeployment = require.cache[deploymentPath];
  const oldToken = process.env.DISCORD_TOKEN;
  const oldClientId = process.env.CLIENT_ID;
  const calls = [];
  class FakeRest {
    constructor(options) { calls.push(['version', options.version]); }
    setToken(token) { calls.push(['token', token]); return this; }
    async put(route, options) { calls.push(['put', route, options]); }
  }
  process.env.DISCORD_TOKEN = 'test-token';
  process.env.CLIENT_ID = 'test-client';
  delete require.cache[deploymentPath];
  Module._load = function(request, parent, isMain) {
    if (request === 'dotenv') return { config() {} };
    if (request === 'discord.js') {
      return { REST: FakeRest, Routes: { applicationCommands: (clientId) => `/applications/${clientId}/commands` } };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    await require('../deploy-commands').deploy();
    assert.deepEqual(calls.slice(0, 2), [['version', '10'], ['token', 'test-token']]);
    assert.equal(calls[2][0], 'put');
    assert.equal(calls[2][1], '/applications/test-client/commands');
    assert.deepEqual(calls[2][2].body.map((command) => command.name).sort(),
      ['nowplaying', 'pause', 'play', 'queue', 'resume', 'skip', 'stop', 'volume']);
  } finally {
    Module._load = originalLoad;
    if (cachedDeployment) require.cache[deploymentPath] = cachedDeployment;
    else delete require.cache[deploymentPath];
    if (oldToken === undefined) delete process.env.DISCORD_TOKEN;
    else process.env.DISCORD_TOKEN = oldToken;
    if (oldClientId === undefined) delete process.env.CLIENT_ID;
    else process.env.CLIENT_ID = oldClientId;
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

test('play rejects missing voice membership and missing bot permissions before deferring', async () => {
  const absent = interaction();
  absent.member.voice.channel = null;
  absent.deferReply = () => { throw new Error('must not defer'); };
  await playCommand.execute(absent, new Map());
  assert.deepEqual(absent.response, { content: '❌ You must be in a voice channel!', ephemeral: true });

  const denied = interaction();
  denied.member.voice.channel.permissionsFor = () => ({ has: () => false });
  denied.deferReply = () => { throw new Error('must not defer'); };
  await playCommand.execute(denied, new Map());
  assert.match(denied.response.content, /permission to connect or speak/);
  assert.equal(denied.response.ephemeral, true);
});

test('playback commands report missing state privately for their guild', async () => {
  const commands = require('../playback-commands');
  const queues = new Map([['another-guild', { playing: true, current: { title: 'Other' }, songs: [] }]]);
  for (const name of ['skip', 'stop', 'pause', 'resume', 'queueCmd', 'volume', 'nowplaying']) {
    const request = interaction();
    await commands[name].execute(request, queues);
    assert.equal(request.response.ephemeral, true, name);
    assert.match(request.response.content, /Nothing|empty/, name);
  }
  assert.equal(queues.size, 1);
});

test('playback command responses and state changes preserve their contracts', async () => {
  const commands = require('../playback-commands');
  const calls = [];
  const queue = {
    playing: true, connection: {}, volume: 80,
    current: { title: 'Current', duration: '1:00', requestedBy: 'tester' },
    songs: Array.from({ length: 12 }, (_, i) => ({ title: `Song ${i + 1}`, duration: '2:00' })),
    skip: () => calls.push('skip'), stop: () => calls.push('stop'),
    pause: () => true, resume: () => true,
    setVolume: (value) => { queue.volume = value; },
  };
  const queues = new Map([['guild', queue], ['other', { playing: true }]]);
  for (const [name, expected] of [
    ['skip', /Skipped/], ['pause', /Paused/], ['resume', /Resumed/],
    ['queueCmd', /and 2 more/], ['nowplaying', /Current.*requested by \*\*tester\*\*/],
    ['volume', /Volume set to \*\*0%\*\*/], ['stop', /Stopped and cleared/],
  ]) {
    const request = interaction();
    request.options.getInteger = () => 0;
    await commands[name].execute(request, queues);
    assert.equal(request.response.ephemeral, true, name);
    assert.match(request.response.content, expected, name);
    if (name === 'queueCmd') {
      assert.match(request.response.content, /10\. Song 10/);
      assert.doesNotMatch(request.response.content, /11\. Song 11/);
    }
  }
  assert.equal(queue.volume, 0);
  assert.deepEqual(calls, ['skip', 'stop']);
  assert.equal(queues.has('guild'), false);
  assert.equal(queues.has('other'), true);
});

test('pause and resume distinguish already paused and not paused', async () => {
  const { pause, resume } = require('../playback-commands');
  const queues = new Map([['guild', { playing: true, pause: () => false, resume: () => false }]]);
  const pauseRequest = interaction();
  const resumeRequest = interaction();
  await pause.execute(pauseRequest, queues);
  await resume.execute(resumeRequest, queues);
  assert.match(pauseRequest.response.content, /Already paused/);
  assert.match(resumeRequest.response.content, /Not paused/);
});

test('concurrent play requests in one guild preserve request order', async () => {
  let finishFirst;
  let signalFirst;
  const firstStarted = new Promise((resolve) => { signalFirst = resolve; });
  const searches = [];
  search = (query) => {
    searches.push(query);
    if (query === 'first') {
      signalFirst();
      return new Promise((resolve) => { finishFirst = resolve; });
    }
    return Promise.resolve([{ title: query, url: `https://youtu.be/${query}`, durationRaw: '1:00' }]);
  };
  const queues = new Map();
  const first = interaction();
  const second = interaction();
  first.options.getString = () => 'first';
  second.options.getString = () => 'second';
  try {
    const firstPending = playCommand.execute(first, queues);
    await firstStarted;
    const secondPending = playCommand.execute(second, queues);
    await new Promise(setImmediate);
    assert.deepEqual(searches, ['first']);
    finishFirst([{ title: 'first', url: 'https://youtu.be/first', durationRaw: '1:00' }]);
    await Promise.all([firstPending, secondPending]);
    assert.deepEqual(searches, ['first', 'second']);
    assert.equal(queues.get('guild').current.title, 'first');
    assert.equal(queues.get('guild').songs[0].title, 'second');
    assert.match(first.response, /Starting/);
    assert.match(second.response, /Added to queue/);
  } finally {
    queues.get('guild')?.stop();
    search = async () => [{ title: 'Song', url: 'https://youtu.be/abc', durationRaw: '1:00' }];
  }
});

test('stopping during stream preparation destroys a late stream', async () => {
  let resolveStream;
  let destroyed = false;
  stream = () => new Promise((resolve) => { resolveStream = resolve; });
  try {
    const queue = new MusicQueue();
    await queue.addSong('song');
    const pending = queue.start();
    queue.stop();
    resolveStream({ stream: { destroy() { destroyed = true; } }, type: 'raw' });
    assert.equal(await pending, false);
    assert.equal(destroyed, true);
    assert.equal(queue.player.state.status, 'idle');
  } finally {
    stream = async () => ({ stream: {}, type: 'raw' });
  }
});

test('song lookup validates input and maps rate limiting without queuing a song', async () => {
  const queue = new MusicQueue();
  await assert.rejects(queue.addSong('  '), /valid song name/);
  search = async () => { throw new Error('rate limit'); };
  try {
    await assert.rejects(queue.addSong('song'), /Rate limit reached/);
    assert.equal(queue.songs.length, 0);
  } finally {
    search = async () => [{ title: 'Song', url: 'https://youtu.be/abc', durationRaw: '1:00' }];
  }
});
