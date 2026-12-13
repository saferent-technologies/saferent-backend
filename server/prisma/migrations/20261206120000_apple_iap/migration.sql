-- Apple In-App Purchase for iOS plans, and free listing ending reminders.
CREATE TABLE `plan_period_store_products` (
  `id` CHAR(36) NOT NULL,
  `plan_code` VARCHAR(30) NOT NULL,
  `period_months` INTEGER NOT NULL,
  `platform` VARCHAR(10) NOT NULL,
  `product_id` VARCHAR(150) NOT NULL,
  `active` BOOLEAN NOT NULL DEFAULT true,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  UNIQUE INDEX `plan_period_store_products_product_id_key`(`product_id`),
  UNIQUE INDEX `plan_period_store_products_plan_code_period_months_platform_key`(`plan_code`, `period_months`, `platform`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `billing_orders` ADD COLUMN `app_account_token` CHAR(36) NULL, ADD COLUMN `store_product_id` VARCHAR(150) NULL;
CREATE UNIQUE INDEX `billing_orders_app_account_token_key` ON `billing_orders`(`app_account_token`);

ALTER TABLE `billing_payments` ADD COLUMN `original_transaction_id` VARCHAR(64) NULL, ADD COLUMN `currency` VARCHAR(3) NULL, ADD COLUMN `environment` VARCHAR(12) NULL, ADD COLUMN `fee_paise` BIGINT NOT NULL DEFAULT 0;
CREATE INDEX `billing_payments_original_transaction_id_idx` ON `billing_payments`(`original_transaction_id`);

ALTER TABLE `billing_free_slots` ADD COLUMN `reminders` JSON NULL;
