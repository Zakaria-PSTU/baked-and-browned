import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { UnsupportedBrowserError } from '../../core/auth/auth-attempt';
import {
  AuthLockTimeoutError,
  AuthQueueExpiredError,
  AuthRequestTimeoutError,
} from '../../core/auth/auth-deadlines';
import { AuthService } from '../../core/auth/auth.service';
import { webLocksAvailable } from '../../core/auth/cross-tab-lock';
import { checkoutReturnUrl } from '../../core/auth/safe-return-url';
import { SessionOwnerStore } from '../../core/auth/session-owner';
import { userMessage } from '../../core/http/problem';
import { BD_MOBILE_PATTERN, normalizeBdMobile } from './phone';

/** Contract `RegisterRequest` limits; the server validates them again. */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

/** ADR-0038 section 11. No browser is named: none has been verified yet. */
const UNSUPPORTED_BROWSER =
  'Secure sign-in requires browser features that are currently unavailable. Please use a supported, up-to-date browser with site storage enabled. You can still browse our menu without signing in.';

/** Only the sign-in that follows registration has deadlines, so the account exists by then. */
const CREATED_NOT_SIGNED_IN =
  'Your account was created, but signing you in took too long. Please log in.';

function isDeadline(err: unknown): boolean {
  return (
    err instanceof AuthLockTimeoutError ||
    err instanceof AuthQueueExpiredError ||
    err instanceof AuthRequestTimeoutError
  );
}

function bdMobile(control: AbstractControl<string>): ValidationErrors | null {
  return control.value && !BD_MOBILE_PATTERN.test(normalizeBdMobile(control.value))
    ? { bdMobile: true }
    : null;
}

function passwordsMatch(group: AbstractControl): ValidationErrors | null {
  const password = group.get('password')?.value as string | undefined;
  const confirm = group.get('confirmPassword')?.value as string | undefined;
  return confirm && password !== confirm ? { passwordsDiffer: true } : null;
}

@Component({
  selector: 'bb-register-page',
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './register-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RegisterPage {
  private readonly auth = inject(AuthService);
  private readonly owners = inject(SessionOwnerStore);
  private readonly router = inject(Router);

  /** `?returnUrl=` (bound by the router); only checkout is followed. */
  readonly returnUrl = input<string | undefined>();

  /** Carried back to log in, for a customer who has an account after all. */
  protected readonly loginParams = computed(() => {
    const returnUrl = checkoutReturnUrl(this.returnUrl());
    return returnUrl ? { returnUrl } : {};
  });

  protected readonly passwordMin = PASSWORD_MIN;
  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly form = new FormGroup(
    {
      fullName: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, Validators.minLength(2), Validators.maxLength(150)],
      }),
      phone: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, bdMobile],
      }),
      email: new FormControl('', {
        nonNullable: true,
        validators: [Validators.email, Validators.maxLength(255)],
      }),
      password: new FormControl('', {
        nonNullable: true,
        validators: [
          Validators.required,
          Validators.minLength(PASSWORD_MIN),
          Validators.maxLength(PASSWORD_MAX),
        ],
      }),
      confirmPassword: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required],
      }),
    },
    { validators: passwordsMatch },
  );

  protected showError(name: keyof RegisterPage['form']['controls']): boolean {
    const control = this.form.controls[name];
    return control.invalid && control.touched;
  }

  protected submit(): void {
    if (this.form.invalid || this.submitting()) {
      this.form.markAllAsTouched();
      return;
    }
    // Asked here as well as by the service, so that a later refusal is known to follow a creation.
    if (!webLocksAvailable() || !this.owners.isAvailable()) {
      this.error.set(UNSUPPORTED_BROWSER);
      return;
    }
    const value = this.form.getRawValue();
    this.submitting.set(true);
    this.error.set(null);
    this.auth
      .register({
        fullName: value.fullName.trim(),
        phone: normalizeBdMobile(value.phone),
        email: value.email.trim() || undefined,
        password: value.password,
      })
      .subscribe({
        next: () =>
          void this.router.navigateByUrl(checkoutReturnUrl(this.returnUrl()) ?? '/account'),
        error: (err: unknown) => {
          this.error.set(
            err instanceof UnsupportedBrowserError
              ? `Your account was created, but you are not signed in. ${UNSUPPORTED_BROWSER}`
              : isDeadline(err)
                ? CREATED_NOT_SIGNED_IN
                : userMessage(err, 'Could not create your account. Please try again.'),
          );
          this.submitting.set(false);
        },
      });
  }
}
