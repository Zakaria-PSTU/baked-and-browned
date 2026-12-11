import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AuthAttemptSupersededError } from '../../core/auth/auth-attempt';
import { AuthService } from '../../core/auth/auth.service';
import { checkoutReturnUrl, safeReturnUrl } from '../../core/auth/safe-return-url';
import { userMessage } from '../../core/http/problem';
import { normalizeBdMobile } from './phone';

@Component({
  selector: 'bb-login-page',
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './login-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LoginPage {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  /** `?returnUrl=` (bound by the router); only in-app paths are followed. */
  readonly returnUrl = input<string | undefined>();

  /** Carried to registration when the customer came from checkout. */
  protected readonly registerParams = computed(() => {
    const returnUrl = checkoutReturnUrl(this.returnUrl());
    return returnUrl ? { returnUrl } : {};
  });

  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly form = new FormGroup({
    identifier: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(255)],
    }),
    password: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });

  protected submit(): void {
    if (this.form.invalid || this.submitting()) {
      this.form.markAllAsTouched();
      return;
    }
    const { identifier, password } = this.form.getRawValue();
    const normalized = identifier.includes('@') ? identifier.trim() : normalizeBdMobile(identifier);
    this.submitting.set(true);
    this.error.set(null);
    // Leaving the page cancels the attempt: its late response is dropped and its session ended.
    this.auth
      .login(normalized, password)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (outcome) => {
          if (outcome.kind === 'signed-in') {
            void this.router.navigateByUrl(safeReturnUrl(this.returnUrl(), '/account'));
            return;
          }
          // 8C.1 only: the verification step (8C.2) does not exist yet, so nobody can answer this
          // challenge. Drop it and the password rather than leave either sitting in memory.
          this.auth.cancelMfa();
          this.form.reset();
          this.error.set(
            'This account needs a verification code, and this page cannot ask for one yet.',
          );
          this.submitting.set(false);
        },
        error: (err: unknown) => {
          if (!(err instanceof AuthAttemptSupersededError)) {
            this.error.set(userMessage(err, 'Could not log in. Please try again.'));
          }
          this.submitting.set(false);
        },
      });
  }
}
