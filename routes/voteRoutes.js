/**
 * routes/voteRoutes.js
 *
 * GET /vote: the server lists players can vote on, this month's top voters and
 * last month's winners.
 */
import { getGlobalImage, isFeatureWebRouteEnabled } from "../api/common.js";
import { getWebAnnouncement } from "../controllers/announcementController.js";
import { getPlayerVotes, getTopVoters, listMonthWinners, listVoteRewards, listVoteSites } from "../controllers/voteController.js";
import { previousMonth } from "../lib/votes.mjs";

export default function voteRoutes(app, config, features) {
  app.get("/vote", async function (req, res) {
    if (!(await isFeatureWebRouteEnabled(app, features.votes, req, res, features))) return res;

    const username = req.session?.user?.username;
    const lastMonth = previousMonth();
    const [sites, rewards, topVoters, lastWinners, mine, globalImage, announcementWeb] = await Promise.all([
      listVoteSites(),
      listVoteRewards(),
      getTopVoters(),
      listMonthWinners(lastMonth.key),
      username ? getPlayerVotes(username) : null,
      getGlobalImage(),
      getWebAnnouncement(),
    ]);
    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("vote", {
        pageTitle: "Vote",
        pageDescription: `Vote for ${config.siteConfiguration.siteName} on Minecraft server lists.`,
        config,
        req,
        features,
        globalImage,
        announcementWeb,
        sites,
        hasRewards: rewards.some((reward) => !reward.monthly),
        hasPrizes: rewards.some((reward) => reward.monthly),
        lastMonth,
        lastWinners,
        topVoters,
        mine,
      })
    );
    return res;
  });
}
