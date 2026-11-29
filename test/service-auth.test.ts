import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { SignJWT, importPKCS8 } from 'jose';
import { ServiceSigner, ServiceVerifier } from '../src/service-auth.js';

function keypair() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    privB64: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' }) as string).toString('base64'),
    pubB64: Buffer.from(publicKey.export({ type: 'spki', format: 'pem' }) as string).toString('base64'),
  };
}

const gateway = keypair();
const intruder = keypair();

const signer = (name: string, privB64: string) =>
  ServiceSigner.fromEnv({ SERVICE_NAME: name, SERVICE_PRIVATE_KEY_B64: privB64 });
const verifier = (name: string) =>
  ServiceVerifier.fromEnv({ SERVICE_NAME: name, TRUSTED_SERVICE_KEYS: JSON.stringify({ gateway: gateway.pubB64 }) });

test('accepts a token from a trusted caller meant for this service', async () => {
  const token = await (await signer('gateway', gateway.privB64)).tokenFor('data', {
    id: '11111111-1111-4111-8111-111111111111',
    role: 'student',
  });
  const caller = await (await verifier('data')).verify(token);
  assert.equal(caller.service, 'gateway');
  assert.deepEqual(caller.user, { id: '11111111-1111-4111-8111-111111111111', role: 'student' });
});

test('rejects a token meant for another service', async () => {
  const token = await (await signer('gateway', gateway.privB64)).tokenFor('ai');
  await assert.rejects((await verifier('data')).verify(token));
});

test('rejects a token signed with an untrusted key, even if it claims a trusted name', async () => {
  const token = await (await signer('gateway', intruder.privB64)).tokenFor('data');
  await assert.rejects((await verifier('data')).verify(token));
});

test('rejects an issuer that is not trusted at all', async () => {
  const token = await (await signer('qbank', intruder.privB64)).tokenFor('data');
  await assert.rejects((await verifier('data')).verify(token), /untrusted issuer/);
});

test('rejects an expired token', async () => {
  const key = await importPKCS8(Buffer.from(gateway.privB64, 'base64').toString(), 'ES256');
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: 'ES256' })
    .setIssuer('gateway')
    .setAudience('data')
    .setIssuedAt(now - 600)
    .setExpirationTime(now - 540)
    .setJti('x')
    .sign(key);
  await assert.rejects((await verifier('data')).verify(token));
});

test('accepts either key while a caller key is being rotated', async () => {
  const next = keypair();
  const v = await ServiceVerifier.fromEnv({
    SERVICE_NAME: 'data',
    TRUSTED_SERVICE_KEYS: JSON.stringify({ gateway: [gateway.pubB64, next.pubB64] }),
  });
  for (const priv of [gateway.privB64, next.privB64]) {
    const token = await (await signer('gateway', priv)).tokenFor('data');
    assert.equal((await v.verify(token)).service, 'gateway');
  }
  const forged = await (await signer('gateway', intruder.privB64)).tokenFor('data');
  await assert.rejects(v.verify(forged));
});

test('rejects an unsigned (alg none) token', async () => {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const token = `${b64({ alg: 'none' })}.${b64({ iss: 'gateway', aud: 'data', iat: now, exp: now + 60, jti: 'x' })}.`;
  await assert.rejects((await verifier('data')).verify(token));
});
