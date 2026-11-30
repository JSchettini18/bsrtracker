import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { verificarToken, naoAutorizado } from '../lib/oauth.js';
import { clienteDoUsuario } from '../lib/dados.js';
import { criarServidor } from '../lib/ferramentas.js';

export const config = { maxDuration: 60 };

// MCP remoto, somente leitura, sem estado (um servidor por requisição).
// Exceção à regra do requireCronSecret: a autenticação aqui é OAuth (token do Supabase Auth),
// repassado ao PostgREST para o RLS valer. Nunca usar a service key aqui.
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method_not_allowed' });
  }

  const auth = await verificarToken(req.headers.authorization);
  if (!auth) return naoAutorizado(res);

  const server = criarServidor(clienteDoUsuario(auth.token));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error('[mcp] erro no transporte', err);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Erro interno' }, id: null });
    }
  }
}
