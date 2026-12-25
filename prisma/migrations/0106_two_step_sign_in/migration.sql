-- Authenticator app for password sign-ins. One row per person who turned it on.
CREATE TABLE `userTwoFactor` (
  `userId` INTEGER NOT NULL,
  -- Encrypted with a key derived from sessionCookieSecret (lib/twoFactor.mjs).
  `secret` VARCHAR(255) NOT NULL,
  -- The 30 second step of the last accepted code, so a code works only once.
  `lastUsedStep` BIGINT NOT NULL DEFAULT 0,
  `enabledAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  PRIMARY KEY (`userId`),
  CONSTRAINT `fk_userTwoFactor_users` FOREIGN KEY (`userId`) REFERENCES `users`(`userId`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- One-time codes for when the phone is lost. Deleted when used.
CREATE TABLE `userRecoveryCodes` (
  `userId` INTEGER NOT NULL,
  `codeHash` CHAR(64) NOT NULL,

  PRIMARY KEY (`userId`, `codeHash`),
  CONSTRAINT `fk_userRecoveryCodes_users` FOREIGN KEY (`userId`) REFERENCES `users`(`userId`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Emailed sign-in codes for staff without an authenticator app. Same shape as
-- userPasswordResets, so verifyStoredCode() checks both.
CREATE TABLE `userLoginCodes` (
  `loginCodeId` INTEGER NOT NULL AUTO_INCREMENT,
  `userId` INTEGER NOT NULL,
  `codeHash` VARCHAR(255) NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `consumed` BOOLEAN NOT NULL DEFAULT FALSE,
  `attempts` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `consumedAt` DATETIME(3) NULL,

  PRIMARY KEY (`loginCodeId`),
  INDEX `userLoginCodes_userId_createdAt_idx` (`userId`, `createdAt`),
  CONSTRAINT `fk_userLoginCodes_users` FOREIGN KEY (`userId`) REFERENCES `users`(`userId`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
