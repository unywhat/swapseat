// Passes small encrypted messages between two apps that know the same code.
// Public MQTT servers carry them; two are used so that one may be down.
const crypto = require('node:crypto');
const mqtt = require('mqtt');
const { room } = require('./code');

const SERVERS = (process.env.SWAPSEAT_SERVERS ||
  'wss://broker.emqx.io:8084/mqtt,wss://broker.hivemq.com:8884/mqtt').split(',');
const MAX_BYTES = 64 * 1024;

class Meet {
  constructor(onOnline) {
    this.rooms = new Map(); // topic -> { room, handler, seen }
    this.clients = SERVERS.map((url) => {
      const client = mqtt.connect(url, {
        clientId: `ss-${crypto.randomBytes(8).toString('hex')}`,
        reconnectPeriod: 4000,
        connectTimeout: 10000,
      });
      const status = () => onOnline(this.online);
      client.on('connect', status).on('close', status).on('error', () => {});
      client.on('message', (topic, data) => this.receive(topic, data));
      return client;
    });
  }

  get online() {
    return this.clients.some((c) => c.connected);
  }

  receive(topic, data) {
    const entry = this.rooms.get(topic);
    if (!entry || data.length > MAX_BYTES) return;
    const msg = entry.room.open(data);
    if (!msg || typeof msg.id !== 'string' || entry.seen.has(msg.id)) return;
    entry.seen.add(msg.id);
    entry.handler(msg);
  }

  /** Joins the room for a code. Returns { send, leave }. */
  join(code, handler) {
    const r = room(code);
    const entry = { room: r, handler, seen: new Set() };
    this.rooms.set(r.topic, entry);
    for (const c of this.clients) c.subscribe(r.topic, { qos: 1 }, () => {});
    return {
      send: (msg) => {
        const id = crypto.randomBytes(12).toString('hex');
        entry.seen.add(id); // ignore our own echo
        const data = r.seal({ ...msg, id });
        for (const c of this.clients) if (c.connected) c.publish(r.topic, data, { qos: 1 });
      },
      leave: () => {
        if (this.rooms.get(r.topic) !== entry) return;
        this.rooms.delete(r.topic);
        for (const c of this.clients) c.unsubscribe(r.topic, () => {});
      },
    };
  }

  close() {
    for (const c of this.clients) c.end(true);
  }
}

module.exports = { Meet };
