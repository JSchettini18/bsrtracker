// Metadata OAuth pública (fallback para clientes que procuram no host do recurso): sem requireCronSecret.
export default async function handler(req, res) {
  try {
    const r = await fetch(`${process.env.SUPABASE_URL}/.well-known/oauth-authorization-server/auth/v1`);
    if (r.status !== 200) throw new Error(`status ${r.status}`);
    const json = await r.json();
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.status(200).json(json);
  } catch (err) {
    console.warn('[mcp] authorization server indisponível:', err.message);
    return res.status(502).json({ error: 'authorization server indisponível' });
  }
}
