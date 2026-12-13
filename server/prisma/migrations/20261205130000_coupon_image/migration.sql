-- Coupon picture for the offer notification.
ALTER TABLE `billing_coupons` ADD COLUMN `image_key` VARCHAR(255) NULL, ADD COLUMN `image_mime` VARCHAR(50) NULL;
