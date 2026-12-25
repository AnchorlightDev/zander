-- The library photo a player chose for their profile banner. NULL means the
-- banner rotates like every other page.

ALTER TABLE `users`
  ADD COLUMN `profileBanner_url` VARCHAR(500) NULL AFTER `profilePicture_email`;
