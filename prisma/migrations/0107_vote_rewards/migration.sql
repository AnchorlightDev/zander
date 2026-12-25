-- Server lists players can vote on, shown at /vote.
CREATE TABLE `voteSites` (
  `siteId` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(100) NOT NULL,
  `url` VARCHAR(500) NOT NULL,
  -- The name the site sends with each vote.
  `serviceName` VARCHAR(100) NOT NULL,
  `position` INTEGER NOT NULL DEFAULT 0,

  PRIMARY KEY (`siteId`),
  UNIQUE INDEX `voteSites_serviceName_key` (`serviceName`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Console commands run for every counted vote, or for the top voter of each month.
CREATE TABLE `voteRewards` (
  `rewardId` INTEGER NOT NULL AUTO_INCREMENT,
  -- A server's proxy name, or "any" for whichever server the player is on.
  `serverSlug` VARCHAR(64) NOT NULL,
  `command` VARCHAR(500) NOT NULL,
  `monthly` BOOLEAN NOT NULL DEFAULT false,
  -- A LuckPerms group the top voter holds for the next month, instead of a command.
  `rankGroup` VARCHAR(36) NULL,

  PRIMARY KEY (`rewardId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Not called "votes": older installs still have that table from the first voting system.
CREATE TABLE `serverListVotes` (
  `voteId` INTEGER NOT NULL AUTO_INCREMENT,
  -- Hash that is the same when several servers report one vote.
  `dedupeKey` CHAR(64) NOT NULL,
  `username` VARCHAR(17) NOT NULL,
  `serviceName` VARCHAR(100) NOT NULL,
  -- False when no site had this service name, so nothing was given.
  `counted` BOOLEAN NOT NULL,
  `votedAt` DATETIME(3) NOT NULL,

  PRIMARY KEY (`voteId`),
  UNIQUE INDEX `serverListVotes_dedupeKey_key` (`dedupeKey`),
  INDEX `serverListVotes_votedAt_idx` (`votedAt`),
  INDEX `serverListVotes_username_votedAt_idx` (`username`, `votedAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- The most active voters of each finished month; more than one after a tie.
CREATE TABLE `voteMonthlyWinners` (
  -- YYYY-MM, in UTC.
  `month` CHAR(7) NOT NULL,
  `username` VARCHAR(17) NOT NULL,
  `total` INTEGER NOT NULL,
  -- When they were posted in Discord.
  `announcedAt` DATETIME(3) NULL,

  PRIMARY KEY (`month`, `username`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Reward commands owed for a vote or a monthly win. They wait here until the player is online.
CREATE TABLE `voteRewardDeliveries` (
  `deliveryId` INTEGER NOT NULL AUTO_INCREMENT,
  -- Empty for a monthly prize.
  `voteId` INTEGER NULL,
  `username` VARCHAR(17) NOT NULL,
  `serverSlug` VARCHAR(64) NOT NULL,
  `command` TEXT NOT NULL,
  -- When it was handed to the game server (executorTasks).
  `queuedAt` DATETIME(3) NULL,

  PRIMARY KEY (`deliveryId`),
  INDEX `voteRewardDeliveries_username_queuedAt_idx` (`username`, `queuedAt`),
  CONSTRAINT `fk_voteRewardDeliveries_votes` FOREIGN KEY (`voteId`) REFERENCES `serverListVotes`(`voteId`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
