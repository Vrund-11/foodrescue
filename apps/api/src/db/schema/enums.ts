import { customType, pgEnum } from 'drizzle-orm/pg-core';
import {
  LISTING_STATUS_ENUM,
  MATCH_TARGET_TYPE_ENUM,
  MEMBERSHIP_ROLE_ENUM,
  MEMBERSHIP_STATUS_ENUM,
  ORG_STATUS_ENUM,
  ORG_TYPE_ENUM,
  OUTBOX_STATUS_ENUM,
  PICKUP_STATUS_ENUM,
  PROOF_TYPE_ENUM,
  RESERVATION_STATUS_ENUM,
  STORAGE_CONDITION_ENUM,
  UNIT_ENUM,
  USER_STATUS_ENUM,
} from '@foodrescue/contracts';

export const citext = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'citext';
  },
});

export const orgTypePgEnum = pgEnum('org_type', ORG_TYPE_ENUM);
export const orgStatusPgEnum = pgEnum('org_status', ORG_STATUS_ENUM);
export const userStatusPgEnum = pgEnum('user_status', USER_STATUS_ENUM);
export const membershipRolePgEnum = pgEnum('membership_role', MEMBERSHIP_ROLE_ENUM);
export const membershipStatusPgEnum = pgEnum('membership_status', MEMBERSHIP_STATUS_ENUM);
export const storageConditionPgEnum = pgEnum('storage_condition', STORAGE_CONDITION_ENUM);
export const foodUnitPgEnum = pgEnum('food_unit', UNIT_ENUM);
export const listingStatusPgEnum = pgEnum('listing_status', LISTING_STATUS_ENUM);
export const reservationStatusPgEnum = pgEnum('reservation_status', RESERVATION_STATUS_ENUM);
export const pickupTaskStatusPgEnum = pgEnum('pickup_task_status', PICKUP_STATUS_ENUM);
export const proofTypePgEnum = pgEnum('proof_type', PROOF_TYPE_ENUM);
export const matchTargetTypePgEnum = pgEnum('match_target_type', MATCH_TARGET_TYPE_ENUM);
export const outboxStatusPgEnum = pgEnum('outbox_status', OUTBOX_STATUS_ENUM);
