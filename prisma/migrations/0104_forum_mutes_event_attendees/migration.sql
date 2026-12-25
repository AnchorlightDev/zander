-- People who turned off reply notifications for a forum discussion.
CREATE TABLE `forumDiscussionMutes` (
  `discussionId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  PRIMARY KEY (`discussionId`, `userId`),
  CONSTRAINT `forumDiscussionMutes_discussionId_fkey`
    FOREIGN KEY (`discussionId`) REFERENCES `forumDiscussions` (`discussionId`)
    ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- People who said they are going to an event. remindedAt is set once their
-- reminder has gone out, and cleared when the event moves to a new time.
CREATE TABLE `event_attendees` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `eventId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `remindedAt` DATETIME(3) NULL,

  UNIQUE INDEX `event_attendees_eventId_userId_key` (`eventId`, `userId`),
  PRIMARY KEY (`id`),
  CONSTRAINT `event_attendees_eventId_fkey`
    FOREIGN KEY (`eventId`) REFERENCES `events` (`eventId`)
    ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
