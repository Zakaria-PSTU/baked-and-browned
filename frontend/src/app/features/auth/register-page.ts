import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Subscription, switchMap, tap, throwError } from 'rxjs';
import { ApiConfiguration } from '../../core/api/generated/api-configuration';
import { register } from '../../core/api/generated/fn/auth/register';
import { AuthAttemptSupersededError, UnsupportedBrowserError } from '../../core/auth/auth-attempt';
import {
  AUTH_REQUEST_TIMEOUT,
  AuthLockTimeoutError,
  AuthQueueExpiredError,
  AuthRequestTimeoutError,
  elapsed,
  monotonicNow,
  requestDeadline,
} from '../../core/auth/auth-deadlines';
import { AuthService, ExpectedOwnership } from '../../core/auth/auth.service';
import { AuthSession } from '../../core/auth/auth-session';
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

const CREATED_TOO_SLOW =
  'Your account was created, but signing you in took too long. Please log in.';
const CREATED_NOT_SIGNED_IN =
  'Your account was created, but signing you in did not complete. Please log in.';
/** The request left and no usable answer came back: the account may or may not exist. */
const UNCONFIRMED =
  'We could not confirm whether your account was created. Try logging in with your mobile number and the password you chose. If that does not work, try creating the account again.';

/** A 4xx other than a timeout is the server saying it created nothing. */
function isRejection(err: unknown): boolean {
  return (
    err instanceof HttpErrorResponse && err.status >= 400 && err.status < 500 && err.status !== 408
  );
}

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
  host: { '(window:pagehide)': 'onPageHide()', '(window:storage)': 'onStorage()' },
})
export class RegisterPage {
  private readonly auth = inject(AuthService);
  private readonly owners = inject(SessionOwnerStore);
  private readonly session = inject(AuthSession);
  private readonly router = inject(Router);
  private readonly http = inject(HttpClient);
  private readonly rootUrl = inject(ApiConfiguration).rootUrl;
  private readonly destroyRef = inject(DestroyRef);
  private readonly view = inject(ChangeDetectorRef);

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
  /** `created`: the account exists and this page has nothing left to send. */
  protected readonly outcome = signal<'open' | 'created' | 'signed-in'>('open');

  /** Moved on by every submission, hide and destruction, so a stale callback does nothing. */
  private flow = 0;
  private request: Subscription | null = null;
  /** True from the server's confirmation that the account exists. */
  private accountCreated = false;
  /** Who held the browser when the registration was submitted. */
  private heldBy: ExpectedOwnership | null = null;
  /** True once login() has been asked: from then on the intention is this page's own. */
  private signInAsked = false;
  private ownership = this.currentOwnership();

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

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.flow++;
      this.form.reset();
    });
  }

  protected showError(name: keyof RegisterPage['form']['controls']): boolean {
    const control = this.form.controls[name];
    return control.invalid && control.touched;
  }

  protected submit(): void {
    if (this.form.invalid || this.submitting() || this.outcome() !== 'open') {
      this.form.markAllAsTouched();
      return;
    }
    // Asked before the account is created: registering ends in a sign-in that would be refused.
    // A logout while it is being created also cancels that sign-in.
    const since = this.owners.logoutGeneration();
    const intent = this.owners.intent();
    if (
      !webLocksAvailable() ||
      !this.owners.isAvailable() ||
      since === undefined ||
      intent === undefined
    ) {
      this.error.set(UNSUPPORTED_BROWSER);
      return;
    }
    const value = this.form.getRawValue();
    const phone = normalizeBdMobile(value.phone);
    const flow = ++this.flow;
    const sent = monotonicNow();
    this.accountCreated = false;
    this.signInAsked = false;
    const heldBy: ExpectedOwnership = { owner: this.ownerId(), intent, generation: since };
    this.heldBy = heldBy;
    this.submitting.set(true);
    this.error.set(null);
    // Sent once. Giving up on it does not mean the server did: nothing is retried.
    this.request = register(this.http, this.rootUrl, {
      body: {
        fullName: value.fullName.trim(),
        phone,
        email: value.email.trim() || undefined,
        password: value.password,
      },
    })
      .pipe(
        requestDeadline(),
        tap(() => {
          // A late answer counts as late even if the timer has not run yet.
          if (elapsed(sent, AUTH_REQUEST_TIMEOUT)) {
            throw new AuthRequestTimeoutError();
          }
          this.accountCreated = true;
        }),
        switchMap(() => {
          // Read from storage here: another tab's storage event may not have arrived yet.
          if (this.replaced()) {
            return throwError(() => new AuthAttemptSupersededError());
          }
          this.signInAsked = true;
          // Checked again under the ownership lock: another tab may get there first.
          return this.auth.login(phone, value.password, heldBy);
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (signIn) => {
          if (flow !== this.flow) {
            return;
          }
          if (this.replaced()) {
            this.abandon();
            return;
          }
          if (signIn.kind !== 'signed-in') {
            // A customer is never challenged: drop it and report the sign-in as not completed.
            this.auth.cancelMfa();
            this.created(CREATED_NOT_SIGNED_IN);
            return;
          }
          this.form.reset();
          this.navigateOnward();
        },
        error: (err: unknown) => {
          if (flow !== this.flow) {
            return;
          }
          if (!this.accountCreated && this.replaced()) {
            // The answer belongs to whoever was here before: none of its detail is shown.
            this.abandon();
          } else if (!this.accountCreated) {
            this.error.set(
              isRejection(err)
                ? userMessage(err, 'Could not create your account. Please try again.')
                : UNCONFIRMED,
            );
            this.submitting.set(false);
          } else if (err instanceof UnsupportedBrowserError) {
            this.created(
              `Your account was created, but you are not signed in. ${UNSUPPORTED_BROWSER}`,
            );
          } else {
            this.created(isDeadline(err) ? CREATED_TOO_SLOW : CREATED_NOT_SIGNED_IN);
          }
        },
      });
  }

  protected continueToAccount(): void {
    // A failure here is reported by the application shell.
    this.router.navigateByUrl(this.destination()).catch(() => undefined);
  }

  /** Empties the page before it can be cached, and abandons whatever is in flight. */
  protected onPageHide(): void {
    if (this.pending()) {
      this.abandon();
    }
    this.form.reset();
    this.view.detectChanges();
  }

  /** Another tab signed in or out: input typed before that is not kept for whoever is here now. */
  protected onStorage(): void {
    if (this.pending() && this.replaced()) {
      this.abandon();
    }
    const ownership = this.currentOwnership();
    if (ownership !== this.ownership) {
      this.ownership = ownership;
      this.form.reset();
    }
  }

  /** A closed subscription has had its answer: at most the next page is still loading. */
  private pending(): boolean {
    return !!this.request && !this.request.closed;
  }

  /**
   * True when the browser is no longer held as it was at submission. Before the sign-in any new
   * intention counts, even another tab's unfinished one. Afterwards the intention is our own (and
   * the service rejects a newer one), so only a logout or somebody else's session counts.
   */
  private replaced(): boolean {
    const held = this.heldBy;
    if (!held || this.owners.logoutGeneration() !== held.generation) {
      return true;
    }
    const owner = this.ownerId();
    if (!this.signInAsked) {
      return owner !== held.owner || this.owners.intent() !== held.intent;
    }
    return owner !== null && owner !== held.owner && owner !== this.session.sessionId();
  }

  private ownerId(): string | null {
    return this.owners.read()?.sessionId ?? null;
  }

  /**
   * Stops listening to the operation in flight. That cancels nothing on the server, so the message
   * says only what is known: the account exists, or it may.
   */
  private abandon(): void {
    this.flow++;
    this.request?.unsubscribe();
    this.form.reset();
    if (this.accountCreated) {
      this.created(CREATED_NOT_SIGNED_IN);
    } else {
      this.error.set(UNCONFIRMED);
      this.submitting.set(false);
    }
  }

  private currentOwnership(): string {
    return `${this.owners.read()?.sessionId}|${this.owners.logoutGeneration()}`;
  }

  private created(message: string): void {
    this.form.reset();
    this.outcome.set('created');
    this.submitting.set(false);
    this.error.set(message);
  }

  private destination(): string {
    return checkoutReturnUrl(this.returnUrl()) ?? '/account';
  }

  private navigateOnward(): void {
    const unmoved = () => {
      this.outcome.set('signed-in');
      this.submitting.set(false);
    };
    this.router.navigateByUrl(this.destination()).then((moved) => {
      if (!moved) {
        unmoved();
      }
    }, unmoved);
  }
}
