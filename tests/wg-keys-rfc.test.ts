// generateWgKeypair's public key must equal X25519(private, 9) as computed by Node's own crypto (U-R6a).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, diffieHellman } from 'node:crypto';
import { generateWgKeypair } from '../src/lib/wgKeys';

const b64url = (b: Buffer) => b.toString('base64url');
const basePoint = createPublicKey({
  key: { kty: 'OKP', crv: 'X25519', x: b64url(Buffer.concat([Buffer.from([9]), Buffer.alloc(31)])) },
  format: 'jwk'
});

test('public key matches Node X25519 for 64 random keys', () => {
  for (let i = 0; i < 64; i++) {
    const kp = generateWgKeypair();
    const priv = Buffer.from(kp.privateKey, 'base64');
    const der = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), priv]);
    const privateKey = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    const expected = diffieHellman({ privateKey, publicKey: basePoint }).toString('base64');
    assert.equal(kp.publicKey, expected);
  }
});
