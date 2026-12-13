-- Store billing in the apps: price list per channel, Google Play products, user choice billing.
CREATE TABLE `plan_period_prices` (
    `id` CHAR(36) NOT NULL,
    `plan_code` VARCHAR(30) NOT NULL,
    `period_months` INTEGER NOT NULL,
    `channel` VARCHAR(8) NOT NULL,
    `price_paise` INTEGER NOT NULL,
    `save_percent` INTEGER NULL,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `effective_from` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by_id` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    UNIQUE INDEX `plan_period_prices_plan_period_channel_from_key`(`plan_code`, `period_months`, `channel`, `effective_from`),
    INDEX `plan_period_prices_plan_code_channel_idx`(`plan_code`, `channel`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- One Play product per plan with a base plan per period: product ids repeat, so unique on (platform, product, base plan).
ALTER TABLE `plan_period_store_products` ADD COLUMN `base_plan_id` VARCHAR(63) NOT NULL DEFAULT '';
DROP INDEX `plan_period_store_products_product_id_key` ON `plan_period_store_products`;
CREATE UNIQUE INDEX `plan_period_store_products_platform_product_id_base_plan_id_key` ON `plan_period_store_products`(`platform`, `product_id`, `base_plan_id`);

ALTER TABLE `billing_orders`
    ADD COLUMN `store_base_plan_id` VARCHAR(63) NULL,
    ADD COLUMN `channel` VARCHAR(8) NOT NULL DEFAULT 'WEB',
    ADD COLUMN `external_transaction_token` TEXT NULL,
    ADD COLUMN `external_reported_at` DATETIME(3) NULL,
    ADD COLUMN `external_report_attempts` INTEGER NOT NULL DEFAULT 0;
UPDATE `billing_orders` SET `channel` = 'IOS' WHERE `gateway` = 'APPLE';

ALTER TABLE `billing_payments`
    ADD COLUMN `purchase_token` TEXT NULL,
    ADD COLUMN `purchase_token_hash` CHAR(64) NULL,
    ADD COLUMN `acknowledged_at` DATETIME(3) NULL,
    ADD COLUMN `ack_attempts` INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX `billing_payments_purchase_token_hash_key` ON `billing_payments`(`purchase_token_hash`);

ALTER TABLE `billing_refunds`
    ADD COLUMN `external_reported_at` DATETIME(3) NULL,
    ADD COLUMN `external_report_attempts` INTEGER NOT NULL DEFAULT 0;

ALTER TABLE `users` ADD COLUMN `play_account_id` CHAR(64) NULL;
CREATE UNIQUE INDEX `users_play_account_id_key` ON `users`(`play_account_id`);
