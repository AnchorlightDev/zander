-- Rank-restricted webstore items.
--
-- When a product has one or more rows here, only visitors who hold at least
-- one of those LuckPerms groups may see or purchase it. A product with no
-- rows behaves as before: visible to everyone (subject to the existing
-- visible / category / availability checks).
--
-- Follows the same child-table pattern as event_rank_access (migration 0042).
CREATE TABLE `webstoreItemRankAccess` (
  `id`             INT          NOT NULL AUTO_INCREMENT,
  `stripePriceId`  VARCHAR(255) NOT NULL,
  `rankSlug`       VARCHAR(64)  NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `webstoreItemRankAccess_price_rank_key` (`stripePriceId`, `rankSlug`),
  INDEX `webstoreItemRankAccess_rankSlug_idx` (`rankSlug`)
) ENGINE = InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
