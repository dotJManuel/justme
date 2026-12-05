import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { AuthService } from '../auth.service';
import { SupabaseService } from '../supabase.service';
import { Button } from '../ui/button';
import { Logo } from '../ui/logo';

/**
 * Autorización OAuth: una app externa (Gemini, por ejemplo) pide acceso a JustMe por su MCP y aquí se aprueba o se
 * rechaza. Supabase Auth manda a /oauth/consent?authorization_id=… (ver supabase/functions/mcp/README.md).
 */
@Component({
  selector: 'app-consent-page',
  imports: [Button, Logo],
  template: `
    <main>
      <div class="brand"><ui-logo [size]="36" /><span>JustMe</span></div>
      @if (error()) {
        <p class="error" role="alert">{{ error() }}</p>
      } @else if (request(); as r) {
        <h1>¿Dar acceso a {{ r.name }}?</h1>
        <p>Podrá ver y cambiar tus misiones, docs y finanzas.</p>
        <dl>
          <dt>Cuenta</dt>
          <dd>{{ auth.user()?.email }}</dd>
          <dt>Te regresará a</dt>
          <dd>{{ r.redirectUri }}</dd>
        </dl>
        <p class="hint">Autoriza solo si tú acabas de iniciar esta conexión.</p>
        <button uiBtn block type="button" [disabled]="busy()" (click)="decide(true)">Autorizar</button>
        <button uiBtn variant="secondary" block type="button" [disabled]="busy()" (click)="decide(false)">Rechazar</button>
      } @else {
        <p role="status">Un momento…</p>
      }
    </main>
  `,
  styles: `
    :host { display: block; }
    main { max-width: 400px; margin: 0 auto; padding: var(--sp-8) var(--sp-4) var(--sp-6); display: flex; flex-direction: column; gap: var(--sp-4); }
    .brand { display: flex; align-items: center; gap: 10px; font-size: 20px; font-weight: 700; }
    h1 { font-size: 24px; line-height: 32px; font-weight: 700; }
    dl { display: grid; gap: 4px; margin: 0; }
    dt { font-size: 13px; color: var(--tx2); font-weight: 600; }
    dd { margin: 0 0 8px; overflow-wrap: anywhere; }
    .hint { font-size: 14px; color: var(--tx2); }
    .error { padding: 10px 12px; border-radius: var(--rf-2); background: var(--rds); color: var(--rd); }
  `,
})
export class ConsentPage {
  protected readonly auth = inject(AuthService);
  private readonly oauth = inject(SupabaseService).client.auth.oauth;
  private readonly id = inject(ActivatedRoute).snapshot.queryParamMap.get('authorization_id') ?? '';

  protected readonly request = signal<{ name: string; redirectUri: string } | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  private readonly expired = 'La solicitud no es válida o ya venció. Vuelve a iniciar la conexión desde la otra app.';

  constructor() {
    void this.load();
  }

  private async load() {
    if (!this.id) return this.error.set(this.expired);
    const { data, error } = await this.oauth.getAuthorizationDetails(this.id);
    if (error || !data) return this.error.set(this.expired);
    // Si ya se había autorizado antes, Supabase solo devuelve a dónde regresar.
    if (!('authorization_id' in data)) return window.location.assign(data.redirect_url);
    this.request.set({ name: data.client.name, redirectUri: data.redirect_uri });
  }

  protected async decide(approve: boolean) {
    this.busy.set(true);
    // Al terminar, supabase-js redirige solo a la app que pidió el acceso.
    const { error } = approve
      ? await this.oauth.approveAuthorization(this.id)
      : await this.oauth.denyAuthorization(this.id);
    if (error) {
      this.busy.set(false);
      this.error.set(this.expired);
    }
  }
}
