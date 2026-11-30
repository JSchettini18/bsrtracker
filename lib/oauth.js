import { createRemoteJWKSet, jwtVerify } from 'jose';

export const RECURSO_URL = 'https://bsrtracker.vercel.app/api/mcp';
export const METADATA_URL = 'https://bsrtracker.vercel.app/.well-known/oauth-protected-resource';

export function issuerSupabase() {
  return `${process.env.SUPABASE_URL}/auth/v1`;
}

export function criarVerificador({ jwks, issuer }) {
  return async function verificar(authorizationHeader) {
    const m = /^Bearer\s+(\S+)$/i.exec(authorizationHeader || '');
    if (!m) return null;
    const token = m[1];
    try {
      const { payload } = await jwtVerify(token, jwks, { issuer, audience: 'authenticated' });
      return { token, claims: payload };
    } catch (err) {
      console.warn('[mcp] token inválido:', err.code);
      return null;
    }
  };
}

// JWKS remoto criado na primeira chamada (SUPABASE_URL só existe em runtime).
let verificadorPadrao;
export function verificarToken(authorizationHeader) {
  if (!verificadorPadrao) {
    const issuer = issuerSupabase();
    const jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
    verificadorPadrao = criarVerificador({ jwks, issuer });
  }
  return verificadorPadrao(authorizationHeader);
}

export function naoAutorizado(res) {
  res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${METADATA_URL}"`);
  return res.status(401).json({ error: 'unauthorized' });
}
