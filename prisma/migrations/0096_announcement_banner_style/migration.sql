-- Website banner appearance (theme, icon, heading, button text, colours,
-- dismissible) as JSON; NULL = the default blue info banner.
ALTER TABLE `announcements` ADD COLUMN `bannerStyle` JSON NULL;
