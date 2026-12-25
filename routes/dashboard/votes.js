/**
 * routes/dashboard/votes.js
 *
 *   GET  /dashboard/votes                       sites, rewards and recent votes
 *   POST /dashboard/votes/sites                 add a voting site
 *   POST /dashboard/votes/sites/:id             save a voting site
 *   POST /dashboard/votes/sites/:id/delete
 *   POST /dashboard/votes/rewards               add a reward command
 *   POST /dashboard/votes/ranks                 add a rank for the top voter of the month
 *   POST /dashboard/votes/rewards/:id/delete
 */
import { generateLog, getGlobalImage, hasPermission, setBannerCookie } from "../../api/common.js";
import { getWebAnnouncement } from "../../controllers/announcementController.js";
import { listRanks } from "../../controllers/serverAccessController.js";
import {
  createVoteReward,
  createVoteSite,
  deleteVoteReward,
  deleteVoteSite,
  listRecentVotes,
  listRewardServers,
  listUnknownServices,
  listVoteRewards,
  listVoteSites,
  updateVoteSite,
} from "../../controllers/voteController.js";
import { ANY_SERVER, VOTE_LIMITS, VOTE_PERMISSION, parseVoteRank, parseVoteReward, parseVoteSite } from "../../lib/votes.mjs";

const PAGE = "/dashboard/votes";

export default function dashboardVotesRoute(app, config, db, features) {
  app.get(PAGE, async function (req, res) {
    if (!(await hasPermission(VOTE_PERMISSION, req, res, features))) return res;
    const [sites, rewards, servers, recentVotes, unknownServices, ranks, globalImage, announcementWeb] = await Promise.all([
      listVoteSites(),
      listVoteRewards(),
      listRewardServers(),
      listRecentVotes(),
      listUnknownServices(),
      listRanks().catch(() => []),
      getGlobalImage(),
      getWebAnnouncement(),
    ]);
    res.header("content-type", "text/html; charset=utf-8").send(
      await app.view("dashboard/votes/index", {
        pageTitle: "Dashboard - Votes",
        config,
        req,
        features,
        globalImage,
        announcementWeb,
        sites,
        rewards,
        servers: [{ slug: ANY_SERVER, name: "Whichever server they are on" }, ...servers],
        recentVotes,
        unknownServices,
        ranks,
        limits: VOTE_LIMITS,
      })
    );
    return res;
  });

  /** Register a form post. `save` returns what it did, or throws an error to show. */
  function onPost(path, save) {
    app.post(`${PAGE}${path}`, async function (req, res) {
      if (!(await hasPermission(VOTE_PERMISSION, req, res, features))) return res;
      try {
        const done = await save(req, Number(req.params.id));
        await generateLog(req.session.user.userId, "SUCCESS", "VOTES", done).catch(() => {});
        setBannerCookie("success", `${done}.`, res);
      } catch (error) {
        if (error.code === "P2002") error.shown = "Another site already uses that service name.";
        if (error.code === "P2025") error.shown = "That site no longer exists.";
        if (!error.shown) console.error("[dashboard/votes] save failed:", error);
        setBannerCookie("danger", error.shown || "That could not be saved. Please try again.", res);
      }
      return res.redirect(PAGE);
    });
  }

  /** The checked form, or an error to show. */
  function checked({ value, error }) {
    if (error) throw Object.assign(new Error(error), { shown: error });
    return value;
  }

  onPost("/sites", async (req) => {
    const site = checked(parseVoteSite(req.body));
    await createVoteSite(site);
    return `Added voting site "${site.name}"`;
  });
  onPost("/sites/:id", async (req, id) => {
    const site = checked(parseVoteSite(req.body));
    await updateVoteSite(id, site);
    return `Saved voting site "${site.name}"`;
  });
  onPost("/sites/:id/delete", async (req, id) => {
    await deleteVoteSite(id);
    return `Deleted voting site #${id}`;
  });
  onPost("/rewards", async (req) => {
    const servers = await listRewardServers();
    const reward = checked(parseVoteReward(req.body, servers.map((server) => server.slug)));
    await createVoteReward(reward);
    return `Added ${reward.monthly ? "monthly prize" : "vote reward"} on ${reward.serverSlug}: ${reward.command}`;
  });
  onPost("/ranks", async (req) => {
    const [servers, ranks] = await Promise.all([listRewardServers(), listRanks()]);
    const rank = checked(parseVoteRank(req.body, servers.map((server) => server.slug), ranks));
    await createVoteReward(rank);
    return `Added the ${rank.rankGroup} rank for the top voter of the month`;
  });
  onPost("/rewards/:id/delete", async (req, id) => {
    await deleteVoteReward(id);
    return `Deleted vote reward #${id}`;
  });
}
