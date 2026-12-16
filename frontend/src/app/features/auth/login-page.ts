import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Subscription } from 'rxjs';
import {
  AuthAttemptSupersededError,
  MfaChallengeExpiredError,
  MfaChallengeObsoleteError,
  MfaVerificationInProgressError,
  NoPendingMfaChallengeError,
  UnexpectedAuthResponseError,
  UnsupportedBrowserError,
} from '../../core/auth/auth-attempt';
import {
  AuthLockTimeoutError,
  AuthQueueExpiredError,
  AuthRequestTimeoutError,
} from '../../core/auth/auth-deadlines';
import { AuthService } from '../../core/auth/auth.service';
import { AuthSession } from '../../core/auth/auth-session';
import { checkoutReturnUrl, safeReturnUrl } from '../../core/auth/safe-return-url';
import { SessionOwnerStore } from '../../core/auth/session-owner';
import { problemOf, userMessage } from '../../core/http/problem';
import { normalizeBdMobile } from './phone';

/** `signed-in`: authentication is complete but the automatic navigation did not happen. */
type Step = 'credentials' | 'verify' | 'signed-in';

/** Exactly six ASCII digits (never `\d` lookalikes such as Arabic-Indic or full-width digits). */
const CODE_PATTERN = /^[0-9]{6}$/;
/** Used when a 429 carries no usable `Retry-After` (the API always sends whole seconds). */
const FALLBACK_COOLDOWN_SECONDS = 30;
/** Only guards against overflow to Infinity (about 285,000 years); no real wait comes near it. */
const MAX_WAIT_SECONDS = Number.MAX_SAFE_INTEGER / 1000;
/** IMF-fixdate, the HTTP-date form servers send, e.g. Wed, 21 Oct 2037 07:28:00 GMT. */
const HTTP_DATE = /^[A-Z][a-z]{2}, [0-9]{2} [A-Z][a-z]{2} [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$/;

/** ADR-0038 section 11. No browser is named: none has been verified yet. */
const UNSUPPORTED_BROWSER =
  'Secure sign-in requires browser features that are currently unavailable. Please use a supported, up-to-date browser with site storage enabled. You can still browse our menu without signing in.';

const NOT_SENT =
  'Sign-in could not start in time, so your password was not sent. Please try again.';
const NO_ANSWER =
  'The server did not respond in time. It is not known whether you were signed in. Please try again.';
const NOT_COMPLETED = 'Sign-in could not be completed. Please try again.';

const MESSAGES = {
  unsent: 'Verification could not start in time, so your code was not sent. Please sign in again.',
  rejected: 'That code was not accepted. Wait for the next code, or start again.',
  rateLimited: 'Too many attempts. Please wait before trying again.',
  rateLimitedPastExpiry:
    'Too many attempts. This verification will expire before you can try again; you will need to sign in again.',
  unavailable: 'Verification is temporarily unavailable. Please try again.',
  enrollment:
    'This administrator account has no active authenticator. Ask an operator to enroll one.',
  refused: 'Verification was refused. Sign in again to continue.',
  expired: 'Your verification expired. Sign in again to continue.',
  obsolete: 'Your sign-in session changed. Please sign in again.',
  ambiguous: 'We could not confirm whether verification completed. Please sign in again.',
  generic: 'Verification could not be completed. Please sign in again.',
} as const;

@Component({
  selector: 'bb-login-page',
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './login-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(window:pagehide)': 'onPageHide()', '(window:storage)': 'onStorage()' },
})
export class LoginPage {
  private readonly auth = inject(AuthService);
  private readonly session = inject(AuthSession);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly view = inject(ChangeDetectorRef);
  private readonly owners = inject(SessionOwnerStore);

  /** `?returnUrl=` (bound by the router); only in-app paths are followed. */
  readonly returnUrl = input<string | undefined>();

  /** Carried to registration when the customer came from checkout. */
  protected readonly registerParams = computed(() => {
    const returnUrl = checkoutReturnUrl(this.returnUrl());
    return returnUrl ? { returnUrl } : {};
  });

  protected readonly step = signal<Step>('credentials');
  protected readonly submitting = signal(false);
  protected readonly verifying = signal(false);
  protected readonly error = signal<string | null>(null);

  /** Seconds left of a server-requested wait (429), ticking once a second; 0 when none. */
  private readonly now = signal(Date.now());
  private readonly cooldownEndsAt = signal<number | null>(null);
  /** The requested wait ends only after the challenge has expired: no retry is possible. */
  protected readonly waitOutlastsChallenge = signal(false);
  protected readonly cooldownSeconds = computed(() => {
    const endsAt = this.cooldownEndsAt();
    return endsAt === null ? 0 : Math.max(0, Math.ceil((endsAt - this.now()) / 1000));
  });

  protected readonly form = new FormGroup({
    identifier: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(255)],
    }),
    password: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });

  /** The one-time code. Held only while the verification step is showing; never stored. */
  protected readonly code = new FormControl('', { nonNullable: true });
  protected readonly codeInvalid = signal(false);

  /**
   * Which sign-in this component is serving. Every new sign-in, cancel, return to credentials and
   * destruction moves it on, so a callback from an earlier one (a late response, a timer) is
   * recognised as stale and does nothing: no state change, no navigation.
   */
  private flow = 0;
  /** True once verification succeeded: the session is accepted and must not be cancelled. */
  private signedIn = false;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  /** The login or verification in flight, so that hiding the page can cancel it. */
  private request: Subscription | null = null;
  /** Who this browser was signed in as when the page's input was typed. */
  private ownership = this.currentOwnership();

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.flow++;
      this.clearTimers();
      this.code.reset();
      this.form.reset();
      // Abandoning the verification step drops the challenge. Never after success: cancelling
      // then would needlessly invalidate the session that was just accepted.
      if (!this.signedIn && this.auth.mfaChallengeExpiresAt() !== null) {
        this.auth.cancelMfa();
      }
    });
  }

  protected submit(): void {
    if (this.form.invalid || this.submitting()) {
      this.form.markAllAsTouched();
      return;
    }
    const { identifier, password } = this.form.getRawValue();
    const normalized = identifier.includes('@') ? identifier.trim() : normalizeBdMobile(identifier);
    const flow = ++this.flow;
    this.submitting.set(true);
    this.error.set(null);
    // Leaving the page cancels the attempt: its late response is dropped and its session ended.
    this.request = this.auth
      .login(normalized, password)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (outcome) => {
          if (flow !== this.flow) {
            return;
          }
          if (outcome.kind === 'signed-in') {
            this.signedIn = true;
            this.navigateOnward();
            return;
          }
          // The password has done its job; the proof is asked for next, from the service-held challenge.
          this.form.controls.password.setValue('');
          this.step.set('verify');
          this.submitting.set(false);
          this.armExpiry();
          this.focus('#code');
        },
        error: (err: unknown) => {
          if (flow !== this.flow) {
            return;
          }
          if (problemOf(err)?.code === 'MFA_ENROLLMENT_REQUIRED') {
            // Terminal for this attempt: a static message, never the server's text, and no password kept.
            this.form.controls.password.setValue('');
            this.error.set(MESSAGES.enrollment);
          } else if (err instanceof UnsupportedBrowserError) {
            this.error.set(UNSUPPORTED_BROWSER);
          } else if (err instanceof AuthQueueExpiredError) {
            this.error.set(NOT_SENT);
          } else if (err instanceof AuthRequestTimeoutError) {
            this.error.set(NO_ANSWER);
          } else if (err instanceof AuthLockTimeoutError) {
            this.error.set(NOT_COMPLETED);
          } else if (!(err instanceof AuthAttemptSupersededError)) {
            this.error.set(userMessage(err, 'Could not log in. Please try again.'));
          }
          this.submitting.set(false);
        },
      });
  }

  protected verify(): void {
    if (this.step() !== 'verify' || this.verifying() || this.cooldownSeconds() > 0) {
      return;
    }
    // Whitespace (a pasted "123 456", a trailing newline) is harmless; anything else is not a code.
    const proof = this.code.value.replace(/\s/g, '');
    if (!CODE_PATTERN.test(proof)) {
      this.codeInvalid.set(true);
      this.error.set('Enter the 6-digit code from your authenticator app.');
      this.focus('#code');
      return;
    }
    const flow = this.flow;
    this.codeInvalid.set(false);
    this.error.set(null);
    this.verifying.set(true);
    // The proof is sent once per press and never retried automatically; it is cleared now.
    this.code.setValue('');
    this.request = this.auth
      .verifyMfa(proof)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        complete: () => {
          if (flow !== this.flow) {
            return;
          }
          // Accepted: no verification or cancel control is offered from here on.
          this.signedIn = true;
          this.clearTimers();
          this.cooldownEndsAt.set(null);
          this.verifying.set(false);
          this.step.set('signed-in');
          this.navigateOnward();
        },
        error: (err: unknown) => {
          if (flow !== this.flow) {
            return;
          }
          this.onVerifyError(err);
        },
      });
  }

  /** "Back to sign in": drops the challenge through the service and shows the credentials again. */
  protected cancel(): void {
    this.leaveVerification(null);
  }

  /**
   * The page may be cached as it is now: empty it, and update the DOM before returning. Whatever is
   * in flight is cancelled, so no late answer can sign in or navigate. Browser autofill and OS
   * snapshots are outside what the application controls.
   */
  protected onPageHide(): void {
    if (this.signedIn) {
      this.code.reset();
      this.form.reset();
    } else {
      this.request?.unsubscribe();
      this.discard(null);
      this.form.reset();
    }
    this.view.detectChanges();
  }

  /** Another tab signed in or out: input typed before that is not kept for whoever is here now. */
  protected onStorage(): void {
    const ownership = this.currentOwnership();
    if (ownership === this.ownership) {
      return;
    }
    this.ownership = ownership;
    if (this.step() === 'verify') {
      this.leaveVerification(MESSAGES.obsolete);
    } else {
      this.code.reset();
      this.form.reset();
    }
  }

  private currentOwnership(): string {
    return `${this.owners.read()?.sessionId}|${this.owners.logoutGeneration()}`;
  }

  private onVerifyError(err: unknown): void {
    if (
      err instanceof AuthAttemptSupersededError ||
      err instanceof MfaVerificationInProgressError
    ) {
      // Not this component's answer to act on; an in-flight verification keeps its own outcome.
      if (err instanceof AuthAttemptSupersededError) {
        this.verifying.set(false);
      }
      return;
    }
    // Before the retained-challenge branch: a refusal to send is not a rejected code.
    if (err instanceof UnsupportedBrowserError) {
      this.leaveVerification(UNSUPPORTED_BROWSER);
      return;
    }
    if (err instanceof MfaChallengeObsoleteError) {
      this.leaveVerification(MESSAGES.obsolete);
      return;
    }
    if (err instanceof MfaChallengeExpiredError || err instanceof NoPendingMfaChallengeError) {
      this.leaveVerification(MESSAGES.expired);
      return;
    }
    if (err instanceof AuthQueueExpiredError) {
      this.leaveVerification(MESSAGES.unsent);
      return;
    }
    if (err instanceof AuthRequestTimeoutError) {
      this.leaveVerification(MESSAGES.ambiguous);
      return;
    }
    const http = err instanceof HttpErrorResponse ? err : null;
    const code = http ? problemOf(http)?.code : undefined;
    const retained = this.auth.mfaChallengeExpiresAt() !== null;
    if (retained) {
      // The service kept the challenge so a manual retry stays possible. Keeping it is not proof
      // that the server did nothing (a 503 in particular stays ambiguous); the proof is never resent
      // automatically.
      const expiresAt = this.auth.mfaChallengeExpiresAt();
      if (expiresAt !== null && Date.now() >= expiresAt) {
        this.leaveVerification(MESSAGES.expired);
        return;
      }
      this.verifying.set(false);
      if (http?.status === 429) {
        const outlasts = this.startCooldown(this.retryAfterSeconds(http), expiresAt);
        this.error.set(outlasts ? MESSAGES.rateLimitedPastExpiry : MESSAGES.rateLimited);
      } else if (http?.status === 503) {
        this.error.set(MESSAGES.unavailable);
      } else {
        this.codeInvalid.set(true);
        this.error.set(MESSAGES.rejected);
      }
      this.focus('#code');
      return;
    }
    // The service dropped the challenge: a fresh sign-in is the only way on.
    if (code === 'MFA_ENROLLMENT_REQUIRED') {
      this.leaveVerification(MESSAGES.enrollment);
      return;
    }
    if (http && http.status >= 400 && http.status < 500) {
      this.leaveVerification(http.status === 403 ? MESSAGES.refused : MESSAGES.generic);
      return;
    }
    // Network failure, 5xx or an unreadable answer: it is not known what the server did.
    this.leaveVerification(
      http || err instanceof UnexpectedAuthResponseError ? MESSAGES.ambiguous : MESSAGES.generic,
    );
  }

  /** Back to the credentials step, ready for the password. */
  private leaveVerification(message: string | null): void {
    this.discard(message);
    this.focus('#password');
  }

  /** No proof, password or pending challenge is left behind. */
  private discard(message: string | null): void {
    this.flow++;
    this.clearTimers();
    this.cooldownEndsAt.set(null);
    this.waitOutlastsChallenge.set(false);
    this.code.reset();
    this.codeInvalid.set(false);
    this.form.controls.password.reset();
    // Only when the service still holds one: it already dropped the challenge after an ambiguous failure.
    if (this.auth.mfaChallengeExpiresAt() !== null) {
      this.auth.cancelMfa();
    }
    this.verifying.set(false);
    this.submitting.set(false);
    this.error.set(message);
    this.step.set('credentials');
  }

  /**
   * Leaves for a safe return address, else the user's home. A refused (false) or failed navigation
   * is not an error of the sign-in: the session stays, and the page offers a manual way on.
   */
  private navigateOnward(): void {
    const flow = this.flow;
    const unmoved = () => {
      if (flow === this.flow) {
        this.verifying.set(false);
        this.submitting.set(false);
        this.step.set('signed-in');
      }
    };
    this.router.navigateByUrl(safeReturnUrl(this.returnUrl(), this.home())).then((moved) => {
      if (!moved) {
        unmoved();
      }
    }, unmoved);
  }

  private home(): string {
    return this.session.isAdmin() ? '/admin/orders' : '/account';
  }

  /** The manual continuation after a navigation that did not happen. Guards still decide. */
  protected continueHome(): void {
    this.router.navigateByUrl(this.home()).catch(() => undefined);
  }

  /**
   * The wait `Retry-After` asks for, in whole seconds: delay-seconds of any length (capped only
   * far beyond any real wait, so it cannot overflow to Infinity) or an IMF-fixdate HTTP-date. A
   * missing or malformed value falls back; a valid one is never shortened.
   */
  private retryAfterSeconds(error: HttpErrorResponse): number {
    const raw = error.headers.get('Retry-After')?.trim() ?? '';
    if (/^[0-9]+$/.test(raw)) {
      return Math.min(Math.max(1, Number(raw)), MAX_WAIT_SECONDS);
    }
    if (HTTP_DATE.test(raw)) {
      const at = Date.parse(raw);
      if (!Number.isNaN(at)) {
        return Math.min(Math.max(1, Math.ceil((at - Date.now()) / 1000)), MAX_WAIT_SECONDS);
      }
    }
    return FALLBACK_COOLDOWN_SECONDS;
  }

  /** Starts the wait; true when it ends only after the challenge has expired. */
  private startCooldown(seconds: number, expiresAt: number | null): boolean {
    const endsAt = Date.now() + seconds * 1000;
    // A second answer never shortens a wait already requested.
    this.cooldownEndsAt.set(Math.max(endsAt, this.cooldownEndsAt() ?? 0));
    const outlasts = expiresAt !== null && this.cooldownEndsAt()! >= expiresAt;
    this.waitOutlastsChallenge.set(outlasts);
    this.now.set(Date.now());
    if (this.tickTimer === null) {
      this.tickTimer = setInterval(() => {
        this.now.set(Date.now());
        const end = this.cooldownEndsAt();
        if (end === null || Date.now() >= end) {
          this.cooldownEndsAt.set(null);
          if (this.tickTimer !== null) {
            clearInterval(this.tickTimer);
            this.tickTimer = null;
          }
        }
      }, 1000);
    }
    return outlasts;
  }

  /** The challenge runs out on its own: the code is then useless, so ask for a new sign-in. */
  private armExpiry(): void {
    const expiresAt = this.auth.mfaChallengeExpiresAt();
    if (expiresAt === null) {
      this.leaveVerification(MESSAGES.expired);
      return;
    }
    const flow = this.flow;
    this.expiryTimer = setTimeout(
      () => {
        // A verification in flight decides its own outcome; its answer is checked against expiry.
        if (flow === this.flow && this.step() === 'verify' && !this.verifying()) {
          this.leaveVerification(MESSAGES.expired);
        }
      },
      Math.max(0, expiresAt - Date.now()),
    );
  }

  private clearTimers(): void {
    if (this.expiryTimer !== null) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private focus(selector: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }
}
