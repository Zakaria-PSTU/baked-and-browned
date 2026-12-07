import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { ApiConfiguration } from '../../core/api/generated/api-configuration';
import {
  adminAdjustInventory,
  adminCreateIngredient,
  adminListInventory,
  adminListInventoryMovements,
} from '../../core/api/generated/functions';
import type {
  Ingredient,
  IngredientCreate,
  InventoryMovementPage,
} from '../../core/api/generated/models';

/** ADMIN inventory operations (contract tag Admin), returning response bodies. */
@Injectable({ providedIn: 'root' })
export class AdminInventoryApi {
  private readonly http = inject(HttpClient);
  private readonly rootUrl = inject(ApiConfiguration).rootUrl;

  ingredients(): Observable<Ingredient[]> {
    return adminListInventory(this.http, this.rootUrl).pipe(map((r) => r.body));
  }

  create(body: IngredientCreate): Observable<Ingredient> {
    return adminCreateIngredient(this.http, this.rootUrl, { body }).pipe(map((r) => r.body));
  }

  /** `expectedOnHand` is always the on-hand quantity the admin read (ADR-0033). */
  adjust(
    ingredientId: string,
    onHand: number,
    reason: string,
    expectedOnHand: number,
  ): Observable<Ingredient> {
    return adminAdjustInventory(this.http, this.rootUrl, {
      ingredientId,
      body: { onHand, reason, expectedOnHand },
    }).pipe(map((r) => r.body));
  }

  movements(ingredientId: string, page: number, size = 20): Observable<InventoryMovementPage> {
    return adminListInventoryMovements(this.http, this.rootUrl, { ingredientId, page, size }).pipe(
      map((r) => r.body),
    );
  }
}
