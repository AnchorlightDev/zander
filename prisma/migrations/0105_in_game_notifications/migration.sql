-- When the proxy told the player about a notification in game.
ALTER TABLE `userNotifications` ADD COLUMN `inGameSentAt` DATETIME(3) NULL;

-- Nobody should be told in game about notifications from before this existed.
UPDATE `userNotifications` SET `inGameSentAt` = CURRENT_TIMESTAMP(3);

-- What each person wants to be told about in game. No row means everything.
CREATE TABLE `notificationSettings` (
  `userId` INTEGER NOT NULL,
  `inGame` BOOLEAN NOT NULL DEFAULT TRUE,
  `inGameTickets` BOOLEAN NOT NULL DEFAULT TRUE,
  `inGameForums` BOOLEAN NOT NULL DEFAULT TRUE,
  `inGameEvents` BOOLEAN NOT NULL DEFAULT TRUE,
  `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

  PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
