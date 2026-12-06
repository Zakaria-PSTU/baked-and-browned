import type { AdminCategory, AdminProduct } from '../../core/api/generated/models';

export const category = (overrides: Partial<AdminCategory> = {}): AdminCategory => ({
  id: 'c1',
  name: 'Brownies',
  slug: 'brownies',
  sortOrder: 1,
  active: true,
  version: 3,
  ...overrides,
});

export const product = (overrides: Partial<AdminProduct> = {}): AdminProduct => ({
  id: 'p1',
  name: 'Fudge Box',
  slug: 'fudge-box',
  description: 'Rich',
  categoryId: 'c1',
  basePrice: 1250,
  currency: 'BDT',
  imageUrl: 'https://img.example/fudge.jpg',
  minLeadHours: 24,
  productionUnits: 2,
  cancellationCutoffHours: 12,
  customizationGroups: [],
  disallowedCombinations: [],
  status: 'DRAFT',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  version: 7,
  ...overrides,
});

export const stale = () => ({
  body: { title: 'Conflict', status: 409, code: 'STALE_VERSION', detail: 'Out of date' },
  init: { status: 409, statusText: 'Conflict' },
});

export const settle = () => new Promise((resolve) => setTimeout(resolve));
