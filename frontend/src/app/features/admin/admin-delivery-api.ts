import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { ApiConfiguration } from '../../core/api/generated/api-configuration';
import {
  adminCreateDeliveryZone,
  adminCreateSlot,
  adminListDeliveryZones,
  adminListSlots,
  adminUpdateDeliveryZone,
  adminUpdateSlot,
} from '../../core/api/generated/functions';
import type {
  AdminDeliverySlot,
  AdminDeliveryZone,
  DeliverySlotUpdate,
  DeliverySlotWrite,
  DeliveryZoneWrite,
} from '../../core/api/generated/models';

/** ADMIN delivery zone and slot operations (contract tag Admin), returning response bodies. */
@Injectable({ providedIn: 'root' })
export class AdminDeliveryApi {
  private readonly http = inject(HttpClient);
  private readonly rootUrl = inject(ApiConfiguration).rootUrl;

  zones(): Observable<AdminDeliveryZone[]> {
    return adminListDeliveryZones(this.http, this.rootUrl).pipe(map((r) => r.body));
  }

  createZone(body: DeliveryZoneWrite): Observable<AdminDeliveryZone> {
    return adminCreateDeliveryZone(this.http, this.rootUrl, { body }).pipe(map((r) => r.body));
  }

  /** Replaces the whole zone; `body.version` is the loaded version (ADR-0033). */
  updateZone(zoneId: string, body: DeliveryZoneWrite): Observable<AdminDeliveryZone> {
    return adminUpdateDeliveryZone(this.http, this.rootUrl, { zoneId, body }).pipe(
      map((r) => r.body),
    );
  }

  /** `from` and `to` are Asia/Dhaka dates (inclusive, at most 62 days apart). */
  slots(from: string, to: string): Observable<AdminDeliverySlot[]> {
    return adminListSlots(this.http, this.rootUrl, { from, to }).pipe(map((r) => r.body));
  }

  createSlot(body: DeliverySlotWrite): Observable<unknown> {
    return adminCreateSlot(this.http, this.rootUrl, { body }).pipe(map((r) => r.body));
  }

  /** Slots carry no version: the server only refuses a capacity below the reserved units. */
  updateSlot(slotId: string, body: DeliverySlotUpdate): Observable<AdminDeliverySlot> {
    return adminUpdateSlot(this.http, this.rootUrl, { slotId, body }).pipe(map((r) => r.body));
  }
}
