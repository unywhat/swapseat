// Connection codes, and the encryption derived from them.
//
// A code carries 80 random bits. Everything sent through the public meeting
// servers is encrypted with a key made from the code, so those servers cannot
// read it, change it, or put themselves in the middle of the video connection.
const crypto = require('node:crypto');

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // no I, L, O, U
const LENGTH = 16;

function newCode() {
  const chars = [...crypto.randomBytes(LENGTH)].map((b) => ALPHABET[b & 31]).join('');
  return chars.match(/.{4}/g).join('-');
}

/** Accepts sloppy typing; returns the 16 plain characters, or null. */
function parseCode(text) {
  const plain = String(text).toUpperCase().replace(/[\s-]/g, '')
    .replace(/O/g, '0').replace(/[IL]/g, '1');
  return plain.length === LENGTH && [...plain].every((c) => ALPHABET.includes(c)) ? plain : null;
}

function room(code) {
  const plain = parseCode(code);
  if (!plain) throw new Error('Not a valid code');
  const derive = (info, size) =>
    Buffer.from(crypto.hkdfSync('sha256', plain, 'swapseat-v1', info, size));
  const topic = `swapseat/1/${derive('topic', 16).toString('hex')}`;
  const key = derive('key', 32);
  const aad = Buffer.from(topic);

  return {
    topic,
    seal(message) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv).setAAD(aad);
      const body = Buffer.concat([c.update(JSON.stringify(message), 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]);
    },
    /** Returns the message, or null when it was not made with this code. */
    open(data) {
      try {
        const d = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 });
        d.setAAD(aad).setAuthTag(data.subarray(12, 28));
        return JSON.parse(Buffer.concat([d.update(data.subarray(28)), d.final()]).toString('utf8'));
      } catch {
        return null;
      }
    },
  };
}

module.exports = { newCode, parseCode, room };
