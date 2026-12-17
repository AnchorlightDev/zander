-- Forum Time Polls: scheduling / availability polls attached to a discussion.
-- Mirrors the forumPolls / forumPollOptions / forumPollVotes shape.
-- Every candidate time is stored as an absolute UTC instant (slotStartUtc);
-- each respondent's own IANA time zone is captured on their response row.

CREATE TABLE `forumTimePolls` (
  `timePollId`        INT          NOT NULL AUTO_INCREMENT,
  `discussionId`      INT          NOT NULL,
  `question`          VARCHAR(500) NOT NULL,
  `mode`              ENUM('grid','candidates') NOT NULL DEFAULT 'grid',
  `rangeStartDate`    DATE         NULL,
  `rangeEndDate`      DATE         NULL,
  `dayStartMinute`    SMALLINT     NULL,
  `dayEndMinute`      SMALLINT     NULL,
  `slotMinutes`       SMALLINT     NOT NULL DEFAULT 30,
  `organizerTimeZone` VARCHAR(64)  NOT NULL,
  `allowMaybe`        TINYINT(1)   NOT NULL DEFAULT 1,
  `showRespondents`   TINYINT(1)   NOT NULL DEFAULT 0,
  `expiresAt`         DATETIME(3)  NULL,
  `createdByUserId`   INT          NOT NULL,
  `createdAt`         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`timePollId`),
  UNIQUE INDEX `forumTimePolls_discussionId_key` (`discussionId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `forumTimePollSlots` (
  `slotId`       INT         NOT NULL AUTO_INCREMENT,
  `timePollId`   INT         NOT NULL,
  `slotStartUtc` DATETIME(3) NOT NULL,
  `orderIndex`   INT         NOT NULL DEFAULT 0,
  PRIMARY KEY (`slotId`),
  INDEX `forumTimePollSlots_timePollId_idx` (`timePollId`),
  UNIQUE INDEX `forumTimePollSlots_poll_instant_key` (`timePollId`, `slotStartUtc`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `forumTimePollResponses` (
  `responseId`         INT         NOT NULL AUTO_INCREMENT,
  `timePollId`         INT         NOT NULL,
  `userId`             INT         NOT NULL,
  `respondentTimeZone` VARCHAR(64) NOT NULL,
  `createdAt`          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`responseId`),
  UNIQUE INDEX `forumTimePollResponses_poll_user_key` (`timePollId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `forumTimePollAvailability` (
  `availabilityId` INT       NOT NULL AUTO_INCREMENT,
  `responseId`     INT       NOT NULL,
  `slotId`         INT       NOT NULL,
  `status`         TINYINT   NOT NULL DEFAULT 2,
  PRIMARY KEY (`availabilityId`),
  UNIQUE INDEX `forumTimePollAvailability_response_slot_key` (`responseId`, `slotId`),
  INDEX `forumTimePollAvailability_slotId_idx` (`slotId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `forumTimePolls`
  ADD CONSTRAINT `forumTimePolls_discussionId_fkey`
  FOREIGN KEY (`discussionId`) REFERENCES `forumDiscussions`(`discussionId`)
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `forumTimePollSlots`
  ADD CONSTRAINT `forumTimePollSlots_timePollId_fkey`
  FOREIGN KEY (`timePollId`) REFERENCES `forumTimePolls`(`timePollId`)
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `forumTimePollResponses`
  ADD CONSTRAINT `forumTimePollResponses_timePollId_fkey`
  FOREIGN KEY (`timePollId`) REFERENCES `forumTimePolls`(`timePollId`)
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `forumTimePollAvailability`
  ADD CONSTRAINT `forumTimePollAvailability_responseId_fkey`
  FOREIGN KEY (`responseId`) REFERENCES `forumTimePollResponses`(`responseId`)
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `forumTimePollAvailability`
  ADD CONSTRAINT `forumTimePollAvailability_slotId_fkey`
  FOREIGN KEY (`slotId`) REFERENCES `forumTimePollSlots`(`slotId`)
  ON DELETE CASCADE ON UPDATE CASCADE;
