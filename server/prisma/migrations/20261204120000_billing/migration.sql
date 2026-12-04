-- Landlord billing: plans (versioned), add-ons, subscriptions, free slots, orders, payments, refunds,
-- invoices, webhook events, coupons, referrals, add-on balances, settings, billing audit log. New SALES role.
ALTER TABLE `users` MODIFY `role` ENUM('SUPER_ADMIN', 'ADMIN', 'FINANCE_ADMIN', 'PROPERTY_MANAGER', 'SUPPORT', 'MODERATOR', 'VIEWER', 'LANDLORD', 'TENANT', 'PROPERTY_AGENT', 'SERVICE_PROVIDER', 'SALES') NOT NULL;
ALTER TABLE `user_roles` MODIFY `role` ENUM('SUPER_ADMIN', 'ADMIN', 'FINANCE_ADMIN', 'PROPERTY_MANAGER', 'SUPPORT', 'MODERATOR', 'VIEWER', 'LANDLORD', 'TENANT', 'PROPERTY_AGENT', 'SERVICE_PROVIDER', 'SALES') NOT NULL;
ALTER TABLE `properties` ADD COLUMN `billing_hidden` BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE `landlord_profiles` ADD COLUMN `billing_gstin` VARCHAR(15) NULL;
ALTER TABLE `subscription_plans` MODIFY `audience` ENUM('SUPER_ADMIN', 'ADMIN', 'FINANCE_ADMIN', 'PROPERTY_MANAGER', 'SUPPORT', 'MODERATOR', 'VIEWER', 'LANDLORD', 'TENANT', 'PROPERTY_AGENT', 'SERVICE_PROVIDER', 'SALES') NOT NULL;

CREATE TABLE `billing_plans` (
    `id` CHAR(36) NOT NULL,
    `code` VARCHAR(30) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `family` VARCHAR(15) NOT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `description` VARCHAR(500),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `billing_plans_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_plan_versions` (
    `id` CHAR(36) NOT NULL,
    `plan_id` CHAR(36) NOT NULL,
    `version` INTEGER NOT NULL,
    `pricing_model` VARCHAR(10) NOT NULL,
    `price_paise` BIGINT NOT NULL,
    `price_unit_months` INTEGER NOT NULL,
    `min_charge_paise` BIGINT NOT NULL DEFAULT 0,
    `tier_rules` JSON,
    `unit_limit` INTEGER,
    `features` JSON NOT NULL,
    `periods` JSON NOT NULL,
    `effective_from` DATETIME(3) NOT NULL,
    `created_by_id` CHAR(36),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `billing_plan_versions_plan_id_version_key`(`plan_id`, `version`),
    INDEX `billing_plan_versions_plan_id_effective_from_idx`(`plan_id`, `effective_from`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_addons` (
    `id` CHAR(36) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `price_paise` BIGINT NOT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `meta` JSON,
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `billing_addons_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_subscriptions` (
    `id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `family` VARCHAR(15) NOT NULL,
    `plan_version_id` CHAR(36) NOT NULL,
    `status` VARCHAR(12) NOT NULL,
    `seats` INTEGER NOT NULL DEFAULT 0,
    `period_months` INTEGER NOT NULL,
    `starts_at` DATETIME(3) NOT NULL,
    `ends_at` DATETIME(3) NOT NULL,
    `grace_ends_at` DATETIME(3) NOT NULL,
    `period_paid_paise` BIGINT NOT NULL DEFAULT 0,
    `auto_renew` BOOLEAN NOT NULL DEFAULT false,
    `mandate_id` VARCHAR(80),
    `cancel_at_period_end` BOOLEAN NOT NULL DEFAULT false,
    `scheduled_change` JSON,
    `source` VARCHAR(15) NOT NULL DEFAULT 'PAID',
    `paid_feature_used_at` DATETIME(3),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `billing_subscriptions_user_id_family_key`(`user_id`, `family`),
    INDEX `billing_subscriptions_status_ends_at_idx`(`status`, `ends_at`),
    INDEX `billing_subscriptions_status_grace_ends_at_idx`(`status`, `grace_ends_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_subscription_events` (
    `id` CHAR(36) NOT NULL,
    `subscription_id` CHAR(36) NOT NULL,
    `type` VARCHAR(30) NOT NULL,
    `data` JSON,
    `actor_type` VARCHAR(10) NOT NULL,
    `actor_id` CHAR(36),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `billing_subscription_events_subscription_id_created_at_idx`(`subscription_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_free_slots` (
    `id` CHAR(36) NOT NULL,
    `identity_key` CHAR(64) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `property_id` CHAR(36),
    `kind` VARCHAR(10),
    `status` VARCHAR(10) NOT NULL,
    `started_at` DATETIME(3),
    `listing_ends_at` DATETIME(3),
    `listing_renewals_used` INTEGER NOT NULL DEFAULT 0,
    `first_lease_id` CHAR(36),
    `used_up_at` DATETIME(3),
    `used_up_reason` VARCHAR(20),
    `reset_by_id` CHAR(36),
    `reset_reason` VARCHAR(300),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    INDEX `billing_free_slots_identity_key_status_idx`(`identity_key`, `status`),
    INDEX `billing_free_slots_user_id_idx`(`user_id`),
    INDEX `billing_free_slots_property_id_idx`(`property_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_orders` (
    `id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `purpose` VARCHAR(10) NOT NULL,
    `family` VARCHAR(15),
    `items` JSON NOT NULL,
    `subtotal_paise` BIGINT NOT NULL,
    `discount_paise` BIGINT NOT NULL DEFAULT 0,
    `taxable_paise` BIGINT NOT NULL,
    `gst_paise` BIGINT NOT NULL,
    `total_paise` BIGINT NOT NULL,
    `coupon_id` CHAR(36),
    `gateway` VARCHAR(15) NOT NULL,
    `gateway_order_id` VARCHAR(64),
    `status` VARCHAR(10) NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `idempotency_key` VARCHAR(64),
    `paid_at` DATETIME(3),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `billing_orders_gateway_order_id_key`(`gateway_order_id`),
    UNIQUE INDEX `billing_orders_user_id_idempotency_key_key`(`user_id`, `idempotency_key`),
    INDEX `billing_orders_user_id_created_at_idx`(`user_id`, `created_at`),
    INDEX `billing_orders_status_expires_at_idx`(`status`, `expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_payments` (
    `id` CHAR(36) NOT NULL,
    `order_id` CHAR(36) NOT NULL,
    `gateway_payment_id` VARCHAR(64),
    `method` VARCHAR(15),
    `amount_paise` BIGINT NOT NULL,
    `refunded_paise` BIGINT NOT NULL DEFAULT 0,
    `status` VARCHAR(20) NOT NULL,
    `source` VARCHAR(15) NOT NULL,
    `captured_at` DATETIME(3),
    `raw_status` VARCHAR(30),
    `failure_reason` VARCHAR(200),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `billing_payments_gateway_payment_id_key`(`gateway_payment_id`),
    INDEX `billing_payments_status_created_at_idx`(`status`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_refunds` (
    `id` CHAR(36) NOT NULL,
    `payment_id` CHAR(36) NOT NULL,
    `amount_paise` BIGINT NOT NULL,
    `reason` VARCHAR(300) NOT NULL,
    `gateway_refund_id` VARCHAR(64),
    `status` VARCHAR(10) NOT NULL,
    `requested_by_id` CHAR(36),
    `processed_at` DATETIME(3),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `billing_refunds_gateway_refund_id_key`(`gateway_refund_id`),
    INDEX `billing_refunds_status_created_at_idx`(`status`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_invoices` (
    `id` CHAR(36) NOT NULL,
    `order_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `number` VARCHAR(40) NOT NULL,
    `financial_year` VARCHAR(7) NOT NULL,
    `sequence` INTEGER NOT NULL,
    `billed_name` VARCHAR(150) NOT NULL,
    `billed_gstin` VARCHAR(15),
    `place_of_supply` VARCHAR(60),
    `sac_code` VARCHAR(10) NOT NULL,
    `taxable_paise` BIGINT NOT NULL,
    `cgst_paise` BIGINT NOT NULL DEFAULT 0,
    `sgst_paise` BIGINT NOT NULL DEFAULT 0,
    `igst_paise` BIGINT NOT NULL DEFAULT 0,
    `total_paise` BIGINT NOT NULL,
    `pdf_path` VARCHAR(255),
    `issued_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `billing_invoices_order_id_key`(`order_id`),
    UNIQUE INDEX `billing_invoices_number_key`(`number`),
    UNIQUE INDEX `billing_invoices_financial_year_sequence_key`(`financial_year`, `sequence`),
    INDEX `billing_invoices_user_id_issued_at_idx`(`user_id`, `issued_at`),
    INDEX `billing_invoices_issued_at_idx`(`issued_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_invoice_counters` (
    `financial_year` VARCHAR(7) NOT NULL,
    `last_sequence` INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (`financial_year`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_webhook_events` (
    `id` CHAR(36) NOT NULL,
    `gateway` VARCHAR(15) NOT NULL,
    `event_id` VARCHAR(80) NOT NULL,
    `type` VARCHAR(40) NOT NULL,
    `signature_ok` BOOLEAN NOT NULL,
    `status` VARCHAR(10) NOT NULL,
    `payload` JSON,
    `error` VARCHAR(300),
    `attempts` INTEGER NOT NULL DEFAULT 1,
    `processed_at` DATETIME(3),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `billing_webhook_events_gateway_event_id_key`(`gateway`, `event_id`),
    INDEX `billing_webhook_events_status_created_at_idx`(`status`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_coupons` (
    `id` CHAR(36) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `title` VARCHAR(80) NOT NULL,
    `description` VARCHAR(300),
    `type` VARCHAR(12) NOT NULL,
    `percent_off` INTEGER,
    `max_discount_paise` BIGINT,
    `flat_off_paise` BIGINT,
    `extra_days` INTEGER,
    `free_plan_code` VARCHAR(30),
    `free_plan_days` INTEGER,
    `free_addons` JSON,
    `audience` VARCHAR(10) NOT NULL,
    `segment_rules` JSON,
    `valid_from` DATETIME(3) NOT NULL,
    `valid_to` DATETIME(3) NOT NULL,
    `status` VARCHAR(20) NOT NULL,
    `plan_codes` JSON,
    `period_months` JSON,
    `addon_codes` JSON,
    `min_amount_paise` BIGINT NOT NULL DEFAULT 0,
    `applies_to` VARCHAR(12) NOT NULL DEFAULT 'FIRST_PERIOD',
    `renewals_count` INTEGER,
    `max_redemptions_total` INTEGER,
    `max_redemptions_per_user` INTEGER NOT NULL DEFAULT 1,
    `first_purchase_only` BOOLEAN NOT NULL DEFAULT false,
    `redemptions_count` INTEGER NOT NULL DEFAULT 0,
    `created_by_id` CHAR(36) NOT NULL,
    `approved_by_id` CHAR(36),
    `approved_at` DATETIME(3),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `billing_coupons_code_key`(`code`),
    INDEX `billing_coupons_status_valid_to_idx`(`status`, `valid_to`),
    INDEX `billing_coupons_audience_status_idx`(`audience`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_coupon_assignments` (
    `coupon_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `notified_at` DATETIME(3),
    INDEX `billing_coupon_assignments_user_id_idx`(`user_id`),
    PRIMARY KEY (`coupon_id`, `user_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_coupon_redemptions` (
    `id` CHAR(36) NOT NULL,
    `coupon_id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `order_id` CHAR(36),
    `status` VARCHAR(10) NOT NULL,
    `discount_paise` BIGINT NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `billing_coupon_redemptions_order_id_key`(`order_id`),
    INDEX `billing_coupon_redemptions_coupon_id_status_idx`(`coupon_id`, `status`),
    INDEX `billing_coupon_redemptions_user_id_coupon_id_idx`(`user_id`, `coupon_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_coupon_attempts` (
    `id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `billing_coupon_attempts_user_id_created_at_idx`(`user_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_referral_codes` (
    `user_id` CHAR(36) NOT NULL,
    `code` VARCHAR(20) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `billing_referral_codes_code_key`(`code`),
    PRIMARY KEY (`user_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_referrals` (
    `referee_id` CHAR(36) NOT NULL,
    `referrer_id` CHAR(36) NOT NULL,
    `rewarded_at` DATETIME(3),
    `reward_days` INTEGER,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `billing_referrals_referrer_id_idx`(`referrer_id`),
    PRIMARY KEY (`referee_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_addon_balances` (
    `id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `addon_code` VARCHAR(40) NOT NULL,
    `quantity` INTEGER NOT NULL,
    `source` VARCHAR(10) NOT NULL,
    `source_ref` CHAR(36),
    `expires_at` DATETIME(3),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    INDEX `billing_addon_balances_user_id_addon_code_idx`(`user_id`, `addon_code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_settings` (
    `key` VARCHAR(60) NOT NULL,
    `value` JSON NOT NULL,
    `updated_by_id` CHAR(36),
    `updated_at` DATETIME(3) NOT NULL,
    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_audit_log` (
    `id` CHAR(36) NOT NULL,
    `staff_user_id` CHAR(36) NOT NULL,
    `action` VARCHAR(60) NOT NULL,
    `entity` VARCHAR(30) NOT NULL,
    `entity_id` VARCHAR(64),
    `before` JSON,
    `after` JSON,
    `reason` VARCHAR(500),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `billing_audit_log_entity_entity_id_idx`(`entity`, `entity_id`),
    INDEX `billing_audit_log_staff_user_id_created_at_idx`(`staff_user_id`, `created_at`),
    INDEX `billing_audit_log_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `billing_plan_versions` ADD CONSTRAINT `billing_plan_versions_plan_id_fkey` FOREIGN KEY (`plan_id`) REFERENCES `billing_plans`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `billing_subscription_events` ADD CONSTRAINT `billing_subscription_events_subscription_id_fkey` FOREIGN KEY (`subscription_id`) REFERENCES `billing_subscriptions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `billing_payments` ADD CONSTRAINT `billing_payments_order_id_fkey` FOREIGN KEY (`order_id`) REFERENCES `billing_orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `billing_refunds` ADD CONSTRAINT `billing_refunds_payment_id_fkey` FOREIGN KEY (`payment_id`) REFERENCES `billing_payments`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
