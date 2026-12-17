-- Hero media profiles: switchable sets of background images/videos for the
-- front page hero.  Each profile has a date window (month+day) so a seasonal
-- profile like "Christmas" activates automatically every year.

CREATE TABLE `heroProfiles` (
  `profileId`  INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name`       VARCHAR(100)  NOT NULL,
  `slug`       VARCHAR(100)  NOT NULL,
  `isDefault`  TINYINT(1)    NOT NULL DEFAULT 0,
  `startMonth` TINYINT       NULL,
  `startDay`   TINYINT       NULL,
  `endMonth`   TINYINT       NULL,
  `endDay`     TINYINT       NULL,
  `createdAt`  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`profileId`),
  UNIQUE KEY `heroProfiles_slug_key` (`slug`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `heroMedia` (
  `mediaId`      INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `profileId`    INT UNSIGNED NOT NULL,
  `mediaType`    ENUM('IMAGE','VIDEO') NOT NULL DEFAULT 'IMAGE',
  `url`          VARCHAR(500) NOT NULL,
  `cloudinaryId` VARCHAR(255) NULL,
  `originalName` VARCHAR(255) NULL,
  `sortOrder`    INT NOT NULL DEFAULT 0,
  `createdAt`    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`mediaId`),
  INDEX `heroMedia_profileId_idx` (`profileId`),
  CONSTRAINT `heroMedia_profileId_fkey` FOREIGN KEY (`profileId`)
    REFERENCES `heroProfiles`(`profileId`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
