-- Public "delete my account" requests (Google Play Data safety / Apple account deletion).
CREATE TABLE `account_deletion_requests` (
    `id` CHAR(36) NOT NULL,
    `phone` VARCHAR(20) NOT NULL,
    `email` VARCHAR(254) NULL,
    `name` VARCHAR(120) NULL,
    `reason` VARCHAR(500) NULL,
    `user_id` CHAR(36) NULL,
    `status` VARCHAR(12) NOT NULL DEFAULT 'PENDING',
    `note` VARCHAR(500) NULL,
    `handled_by_id` CHAR(36) NULL,
    `handled_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `account_deletion_requests_status_created_at_idx`(`status`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
