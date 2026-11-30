import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from 'jose';
import { criarVerificador, naoAutorizado, METADATA_URL } from '../api/lib/oauth.js';

const ISSUER = 'https://proj.supabase.co/auth/v1';
const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...(await exportJWK(publicKey)), alg: 'ES256', kid: 'k1' };
const jwks = createLocalJWKSet({ keys: [jwk] });
const verificar = criarVerificador({ jwks, issuer: ISSUER });

async function assinar({ iss = ISSUER, aud = 'authenticated', exp = '1h', key = privateKey } = {}) {
  const jwt = new SignJWT({ client_id: 'abc' })
    .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
    .setIssuer(iss).setAudience(aud).setIssuedAt();
  jwt.setExpirationTime(exp);
  return jwt.sign(key);
}

test('token válido retorna claims e token', async () => {
  const token = await assinar();
  const r = await verificar(`Bearer ${token}`);
  assert.equal(r.claims.client_id, 'abc');
  assert.equal(r.token, token);
});

test('header ausente ou malformado retorna null', async () => {
  assert.equal(await verificar(undefined), null);
  assert.equal(await verificar('Basic x'), null);
  assert.equal(await verificar('Bearer '), null);
});

test('exp passado retorna null', async () => {
  const token = await assinar({ exp: Math.floor(Date.now() / 1000) - 3600 });
  assert.equal(await verificar(`Bearer ${token}`), null);
});

test('issuer de outro projeto retorna null', async () => {
  const token = await assinar({ iss: 'https://outro.supabase.co/auth/v1' });
  assert.equal(await verificar(`Bearer ${token}`), null);
});

test('audience errada retorna null', async () => {
  const token = await assinar({ aud: 'anon' });
  assert.equal(await verificar(`Bearer ${token}`), null);
});

test('assinado com outra chave retorna null', async () => {
  const outra = await generateKeyPair('ES256');
  const token = await assinar({ key: outra.privateKey });
  assert.equal(await verificar(`Bearer ${token}`), null);
});

test('naoAutorizado responde 401 com WWW-Authenticate', () => {
  const calls = {};
  const res = {
    status(c) { calls.status = c; return this; },
    setHeader(k, v) { calls.header = [k, v]; return this; },
    json(b) { calls.body = b; return this; },
  };
  naoAutorizado(res);
  assert.equal(calls.status, 401);
  assert.deepEqual(calls.header, ['WWW-Authenticate', `Bearer resource_metadata="${METADATA_URL}"`]);
  assert.equal(METADATA_URL, 'https://bsrtracker.vercel.app/.well-known/oauth-protected-resource');
  assert.deepEqual(calls.body, { error: 'unauthorized' });
});
