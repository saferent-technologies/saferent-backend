-- Plans can cover chosen property types (NULL = every type of the plan's group).
ALTER TABLE `billing_plan_versions` ADD COLUMN `property_types` JSON NULL;
