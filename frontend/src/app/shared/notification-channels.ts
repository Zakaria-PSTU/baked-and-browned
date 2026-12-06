import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { catchError, map, of } from 'rxjs';
import { ApiConfiguration } from '../core/api/generated/api-configuration';
import { getNotificationChannels } from '../core/api/generated/functions';

/**
 * How customers are told about their orders in this deployment (contract `getNotificationChannels`,
 * ADR-0034). Fixed per deployment, so it is read once.
 *
 * `sms` is `true` when SMS notices are sent, `false` when SMS is explicitly disabled, and `null`
 * while it is not known (still loading, or the read failed). Wording must promise an SMS only when
 * it is `true`: an unknown answer is treated like "no SMS", never like "SMS".
 */
@Injectable({ providedIn: 'root' })
export class NotificationChannels {
  private readonly http = inject(HttpClient);
  private readonly rootUrl = inject(ApiConfiguration).rootUrl;

  readonly sms = toSignal(
    getNotificationChannels(this.http, this.rootUrl).pipe(
      map((response) => response.body.sms),
      catchError(() => of(null)),
    ),
    { initialValue: null },
  );
}
