-- Each hero profile now holds two sets of media: HOME for the front page hero
-- and GLOBAL for the image banners on every other page. Existing media stays on
-- the front page set.

ALTER TABLE `heroMedia`
  ADD COLUMN `placement` ENUM('HOME','GLOBAL') NOT NULL DEFAULT 'HOME' AFTER `profileId`;
