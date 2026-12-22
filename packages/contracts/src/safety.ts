import {
  ERROR_CODES,
  STORAGE_CONDITION_ENUM,
  UNIT_ENUM,
  type Allergen,
  type ErrorCode,
  type FoodUnit,
  type StorageCondition,
} from './enums.js';

export interface SafetyValidationInput {
  preparedAt: Date;
  expiresAt: Date;
  pickupStartAt: Date;
  pickupEndAt: Date;
  storageCondition?: StorageCondition | null;
  allergens: readonly Allergen[];
  allergensNoneConfirmed: boolean;
  allergenOtherText?: string | null;
  declarationAccepted: boolean;
  handlingNotes?: string | null;
}

export type SafetyValidationResult =
  | { ok: true }
  | { ok: false; code: ErrorCode; message: string; field: string };

export function validateSafetyDeclaration(
  input: SafetyValidationInput,
  options: { now?: Date; minPublishBufferMin?: number } = {},
): SafetyValidationResult {
  const now = options.now ?? new Date();
  const bufferMin = options.minPublishBufferMin ?? 15;
  const minExpiryMs = now.getTime() + bufferMin * 60_000;

  if (Number.isNaN(input.preparedAt.getTime()) || input.preparedAt.getTime() > now.getTime()) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PREPARED_TIME,
      message: 'preparedAt must be a valid timestamp not in the future.',
      field: 'preparedAt',
    };
  }

  if (
    Number.isNaN(input.expiresAt.getTime()) ||
    input.expiresAt.getTime() <= input.preparedAt.getTime() ||
    input.expiresAt.getTime() <= minExpiryMs
  ) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_EXPIRY_TIME,
      message: `expiresAt must be after preparedAt and at least ${bufferMin} minutes in the future.`,
      field: 'expiresAt',
    };
  }

  if (
    Number.isNaN(input.pickupStartAt.getTime()) ||
    Number.isNaN(input.pickupEndAt.getTime()) ||
    input.pickupStartAt.getTime() >= input.pickupEndAt.getTime() ||
    input.pickupEndAt.getTime() > input.expiresAt.getTime()
  ) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_EXPIRY_TIME,
      message: 'pickupStartAt must precede pickupEndAt, and pickupEndAt cannot exceed expiresAt.',
      field: 'pickupEndAt',
    };
  }

  if (!input.storageCondition || !STORAGE_CONDITION_ENUM.includes(input.storageCondition)) {
    return {
      ok: false,
      code: ERROR_CODES.MISSING_STORAGE_CONDITION,
      message: 'storageCondition is required.',
      field: 'storageCondition',
    };
  }

  const hasAllergens = input.allergens.length > 0;
  if (!hasAllergens && !input.allergensNoneConfirmed) {
    return {
      ok: false,
      code: ERROR_CODES.MISSING_ALLERGEN_DECLARATION,
      message: 'Specify at least one allergen or explicitly confirm no listed allergens.',
      field: 'allergens',
    };
  }

  if (
    input.allergens.includes('other') &&
    (!input.allergenOtherText || input.allergenOtherText.trim().length === 0)
  ) {
    return {
      ok: false,
      code: ERROR_CODES.MISSING_ALLERGEN_DECLARATION,
      message: 'allergenOtherText is required when "other" allergen is selected.',
      field: 'allergenOtherText',
    };
  }

  if (input.handlingNotes && input.handlingNotes.length > 500) {
    return {
      ok: false,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'handlingNotes cannot exceed 500 characters.',
      field: 'handlingNotes',
    };
  }

  if (!input.declarationAccepted) {
    return {
      ok: false,
      code: ERROR_CODES.DECLARATION_NOT_ACCEPTED,
      message: 'Food-safety declaration must be accepted before publishing.',
      field: 'declarationAccepted',
    };
  }

  return { ok: true };
}

export interface QuantityAndMealsInput {
  quantity: number;
  unit: FoodUnit;
  estimatedMeals: number | null;
}

export type QuantityValidationResult =
  | { ok: true; quantity: number; unit: FoodUnit; estimatedMeals: number | null }
  | { ok: false; code: ErrorCode; message: string; field: string };

/**
 * Validates listing quantity + unit independently of donor-only nullable `estimatedMeals`.
 * Never auto-converts quantity into meal counts (ADR-008).
 */
export function validateQuantityAndMeals(
  input: QuantityAndMealsInput,
): QuantityValidationResult {
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
    return {
      ok: false,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'quantity must be a finite positive number.',
      field: 'quantity',
    };
  }

  if (!UNIT_ENUM.includes(input.unit)) {
    return {
      ok: false,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'unit must be one of the canonical food units.',
      field: 'unit',
    };
  }

  if (input.estimatedMeals !== null) {
    if (!Number.isInteger(input.estimatedMeals) || input.estimatedMeals <= 0) {
      return {
        ok: false,
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'estimatedMeals must be null or a positive integer.',
        field: 'estimatedMeals',
      };
    }
  }

  return {
    ok: true,
    quantity: input.quantity,
    unit: input.unit,
    estimatedMeals: input.estimatedMeals,
  };
}
