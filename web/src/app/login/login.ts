import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '../auth.service';
import { Icon } from '../icons/icon';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Logo } from '../ui/logo';

@Component({
  selector: 'app-login',
  imports: [Button, Icon, Input, Logo],
  templateUrl: './login.html',
  styleUrl: './login.css',
})
export class Login {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly email = signal('');
  protected readonly password = signal('');
  protected readonly registering = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly info = signal('');

  protected toggleMode() {
    this.registering.update((v) => !v);
    this.error.set('');
    this.info.set('');
  }

  protected async submit() {
    this.error.set('');
    this.info.set('');
    this.busy.set(true);
    try {
      if (this.registering()) {
        const { error, needsConfirmation } = await this.auth.signUp(this.email(), this.password());
        if (error) return this.error.set(error);
        if (needsConfirmation) {
          return this.info.set('Cuenta creada. Revisa tu correo para confirmarla y luego inicia sesión.');
        }
      } else {
        const error = await this.auth.signIn(this.email(), this.password());
        if (error) return this.error.set(error);
      }
      // Solo se regresa a la pantalla de autorización; cualquier otra dirección se ignora.
      const back = this.route.snapshot.queryParamMap.get('returnUrl');
      await this.router.navigateByUrl(back?.startsWith('/oauth/consent?') ? back : '/');
    } finally {
      this.busy.set(false);
    }
  }
}
