import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { TrendingUp } from 'lucide-react';
import type { OAuthAuthorizationDetails } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

function hostOf(uri: string): string {
  try {
    return new URL(uri).host || uri;
  } catch {
    return uri;
  }
}

export default function OAuthConsent() {
  const [params] = useSearchParams();
  const authorizationId = params.get('authorization_id');
  const [details, setDetails] = useState<OAuthAuthorizationDetails | null>(null);
  const [error, setError] = useState<string | null>(authorizationId ? null : 'Link de autorização inválido.');
  const [loading, setLoading] = useState(!!authorizationId);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!authorizationId) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
      if (cancelled) return;
      if (error) {
        setError(error.message);
      } else if (data && 'authorization_id' in data) {
        setDetails(data);
      } else if (data && 'redirect_url' in data && data.redirect_url) {
        // Consentimento já dado antes: volta direto ao cliente.
        window.location.href = data.redirect_url;
        return;
      } else {
        setError('Resposta de autorização inesperada.');
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [authorizationId]);

  const decide = async (approve: boolean) => {
    if (!authorizationId) return;
    setBusy(true);
    setError(null);
    const { data, error } = approve
      ? await supabase.auth.oauth.approveAuthorization(authorizationId)
      : await supabase.auth.oauth.denyAuthorization(authorizationId);
    if (error || !data) {
      setError(error?.message ?? 'Não foi possível concluir a autorização.');
      setBusy(false);
      return;
    }
    window.location.href = data.redirect_url;
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-gray-950 flex items-center justify-center px-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="bg-primary p-1.5 rounded-lg">
              <TrendingUp className="h-6 w-6 text-primary-foreground" />
            </div>
            <div>
              <CardTitle className="text-xl">BSR Tracker</CardTitle>
              <CardDescription>Autorizar acesso</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading && <p className="text-sm text-muted-foreground">Carregando...</p>}
          {error && <p className="text-sm text-destructive">{error}</p>}
          {details && (
            <>
              <p className="text-sm">
                <strong>{details.client.name}</strong> quer acessar o BSR Tracker com a conta{' '}
                <strong>{details.user.email}</strong>. O acesso é somente leitura.
              </p>
              <p className="text-xs text-muted-foreground">
                Após decidir, você volta para {hostOf(details.redirect_uri)}.
              </p>
              <div className="flex gap-2">
                <Button className="flex-1" disabled={busy} onClick={() => decide(true)}>
                  Permitir
                </Button>
                <Button variant="outline" className="flex-1" disabled={busy} onClick={() => decide(false)}>
                  Negar
                </Button>
              </div>
            </>
          )}
          <button
            type="button"
            className="text-xs text-muted-foreground underline"
            onClick={() => supabase.auth.signOut()}
          >
            Sair e entrar com outra conta
          </button>
        </CardContent>
      </Card>
    </div>
  );
}
