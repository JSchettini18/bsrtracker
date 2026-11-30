import { RECURSO_URL, issuerSupabase } from '../lib/oauth.js';

// Metadata OAuth pública (RFC 9728): sem requireCronSecret.
export default async function handler(req, res) {
  return res.status(200).json({
    resource: RECURSO_URL,
    authorization_servers: [issuerSupabase()],
    bearer_methods_supported: ['header'],
    resource_name: 'BSR Tracker',
  });
}
