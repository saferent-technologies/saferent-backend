-- Listing benefits on pricing (property and unit).
ALTER TABLE `property_pricing` ADD COLUMN `benefits` JSON NULL;

-- Amenity scope (BUILDING / UNIT / PG_ROOM) and the property types each amenity applies to.
ALTER TABLE `amenities` ADD COLUMN `scope` VARCHAR(10) NOT NULL DEFAULT 'BUILDING', ADD COLUMN `property_types` JSON NULL;

-- PG / hostel building fields renamed: pgType → pgFor, foodAvailable → foodProvided, cctvAvailable → cctv.
-- Old keys stay in place (readable); the new keys are copied only when not set yet.
UPDATE `properties` SET `attributes` = JSON_SET(`attributes`, '$.pgFor', JSON_EXTRACT(`attributes`, '$.pgType'))
  WHERE `property_type` IN ('PG', 'HOSTEL') AND JSON_EXTRACT(`attributes`, '$.pgType') IS NOT NULL AND JSON_EXTRACT(`attributes`, '$.pgFor') IS NULL;
UPDATE `properties` SET `attributes` = JSON_SET(`attributes`, '$.foodProvided', JSON_EXTRACT(`attributes`, '$.foodAvailable'))
  WHERE `property_type` IN ('PG', 'HOSTEL') AND JSON_EXTRACT(`attributes`, '$.foodAvailable') IS NOT NULL AND JSON_EXTRACT(`attributes`, '$.foodProvided') IS NULL;
UPDATE `properties` SET `attributes` = JSON_SET(`attributes`, '$.cctv', JSON_EXTRACT(`attributes`, '$.cctvAvailable'))
  WHERE `property_type` IN ('PG', 'HOSTEL') AND JSON_EXTRACT(`attributes`, '$.cctvAvailable') IS NOT NULL AND JSON_EXTRACT(`attributes`, '$.cctv') IS NULL;
