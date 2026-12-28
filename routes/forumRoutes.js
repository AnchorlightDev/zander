import {
  getCategoriesForUser,
  getCategoryBySlug,
  getDiscussionWithCategory,
  getDiscussionPosts,
  createDiscussion,
  updateDiscussion,
  deleteDiscussion,
  createReply,
  updatePost,
  deletePost,
  getPostById,
  getRecentDiscussions,
  getCategoryDiscussions,
  setDiscussionFlags,
  permissionMatch,
  getPostRevisions,
  moveDiscussion,
  getAllCategoriesForAdmin,
  forumViewerPermissions,
  incrementDiscussionViews,
  getUserDraftDiscussions,
  getScheduledDiscussions,
  publishDiscussion,
  searchDiscussions,
  isDiscussionMuted,
  setDiscussionMuted,
  findMentionedUsers,
  suggestMentions,
} from "../controllers/forumController.js";
import { resolvePublishState } from "../lib/forumPublishing.mjs";
import { linkifyHtml } from "../lib/htmlSanitize.js";
import { extractMentions, linkMentions, mentionHeadUrl } from "../lib/forums/forumMentions.mjs";
import { highlightParts, parseSearchQuery } from "../lib/forums/forumSearch.mjs";
import { checkRateLimit } from "../lib/rateLimiter.mjs";
import { allowUserAction } from "../lib/userRateLimit.mjs";
import { getNotificationSummary, markForumNotificationsRead } from "../controllers/notificationController.js";
import {
  validatePollInput,
  createPoll,
  getPollByDiscussionId,
  castVote,
  changeVote,
} from "../controllers/forumPollController.js";
import {
  createTimePoll,
  getTimePollByDiscussionId,
  submitAvailability,
  updateTimePollMeta,
  changeTimePollSlotSize,
} from "../controllers/forumTimePollController.js";
import { validateTimePollInput } from "../lib/timePoll.mjs";
import {
  getGlobalImage,
  isFeatureWebRouteEnabled,
  isLoggedIn,
  setBannerCookie,
  internalApiHeaders,
} from "../api/common.js";
import { UserGetter } from "../controllers/userController.js";
import {
  getGroupsGrantingPermission,
  getDonatorRankSlugs,
  getRankMetaMap,
} from "../services/rankMetaService.js";
import { buildLockCopy, isSupporterEvent } from "../lib/eventAccess.js";
import { getWebAnnouncement } from "../controllers/announcementController.js";
import { sendForumLog, stripHtmlAndTruncate } from "../lib/forums/forumLog.mjs";
import { hasActiveWebBan } from "../controllers/discordPunishmentController.js";
import {
  addReaction,
  getPostEmojiKeys,
  getReactionSummaries,
  hasReaction,
  removeReaction,
} from "../controllers/forumReactionController.js";
import { getBridgeByCategoryId } from "../controllers/forumBridgeController.js";
import { WEB_REACTION_PALETTE, isAllowedWebReaction, parseEmojiKey } from "../lib/forums/reactionEmoji.mjs";

const PERMISSIONS = {
  MODERATE: "zander.forums.moderate",
  DELETE_POST: "zander.forums.post.delete",
  VIEW_ARCHIVED: "zander.forums.viewArchived",
  STICKY: "zander.forums.discussion.sticky",
  LOCK: "zander.forums.discussion.lock",
  ARCHIVE: "zander.forums.discussion.archive",
  SCHEDULE: "zander.forums.schedule",
};

// Shared with the homepage's latest-posts section (forumViewerPermissions)
const getUserPermissions = forumViewerPermissions;

function getCurrentUserId(req) {
  return req.session?.user?.userId || null;
}

function isContentEmpty(rawValue) {
  if (rawValue === undefined || rawValue === null) {
    return true;
  }

  // Limit input length before applying regex to prevent ReDoS
  const capped = String(rawValue).slice(0, 50_000);
  const stripped = capped
    .replace(/<[^>]{0,2000}>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .trim();

  return stripped.length === 0;
}

function userCanViewCategory(category, req) {
  // Special permission: @authenticated means user must be logged in
  if (category.viewPermission === "@authenticated") {
    return isLoggedIn(req);
  }
  const permissions = getUserPermissions(req);
  return permissionMatch(permissions, category.viewPermission);
}

function userCanPostInCategory(category, req) {
  if (!isLoggedIn(req)) {
    return false;
  }

  if (!category.postPermission) {
    return true;
  }

  // Special permission: @authenticated means any logged-in user can post
  if (category.postPermission === "@authenticated") {
    return true;
  }

  const permissions = getUserPermissions(req);
  return permissionMatch(permissions, category.postPermission);
}

function userCanModerate(req) {
  const permissions = getUserPermissions(req);
  return permissionMatch(permissions, PERMISSIONS.MODERATE);
}

// A draft or scheduled thread is not public: only its author and moderators
// can open it, so only they can act on it (vote, respond, mute).
function discussionHiddenFromUser(discussion, req) {
  if (discussion.status === "published") return false;
  const userId = getCurrentUserId(req);
  const isAuthor = userId != null && userId === discussion.createdBy;
  return !isAuthor && !userCanModerate(req);
}

function userCanDeleteAnyPost(req) {
  const permissions = getUserPermissions(req);
  return (
    permissionMatch(permissions, PERMISSIONS.DELETE_POST) ||
    permissionMatch(permissions, PERMISSIONS.MODERATE)
  );
}

function includeArchivedDiscussions(req) {
  const permissions = getUserPermissions(req);
  return (
    permissionMatch(permissions, PERMISSIONS.MODERATE) ||
    permissionMatch(permissions, PERMISSIONS.VIEW_ARCHIVED)
  );
}

function userCanSticky(req) {
  const permissions = getUserPermissions(req);
  return (
    permissionMatch(permissions, PERMISSIONS.STICKY) ||
    permissionMatch(permissions, PERMISSIONS.MODERATE)
  );
}

function userCanLock(req) {
  const permissions = getUserPermissions(req);
  return (
    permissionMatch(permissions, PERMISSIONS.LOCK) ||
    permissionMatch(permissions, PERMISSIONS.MODERATE)
  );
}

function userCanArchive(req) {
  const permissions = getUserPermissions(req);
  return (
    permissionMatch(permissions, PERMISSIONS.ARCHIVE) ||
    permissionMatch(permissions, PERMISSIONS.MODERATE)
  );
}

function userCanSchedule(req) {
  const permissions = getUserPermissions(req);
  return (
    permissionMatch(permissions, PERMISSIONS.SCHEDULE) ||
    permissionMatch(permissions, PERMISSIONS.MODERATE)
  );
}

function paginate(total, page, perPage) {
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const currentPage = Math.min(Math.max(1, page), totalPages);

  return {
    total,
    perPage,
    currentPage,
    totalPages,
    hasPrev: currentPage > 1,
    hasNext: currentPage < totalPages,
  };
}

function getSiteBaseUrl(req) {
  const configuredAddress =
    typeof process.env.siteAddress === "string"
      ? process.env.siteAddress.trim()
      : "";

  if (configuredAddress) {
    return configuredAddress.replace(/\/$/, "");
  }

  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const protocol =
    req.headers["x-forwarded-proto"] || req.protocol || "https";

  if (protocol && host) {
    return `${protocol}://${host}`;
  }

  return "";
}

function buildPostPermalink(req, discussion, postId) {
  if (!discussion || !postId) {
    return "";
  }

  const baseUrl = getSiteBaseUrl(req);
  if (!baseUrl) {
    return "";
  }

  const slug = discussion.slug ? `/${discussion.slug}` : "";
  return `${baseUrl}/forums/discussion/${discussion.discussionId}${slug}#post-${postId}`;
}

// The forum log (Discord webhook) lives in lib/forums/forumLog.mjs, shared
// with the MCP tools, scheduler actions and the scheduled-publish cron.

/**
 * Render the right thing when someone cannot view a forum category.
 *
 * A bare 404 was wrong for the case this exists to serve: a supporter-only
 * board such as "ChunkBound Supporter Early Access" is *meant* to be
 * discoverable -- telling a visitor it does not exist is both untrue and a
 * wasted chance to explain how to get in.
 *
 * But a 404 is exactly right for a staff-only board, where confirming the
 * thread exists leaks something.  So the decision follows the rank: if any
 * group granting the category's viewPermission is a purchasable (donator)
 * rank, show the locked page with an upsell; otherwise keep the 404.
 *
 * `title` is shown only on the locked page, never on the 404 path.
 *
 * @returns true if a response was sent.
 */
async function renderCategoryLocked(app, res, req, category, config, features, { title = null, subject = "discussion" } = {}) {
  const [grantingRanks, donatorSlugs, rankMeta] = await Promise.all([
    getGroupsGrantingPermission(category?.viewPermission),
    getDonatorRankSlugs(),
    getRankMetaMap(),
  ]);

  const requiredRanks = grantingRanks.map((r) => r.rankSlug);
  const supporter = isSupporterEvent(requiredRanks, donatorSlugs);

  // Nothing purchasable grants it (staff-only, or LuckPerms unreachable):
  // fall back to the old behaviour rather than advertising a board the
  // visitor has no route into.
  if (!supporter) {
    await renderForumsView(app, res, req, "session/notFound", { pageTitle: `404 Not Found` }, config, features);
    return true;
  }

  const lock = buildLockCopy(requiredRanks, rankMeta, supporter, Boolean(req.session?.user), subject);

  res.status(403);
  await renderForumsView(
    app,
    res,
    req,
    "modules/forums/locked",
    {
      pageTitle: lock.heading,
      pageDescription: lock.body,
      lock,
      lockedTitle: title,
      categoryName: category?.name || null,
    },
    config,
    features
  );
  return true;
}

async function renderForumsView(app, res, req, viewPath, data, config, features) {
  const [globalImage, announcementWeb] = await Promise.all([
    getGlobalImage(),
    getWebAnnouncement(),
  ]);

  res
    .header("content-type", "text/html; charset=utf-8")
    .header("cache-control", "no-store")
    .send(
    await app.view(viewPath, {
      ...data,
      config,
      features,
      req,
      globalImage,
      announcementWeb,
    })
  );
}

export default function forumRoutes(
  app,
  client,
  fetch,
  moment,
  config,
  db,
  features,
  lang
) {
  const ensureFeature = async (req, res) => {
    if (!features.forums) {
      if (!await isFeatureWebRouteEnabled(app, features.forums, req, res, features)) return;
      return false;
    }

    return true;
  };

  const userGetter = new UserGetter();

  app.get("/fourms", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    return res.redirect("/forums", 301);
  });

  app.get("/forums", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    try {
      const permissions = getUserPermissions(req);
      const includeArchived = includeArchivedDiscussions(req);
      const categoryData = await getCategoriesForUser(permissions);
      const categoryIds = (categoryData.flat || []).map(
        (category) => category.categoryId
      );

      const page = Number.parseInt(req.query.page, 10) || 1;
      const perPage = 20;

      const { discussions, total } = await getRecentDiscussions({
        categoryIds,
        page,
        perPage,
        includeArchived,
      });

      await renderForumsView(
        app,
        res,
        req,
        "modules/forums/index",
        {
          pageTitle: `Recent Discussions`,
          categories: categoryData.tree,
          discussions,
          activeCategory: null,
          pagination: paginate(total, page, perPage),
          moment,
          canModerate: userCanModerate(req),
        },
        config,
        features
      );
    } catch (error) {
      console.error("[FORUMS] GET /forums error:", error);
      if (!res.sent) throw error;
    }
    return;
  });

  app.get("/forums/search", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }
    // Each search reads a lot of posts, so one visitor cannot run them nonstop.
    if (!checkRateLimit(req, res, { windowMs: 60_000, max: 30 })) return;

    try {
      const { query, words, tooShort } = parseSearchQuery(req.query.q);
      const categoryData = await getCategoriesForUser(getUserPermissions(req));
      const perPage = 20;
      const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
      const { results, total } = await searchDiscussions({
        categoryIds: categoryData.flat.map((category) => category.categoryId),
        words,
        page,
        perPage,
        includeArchived: includeArchivedDiscussions(req),
      });

      await renderForumsView(
        app,
        res,
        req,
        "modules/forums/search",
        {
          pageTitle: "Search",
          categories: categoryData.tree,
          activeCategory: null,
          searchQuery: query,
          tooShort,
          results: results.map((result) => ({
            ...result,
            titleParts: highlightParts(result.title, words),
            snippetParts: highlightParts(result.snippet, words),
          })),
          pagination: paginate(total, page, perPage),
        },
        config,
        features
      );
    } catch (error) {
      console.error("[FORUMS] GET /forums/search error:", error);
      if (!res.sent) throw error;
    }
    return;
  });

  // Username suggestions while typing @ in the post editor.
  app.get("/forums/mentions", async function (req, res) {
    if (!features.forums || !isLoggedIn(req)) return res.code(403).send([]);
    if (!allowUserAction(req, res, "forumMentionSearch")) return res;
    const typed = String(req.query?.q || "");
    const users = /^\.?\w{2,16}$/.test(typed) ? await suggestMentions(typed) : [];
    return res.send(users.map(({ username, uuid }) => ({ username, head: mentionHeadUrl(uuid) })));
  });

  app.get("/forums/drafts", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    if (!isLoggedIn(req)) {
      setBannerCookie("warning", "Sign in to see your drafts.", res);
      return res.redirect("/login");
    }

    try {
      const permissions = getUserPermissions(req);
      const canModerate = userCanModerate(req);
      const currentUserId = getCurrentUserId(req);
      const [categoryTree, drafts, allScheduled] = await Promise.all([
        getCategoriesForUser(permissions),
        getUserDraftDiscussions(currentUserId),
        // Moderators also see everyone else's scheduled threads, so they can
        // check what is queued to go out. Drafts stay private to their author.
        canModerate ? getScheduledDiscussions().catch(() => []) : Promise.resolve([]),
      ]);
      const othersScheduled = allScheduled.filter((d) => d.createdBy !== currentUserId);

      await renderForumsView(
        app,
        res,
        req,
        "modules/forums/drafts",
        {
          pageTitle: `My Drafts`,
          categories: categoryTree.tree,
          activeCategory: null,
          drafts,
          othersScheduled,
          canModerate,
          moment,
        },
        config,
        features
      );
    } catch (error) {
      console.error("[FORUMS] GET /forums/drafts error:", error);
      if (!res.sent) throw error;
    }
    return;
  });

  app.get("/forums/category/:slug", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    try {
      const slug = req.params.slug;
      const category = await getCategoryBySlug(slug);

      const permissions = getUserPermissions(req);
      const categoryTree = await getCategoriesForUser(permissions);

      if (!category) {
        await renderForumsView(app, res, req, "session/notFound", { pageTitle: `404 Not Found` }, config, features);
        return;
      }

      if (!userCanViewCategory(category, req)) {
        // The category exists but is gated. A supporter board says so and
        // offers a way in; anything else still 404s.
        await renderCategoryLocked(app, res, req, category, config, features, { subject: "board" });
        return;
      }

      const includeArchived = includeArchivedDiscussions(req);
      const page = Number.parseInt(req.query.page, 10) || 1;
      const perPage = 20;

      const canModerate = userCanModerate(req);
      const currentUserId = getCurrentUserId(req);
      const [{ discussions, total }, scheduledDiscussions] = await Promise.all([
        getCategoryDiscussions({
          categoryId: category.categoryId,
          page,
          perPage,
          includeArchived,
        }),
        // Scheduled threads are not public: moderators see every one queued in
        // this board, a member sees only their own. Logged-out visitors none.
        canModerate || currentUserId
          ? getScheduledDiscussions({
              categoryId: category.categoryId,
              createdBy: canModerate ? null : currentUserId,
            }).catch(() => [])
          : Promise.resolve([]),
      ]);

      await renderForumsView(
        app,
        res,
        req,
        "modules/forums/category",
        {
          pageTitle: `${category.name}`,
          categories: categoryTree.tree,
          activeCategory: category,
          category,
          discussions,
          scheduledDiscussions,
          pagination: paginate(total, page, perPage),
          moment,
          canModerate,
          canStartDiscussion:
            userCanPostInCategory(category, req) || userCanModerate(req),
        },
        config,
        features
      );
    } catch (error) {
      console.error("[FORUMS] GET /forums/category/:slug error:", error);
      if (!res.sent) throw error;
    }
    return;
  });

  app.get("/forums/category/:slug/new", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    try {
      const slug = req.params.slug;
      const category = await getCategoryBySlug(slug);

      if (!category || !userCanViewCategory(category, req)) {
        await renderForumsView(
          app,
          res,
          req,
          "session/notFound",
          {
            pageTitle: `404 Not Found`,
          },
          config,
          features
        );
        return;
      }

      if (!userCanPostInCategory(category, req) && !userCanModerate(req)) {
        if (!isLoggedIn(req)) {
          setBannerCookie(
            "warning",
            "You need to be signed in to start a discussion.",
            res
          );
          return res.redirect(`/login`);
        }

        await renderForumsView(
          app,
          res,
          req,
          "session/noPermission",
          {
            pageTitle: `Access Restricted`,
          },
          config,
          features
        );
        return;
      }

      const permissions = getUserPermissions(req);
      const categoryTree = await getCategoriesForUser(permissions);

      await renderForumsView(
        app,
        res,
        req,
        "modules/forums/newDiscussion",
        {
          pageTitle: `Start a Discussion`,
          categories: categoryTree.tree,
          activeCategory: category,
          category,
          canSchedule: userCanSchedule(req),
        },
        config,
        features
      );
    } catch (error) {
      console.error("[FORUMS] GET /forums/category/:slug/new error:", error);
      if (!res.sent) throw error;
    }
    return;
  });

  app.post("/forums/category/:slug", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    if (await hasActiveWebBan(getCurrentUserId(req))) {
      setBannerCookie("danger", "You are currently banned and cannot create discussions.", res);
      return res.redirect("/forums");
    }

    const slug = req.params.slug;
    const category = await getCategoryBySlug(slug);

    if (!category || !userCanViewCategory(category, req)) {
      await renderForumsView(
        app,
        res,
        req,
        "session/notFound",
        {
          pageTitle: `404 Not Found`,
        },
        config,
        features
      );
      return;
    }

    if (!userCanPostInCategory(category, req) && !userCanModerate(req)) {
      setBannerCookie(
        "danger",
        "You do not have permission to start a discussion in this category.",
        res
      );
      return res.redirect(`/forums/category/${category.slug}`);
    }

    const title = (req.body.title || "").trim();
    const content = req.body.content || "";

    const userId = getCurrentUserId(req);

    if (!userId) {
      setBannerCookie(
        "warning",
        "You need to be signed in to start a discussion.",
        res
      );
      return res.redirect(`/login`);
    }

    if (!userCanModerate(req) && !allowUserAction(req, res, "forumThread", `/forums/category/${category.slug}`)) return;

    if (!title || isContentEmpty(content)) {
      setBannerCookie(
        "danger",
        "Both a title and content are required to create a discussion.",
        res
      );
      return res.redirect(`/forums/category/${category.slug}/new`);
    }

    // Validate poll fields before creating the discussion
    const pollEnabled = req.body.pollEnabled === "1";
    let parsedPollOptions = [];
    let parsedOptionImages = [];
    if (pollEnabled) {
      let rawOptions = req.body.pollOptions;
      if (!Array.isArray(rawOptions)) rawOptions = rawOptions ? [rawOptions] : [];
      let rawImages = req.body.pollOptionImages;
      if (!Array.isArray(rawImages)) rawImages = rawImages ? [rawImages] : [];

      // Blank options are dropped together with their image, so each image
      // stays with the option it was posted beside.
      const optionPairs = rawOptions
        .map((o, i) => ({ label: (o || "").trim(), image: (rawImages[i] || "").trim() }))
        .filter((pair) => pair.label);
      parsedPollOptions = optionPairs.map((pair) => pair.label);
      parsedOptionImages = optionPairs.map(({ image: u }) =>
        (u.startsWith("http://") || u.startsWith("https://")) ? u : null
      );

      const pollErrors = validatePollInput({
        question: req.body.pollQuestion,
        options: parsedPollOptions,
        expiresAt: req.body.pollExpiresAt || null,
      });

      if (pollErrors.length) {
        setBannerCookie("danger", pollErrors[0], res);
        return res.redirect(`/forums/category/${category.slug}/new`);
      }
    }

    // Time poll (scheduling / availability). Mutually exclusive with the choice poll.
    const timePollEnabled = req.body.timePollEnabled === "1" && !pollEnabled;
    let timePollInput = null;
    if (timePollEnabled) {
      let candidateInstants = [];
      if (req.body.timePollCandidates) {
        try { candidateInstants = JSON.parse(req.body.timePollCandidates); } catch { candidateInstants = []; }
      }
      timePollInput = {
        question: req.body.timePollQuestion,
        mode: req.body.timePollMode === "candidates" ? "candidates" : "grid",
        rangeStartDate: req.body.timePollFrom || null,
        rangeEndDate: req.body.timePollTo || null,
        dayStartMinute: req.body.timePollStart || null,
        dayEndMinute: req.body.timePollEnd || null,
        slotMinutes: Number.parseInt(req.body.timePollGran, 10) || 30,
        organizerTimeZone: (req.body.timePollTz || "").trim(),
        candidateInstants,
        allowMaybe: req.body.timePollAllowMaybe === "1",
        showRespondents: req.body.timePollShowRespondents === "1",
        expiresAt: req.body.timePollExpiresAt || null,
      };
      const tpErrors = validateTimePollInput(timePollInput);
      if (tpErrors.length) {
        setBannerCookie("danger", tpErrors[0], res);
        return res.redirect(`/forums/category/${category.slug}/new`);
      }
    }

    // Draft now, publish now, or schedule for later. Scheduling is gated.
    const publishState = resolvePublishState({
      mode: req.body.publishMode,
      publishAt: req.body.publishAt,
      canSchedule: userCanSchedule(req),
    });
    if (!publishState.ok) {
      setBannerCookie("danger", publishState.error, res);
      return res.redirect(`/forums/category/${category.slug}/new`);
    }

    try {
      const discussion = await createDiscussion({
        categoryId: category.categoryId,
        userId,
        title,
        content,
        status: publishState.status,
        publishAt: publishState.publishAt,
      });

      if (pollEnabled) {
        try {
          await createPoll(discussion.discussionId, userId, {
            question: (req.body.pollQuestion || "").trim(),
            options: parsedPollOptions,
            imageUrls: parsedOptionImages,
            allowMultiple: req.body.pollAllowMultiple === "1",
            allowVoteChange: req.body.pollAllowVoteChange === "1",
            showVoters: req.body.pollShowVoters === "1",
            expiresAt: req.body.pollExpiresAt || null,
          });
        } catch (pollErr) {
          console.error("[FORUMS] Failed to create poll, discussion created without one", pollErr);
        }
      }

      if (timePollEnabled && timePollInput) {
        try {
          await createTimePoll(discussion.discussionId, userId, timePollInput);
        } catch (tpErr) {
          console.error("[FORUMS] Failed to create time poll, discussion created without one", tpErr);
        }
      }

      // Only announce threads that are actually live. A draft or a scheduled
      // post is not public yet, so logging it would be noise (and a leak).
      if (publishState.status === "published") {
        const baseUrl = getSiteBaseUrl(req);
        const username = req.session?.user?.username || "Unknown";
        const uuid = req.session?.user?.uuid;
        const contentSnippet = stripHtmlAndTruncate(content);
        sendForumLog(config, {
          action: "create",
          title: "New Discussion Created",
          description: `**${title}**`,
          url: baseUrl ? `${baseUrl}/forums/discussion/${discussion.discussionId}/${discussion.slug}` : undefined,
          avatarUrl: uuid ? `https://crafthead.net/helm/${uuid}` : undefined,
          fields: [
            ["Author", username],
            ["Category", category.name],
            ["Content", contentSnippet || "—", false],
          ],
        });
      }

      const createdMessage =
        publishState.status === "draft"
          ? "Draft saved. Only you can see it until you publish it."
          : publishState.status === "scheduled"
            ? "Scheduled. It will publish automatically at the time you set."
            : "Discussion created successfully.";
      setBannerCookie("success", createdMessage, res);

      return res.redirect(
        `/forums/discussion/${discussion.discussionId}/${discussion.slug}`
      );
    } catch (error) {
      console.error("[FORUMS] Failed to create discussion", error);
      setBannerCookie(
        "danger",
        "We were unable to create your discussion. Please try again.",
        res
      );
      return res.redirect(`/forums/category/${category.slug}`);
    }
  });

  const discussionViewHandler = async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    try {
      const discussionId = Number.parseInt(req.params.discussionId, 10);
      const result = await getDiscussionWithCategory(discussionId);

      if (!result) {
        await renderForumsView(
          app,
          res,
          req,
          "session/notFound",
          {
            pageTitle: `404 Not Found`,
          },
          config,
          features
        );
        return;
      }

      const { discussion, category } = result;

      if (!userCanViewCategory(category, req)) {
        // Supporter boards get an explanation and a way in; everything else
        // still 404s. See renderCategoryLocked.
        await renderCategoryLocked(app, res, req, category, config, features, {
          title: discussion.title,
          subject: "discussion",
        });
        return;
      }

      // A draft or scheduled thread is not public: only its author and
      // moderators can open it (to preview, edit, or publish). To everyone
      // else it simply does not exist.
      const viewerId = getCurrentUserId(req);
      const isOwnThread = viewerId != null && viewerId === discussion.createdBy;
      const canModerateThread = userCanModerate(req);
      if (discussion.status !== "published" && !isOwnThread && !canModerateThread) {
        await renderForumsView(app, res, req, "session/notFound", { pageTitle: `404 Not Found` }, config, features);
        return;
      }

      if (req.params.slug && req.params.slug !== discussion.slug) {
        res.redirect(
          `/forums/discussion/${discussion.discussionId}/${discussion.slug}`
        );
        return;
      }

      // Count this as a view, once per session per discussion, so a refresh or
      // the author re-reading their own thread does not inflate the number.
      // Draft/scheduled threads are not public, so previewing one is not a view.
      // Best-effort: a counter write must never stop the thread from loading.
      try {
        const seen = Array.isArray(req.session?.viewedDiscussions)
          ? req.session.viewedDiscussions
          : [];
        if (discussion.status === "published" && !seen.includes(discussion.discussionId)) {
          await incrementDiscussionViews(discussion.discussionId);
          discussion.viewCount = (discussion.viewCount || 0) + 1;
          if (req.session) {
            // Keep the most recent ids only, so the session row cannot grow
            // without bound for someone who reads a lot of threads.
            req.session.viewedDiscussions = [...seen, discussion.discussionId].slice(-250);
          }
        }
      } catch (viewError) {
        console.error("[FORUMS] Failed to record discussion view", viewError);
      }

      const permissions = getUserPermissions(req);
      const canModerate = userCanModerate(req);

      const [categoryTree, posts, allCategories] = await Promise.all([
        getCategoriesForUser(permissions),
        getDiscussionPosts(discussionId),
        canModerate ? getAllCategoriesForAdmin() : Promise.resolve({ flat: [] }),
      ]);

      // postPermission gates starting new discussions only — any signed-in
      // user who can view the category may reply to an existing one.
      const canReply =
        discussion.status === "published" &&
        !discussion.isLocked &&
        !discussion.isArchived &&
        (isLoggedIn(req) || canModerate);

      const viewerUserId = req.session?.user?.userId || null;
      const poll = await getPollByDiscussionId(discussionId, viewerUserId).catch((err) => {
        console.error("[FORUMS] Failed to load poll", err);
        return null;
      });
      const timePoll = await getTimePollByDiscussionId(discussionId, viewerUserId).catch((err) => {
        console.error("[FORUMS] Failed to load time poll", err);
        return null;
      });

      let isMuted = false;
      if (viewerUserId) {
        try {
          isMuted = await isDiscussionMuted(discussionId, viewerUserId);
          if (req.notifications?.unreadCount && (await markForumNotificationsRead(viewerUserId, discussionId))) {
            req.notifications = await getNotificationSummary(viewerUserId, 5);
          }
        } catch (notificationError) {
          console.error("[FORUMS] Failed to load notification state", notificationError);
        }
      }

      // Reactions, and the Discord post this discussion is bridged to (if any).
      try {
        const reactionMap = await getReactionSummaries(posts.map((p) => p.postId), viewerUserId);
        posts.forEach((p) => {
          p.reactions = reactionMap.get(p.postId) || [];
        });
      } catch (reactionError) {
        console.error("[FORUMS] Failed to load reactions", reactionError);
        posts.forEach((p) => {
          p.reactions = [];
        });
      }
      let discordPostUrl = null;
      if (features.discord?.forumBridge && discussion.discordThreadId) {
        const bridge = await getBridgeByCategoryId(discussion.categoryId).catch(() => null);
        if (bridge) discordPostUrl = `https://discord.com/channels/${bridge.guildId}/${discussion.discordThreadId}`;
      }
      const canReact =
        isLoggedIn(req) && discussion.status === "published" && !discussion.isArchived;

      // Posts saved before auto-linking existed still hold bare URLs.
      posts.forEach((p) => {
        if (typeof p.content === "string") p.content = linkifyHtml(p.content);
      });
      try {
        const users = await findMentionedUsers([...new Set(posts.flatMap((p) => extractMentions(p.content)))]);
        if (users.size) posts.forEach((p) => { p.content = linkMentions(p.content, users); });
      } catch (mentionError) {
        console.error("[FORUMS] Failed to link mentions", mentionError);
      }

      await renderForumsView(
        app,
        res,
        req,
        "modules/forums/discussion",
        {
          pageTitle: `${discussion.title}`,
          categories: categoryTree.tree,
          activeCategory: category,
          category,
          discussion,
          posts,
          poll,
          timePoll,
          moment,
          canReply,
          canModerate,
          canSticky: userCanSticky(req),
          canLock: userCanLock(req),
          canArchive: userCanArchive(req),
          currentUserId: viewerUserId,
          canDeleteAnyPost: userCanDeleteAnyPost(req),
          moveCategories: allCategories.flat,
          canPublishDiscussion: isOwnThread || canModerateThread,
          canReact,
          isMuted,
          reactionPalette: WEB_REACTION_PALETTE,
          discordPostUrl,
        },
        config,
        features
      );
    } catch (error) {
      console.error("[FORUMS] GET /forums/discussion error:", error);
      if (!res.sent) throw error;
    }
    return;
  };

  app.get("/forums/discussion/:discussionId", discussionViewHandler);
  app.get("/forums/discussion/:discussionId/:slug", discussionViewHandler);

  const discussionReplyHandler = async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    if (await hasActiveWebBan(getCurrentUserId(req))) {
      setBannerCookie("danger", "You are currently banned and cannot post replies.", res);
      return res.redirect("/forums");
    }

    const discussionId = Number.parseInt(req.params.discussionId, 10);
    const result = await getDiscussionWithCategory(discussionId);

    if (!result) {
      setBannerCookie("danger", "Discussion not found.", res);
      return res.redirect("/forums");
    }

    const { discussion, category } = result;

    if (!userCanViewCategory(category, req)) {
      setBannerCookie("danger", "You cannot reply to this discussion.", res);
      return res.redirect("/forums");
    }

    if (discussion.status !== "published") {
      setBannerCookie("warning", "This discussion is not published yet.", res);
      return res.redirect(
        `/forums/discussion/${discussion.discussionId}/${discussion.slug}`
      );
    }

    if (discussion.isLocked && !userCanModerate(req)) {
      setBannerCookie("warning", "This discussion is locked.", res);
      return res.redirect(
        `/forums/discussion/${discussion.discussionId}/${discussion.slug}`
      );
    }

    if (discussion.isArchived && !userCanModerate(req)) {
      setBannerCookie(
        "warning",
        "This discussion has been archived.",
        res
      );
      return res.redirect(
        `/forums/discussion/${discussion.discussionId}/${discussion.slug}`
      );
    }

    const userId = getCurrentUserId(req);

    if (!userId) {
      setBannerCookie(
        "warning",
        "You need to be signed in to reply.",
        res
      );
      return res.redirect(`/login`);
    }

    // postPermission gates starting new discussions only — signed-in users
    // (checked above) who can view this category may reply.

    const content = req.body.content || "";
    if (!userCanModerate(req) && !allowUserAction(req, res, "forumReply", `/forums/discussion/${discussion.discussionId}/${discussion.slug}`)) return;

    if (isContentEmpty(content)) {
      setBannerCookie(
        "danger",
        "Reply content cannot be empty.",
        res
      );
      return res.redirect(
        `/forums/discussion/${discussion.discussionId}/${discussion.slug}`
      );
    }

    let replyToPostId = Number.parseInt(req.body.replyToPostId, 10) || null;
    if (replyToPostId) {
      const replyTarget = await getPostById(replyToPostId);
      if (!replyTarget || replyTarget.discussionId !== discussionId) {
        setBannerCookie("danger", "The post you are replying to could not be found.", res);
        return res.redirect(
          `/forums/discussion/${discussion.discussionId}/${discussion.slug}`
        );
      }
    }

    let createdPostId = null;
    try {
      createdPostId = await createReply({
        discussionId,
        userId,
        content,
        replyToPostId,
      });

      const baseUrl = getSiteBaseUrl(req);
      const username = req.session?.user?.username || "Unknown";
      const uuid = req.session?.user?.uuid;
      const contentSnippet = stripHtmlAndTruncate(content);
      sendForumLog(config, {
        action: "reply",
        title: "New Reply Posted",
        description: `Reply to **${discussion.title || `Discussion #${discussionId}`}**`,
        url: baseUrl ? `${baseUrl}/forums/discussion/${discussion.discussionId}/${discussion.slug}` : undefined,
        avatarUrl: uuid ? `https://crafthead.net/helm/${uuid}` : undefined,
        fields: [
          ["Author", username],
          ["Category", category?.name || "Unknown"],
          ["Content", contentSnippet || "—", false],
        ],
      });

      setBannerCookie("success", "Reply posted.", res);
    } catch (error) {
      console.error("[FORUMS] Failed to create reply", error);
      setBannerCookie(
        "danger",
        "We were unable to post your reply. Please try again.",
        res
      );
    }

    return res.redirect(
      `/forums/discussion/${discussion.discussionId}/${discussion.slug}${createdPostId ? `#post-${createdPostId}` : ""}`
    );
  };

  app.post("/forums/discussion/:discussionId/reply", discussionReplyHandler);

  // Turn reply notifications for one discussion off or back on.
  app.post("/forums/discussion/:discussionId/mute", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }
    const userId = getCurrentUserId(req);
    if (!userId) {
      return res.redirect("/login");
    }

    const discussionId = Number.parseInt(req.params.discussionId, 10);
    const result = await getDiscussionWithCategory(discussionId);
    if (!result || !userCanViewCategory(result.category, req) || discussionHiddenFromUser(result.discussion, req)) {
      setBannerCookie("danger", "Discussion not found.", res);
      return res.redirect("/forums");
    }

    const muted = req.body?.muted === "1";
    try {
      await setDiscussionMuted(discussionId, userId, muted);
      setBannerCookie(
        "success",
        muted
          ? "Muted. You will not be notified about replies here."
          : "Unmuted. You will be notified about replies if you post here.",
        res
      );
    } catch (error) {
      console.error("[FORUMS] Failed to change mute", error);
      setBannerCookie("danger", "We could not change your notifications. Please try again.", res);
    }
    return res.redirect(`/forums/discussion/${discussionId}/${result.discussion.slug}`);
  });

  // Toggle a reaction on a post (JSON). Website reactions sync to Discord when
  // the discussion is bridged.
  app.post("/forums/post/:postId/react", async function (req, res) {
    if (!features.forums) return res.status(404).send({ success: false, message: "Forums are disabled." });

    const userId = getCurrentUserId(req);
    if (!userId) return res.status(401).send({ success: false, message: "Sign in to react." });
    if (await hasActiveWebBan(userId)) {
      return res.status(403).send({ success: false, message: "You can't react while banned." });
    }

    const postId = Number.parseInt(req.params.postId, 10);
    const post = postId ? await getPostById(postId) : null;
    if (!post) return res.status(404).send({ success: false, message: "Post not found." });

    const result = await getDiscussionWithCategory(post.discussionId);
    if (!result || !userCanViewCategory(result.category, req)) {
      return res.status(404).send({ success: false, message: "Post not found." });
    }
    if (result.discussion.status !== "published" || result.discussion.isArchived) {
      return res.status(403).send({ success: false, message: "This discussion can't be reacted to." });
    }

    const parsed = parseEmojiKey(String(req.body?.emoji || ""));
    if (!parsed) return res.status(400).send({ success: false, message: "Unknown emoji." });
    if (!allowUserAction(req, res, "forumReact")) return;

    try {
      const existingKeys = await getPostEmojiKeys(postId);
      if (await hasReaction(postId, userId, parsed.key)) {
        const removed = await removeReaction(postId, userId, parsed.key, { onlySource: "web" });
        if (!removed) {
          return res.status(409).send({
            success: false,
            message: "You added this reaction in Discord. Remove it there.",
          });
        }
      } else {
        if (!isAllowedWebReaction(parsed.key, existingKeys)) {
          return res.status(400).send({ success: false, message: "That emoji isn't available here." });
        }
        await addReaction(postId, userId, parsed.key);
      }

      const summaries = await getReactionSummaries([postId], userId);
      return res.send({ success: true, reactions: summaries.get(postId) || [] });
    } catch (error) {
      console.error("[FORUMS] Failed to toggle reaction", error);
      return res.status(500).send({ success: false, message: "Couldn't save your reaction." });
    }
  });
  app.post(
    "/forums/discussion/:discussionId/:slug/reply",
    discussionReplyHandler
  );

  app.get("/forums/discussion/:discussionId/edit", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    try {
      const discussionId = Number.parseInt(req.params.discussionId, 10);
      const result = await getDiscussionWithCategory(discussionId);

      if (!result) {
        await renderForumsView(
          app,
          res,
          req,
          "session/notFound",
          {
            pageTitle: `404 Not Found`,
          },
          config,
          features
        );
        return;
      }

      const { discussion, category } = result;

      if (!userCanViewCategory(category, req)) {
        await renderForumsView(
          app,
          res,
          req,
          "session/notFound",
          {
            pageTitle: `404 Not Found`,
          },
          config,
          features
        );
        return;
      }

      const canModerate = userCanModerate(req);
      const editUserId = getCurrentUserId(req);
      const isAuthor = editUserId != null && editUserId === discussion.createdBy;

      if (!canModerate && !isAuthor) {
        await renderForumsView(
          app,
          res,
          req,
          "session/noPermission",
          {
            pageTitle: `Access Restricted`,
          },
          config,
          features
        );
        return;
      }

      const permissions = getUserPermissions(req);
      const [posts, categoryTree] = await Promise.all([
        getDiscussionPosts(discussionId),
        getCategoriesForUser(permissions),
      ]);
      const originalPost = posts.find((post) => post.isOriginal);
      const timePoll = await getTimePollByDiscussionId(discussionId, getCurrentUserId(req)).catch((err) => {
        console.error("[FORUMS] Failed to load time poll for edit", err);
        return null;
      });

      await renderForumsView(
        app,
        res,
        req,
        "modules/forums/editDiscussion",
        {
          pageTitle: `Edit Discussion`,
          categories: categoryTree.tree,
          activeCategory: category,
          category,
          discussion,
          originalPost,
          timePoll,
        },
        config,
        features
      );
    } catch (error) {
      console.error("[FORUMS] GET /forums/discussion/:id/edit error:", error);
      if (!res.sent) throw error;
    }
    return;
  });

  app.post("/forums/discussion/:discussionId/edit", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    if (await hasActiveWebBan(getCurrentUserId(req))) {
      setBannerCookie("danger", "You are currently banned and cannot edit discussions.", res);
      return res.redirect("/forums");
    }

    const discussionId = Number.parseInt(req.params.discussionId, 10);
    const result = await getDiscussionWithCategory(discussionId);

    if (!result) {
      setBannerCookie("danger", "Discussion not found.", res);
      return res.redirect("/forums");
    }

    const { discussion, category } = result;

    const canModerate = userCanModerate(req);
    const isAuthor = req.session?.user?.userId === discussion.createdBy;

    if (!canModerate && !isAuthor) {
      setBannerCookie(
        "danger",
        "You do not have permission to edit this discussion.",
        res
      );
      return res.redirect(
        `/forums/discussion/${discussion.discussionId}/${discussion.slug}`
      );
    }

    const title = (req.body.title || "").trim();
    const content = req.body.content || "";

    if (!title || isContentEmpty(content)) {
      setBannerCookie(
        "danger",
        "A title and body are required.",
        res
      );
      return res.redirect(
        `/forums/discussion/${discussion.discussionId}/${discussion.slug}`
      );
    }

    if (!canModerate && !allowUserAction(req, res, "forumEdit", `/forums/discussion/${discussion.discussionId}/${discussion.slug}`)) return;

    try {
      await updateDiscussion(discussionId, {
        title,
        content,
        editorUserId: getCurrentUserId(req),
      });

      // Editable time poll metadata (the slot grid itself is not editable here).
      if ("timePollQuestion" in req.body || "timePollAllowMaybe" in req.body || "timePollCloseAt" in req.body || "timePollSlotMinutes" in req.body) {
        try {
          const tp = await getTimePollByDiscussionId(discussionId, null);
          if (tp) {
            const fields = {
              allowMaybe: req.body.timePollAllowMaybe === "1",
              showRespondents: req.body.timePollShowRespondents === "1",
            };
            const q = (req.body.timePollQuestion || "").trim();
            if (q) fields.question = q;
            if ("timePollCloseAt" in req.body) {
              const v = (req.body.timePollCloseAt || "").trim();
              fields.expiresAt = v || null;
            }
            await updateTimePollMeta(tp.timePollId, fields);

            // Changing the slot size regenerates the grid and resets responses.
            const newSize = Number.parseInt(req.body.timePollSlotMinutes, 10);
            if (tp.mode === "grid" && [15, 30, 60].includes(newSize) && newSize !== tp.slotMinutes) {
              await changeTimePollSlotSize(tp.timePollId, newSize);
            }
          }
        } catch (tpErr) {
          console.error("[FORUMS] Failed to update time poll meta", tpErr);
        }
      }

      const baseUrl = getSiteBaseUrl(req);
      const username = req.session?.user?.username || "Unknown";
      const uuid = req.session?.user?.uuid;
      const contentSnippet = stripHtmlAndTruncate(content);
      sendForumLog(config, {
        action: "edit",
        title: "Discussion Edited",
        description: `**${title}**`,
        url: baseUrl ? `${baseUrl}/forums/discussion/${discussion.discussionId}/${discussion.slug}` : undefined,
        avatarUrl: uuid ? `https://crafthead.net/helm/${uuid}` : undefined,
        fields: [
          ["Edited By", username],
          ["Category", category?.name || "Unknown"],
          ["Content", contentSnippet || "—", false],
        ],
      });

      setBannerCookie("success", "Discussion updated.", res);
    } catch (error) {
      console.error("[FORUMS] Failed to update discussion", error);
      setBannerCookie(
        "danger",
        "We were unable to update the discussion.",
        res
      );
    }

    return res.redirect(
      `/forums/discussion/${discussion.discussionId}/${discussion.slug}`
    );
  });

  app.post("/forums/discussion/:discussionId/delete", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    if (await hasActiveWebBan(getCurrentUserId(req))) {
      setBannerCookie("danger", "You are currently banned and cannot delete discussions.", res);
      return res.redirect("/forums");
    }

    const discussionId = Number.parseInt(req.params.discussionId, 10);
    const result = await getDiscussionWithCategory(discussionId);

    if (!result) {
      setBannerCookie("danger", "Discussion not found.", res);
      return res.redirect("/forums");
    }

    const { discussion, category } = result;

    const canModerate = userCanModerate(req);
    const deleteUserId = getCurrentUserId(req);
    const isAuthor = deleteUserId != null && deleteUserId === discussion.createdBy;

    if (!canModerate && !isAuthor) {
      setBannerCookie(
        "danger",
        "You do not have permission to delete this discussion.",
        res
      );
      return res.redirect(
        `/forums/discussion/${discussion.discussionId}/${discussion.slug}`
      );
    }

    try {
      await deleteDiscussion(discussionId);

      const username = req.session?.user?.username || "Unknown";
      const uuid = req.session?.user?.uuid;
      sendForumLog(config, {
        action: "delete",
        title: "Discussion Deleted",
        description: `**${discussion.title || `Discussion #${discussionId}`}**`,
        avatarUrl: uuid ? `https://crafthead.net/helm/${uuid}` : undefined,
        fields: [
          ["Deleted By", username],
          ["Category", category?.name || "Unknown"],
        ],
      });

      setBannerCookie("success", "Discussion deleted.", res);
      return res.redirect(`/forums/category/${category.slug}`);
    } catch (error) {
      console.error("[FORUMS] Failed to delete discussion", error);
      setBannerCookie(
        "danger",
        "We were unable to delete the discussion.",
        res
      );
      return res.redirect(
        `/forums/discussion/${discussion.discussionId}/${discussion.slug}`
      );
    }
  });

  app.get("/forums/post/:postId/edit", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    try {
      const postId = Number.parseInt(req.params.postId, 10);
      const post = await getPostById(postId);

      if (!post) {
        await renderForumsView(
          app,
          res,
          req,
          "session/notFound",
          {
            pageTitle: `404 Not Found`,
          },
          config,
          features
        );
        return;
      }

      const result = await getDiscussionWithCategory(post.discussionId);

      if (!result || !userCanViewCategory(result.category, req)) {
        await renderForumsView(
          app,
          res,
          req,
          "session/notFound",
          {
            pageTitle: `404 Not Found`,
          },
          config,
          features
        );
        return;
      }

      if (post.isOriginal) {
        return res.redirect(
          `/forums/discussion/${post.discussionId}/edit`
        );
      }

      const canModerate = userCanModerate(req);
      const isAuthor = getCurrentUserId(req) === post.userId;

      if (!canModerate && !isAuthor) {
        await renderForumsView(
          app,
          res,
          req,
          "session/noPermission",
          {
            pageTitle: `Access Restricted`,
          },
          config,
          features
        );
        return;
      }

      const permissions = getUserPermissions(req);
      const categoryTree = await getCategoriesForUser(permissions);

      await renderForumsView(
        app,
        res,
        req,
        "modules/forums/editPost",
        {
          pageTitle: `Edit Reply`,
          categories: categoryTree.tree,
          activeCategory: result.category,
          category: result.category,
          discussion: result.discussion,
          post,
        },
        config,
        features
      );
    } catch (error) {
      console.error("[FORUMS] GET /forums/post/:postId/edit error:", error);
      if (!res.sent) throw error;
    }
    return;
  });

  app.post("/forums/post/:postId/edit", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    if (await hasActiveWebBan(getCurrentUserId(req))) {
      setBannerCookie("danger", "You are currently banned and cannot edit posts.", res);
      return res.redirect("/forums");
    }

    const postId = Number.parseInt(req.params.postId, 10);
    const post = await getPostById(postId);

    if (!post) {
      setBannerCookie("danger", "Post not found.", res);
      return res.redirect("/forums");
    }

    if (post.isOriginal) {
      return res.redirect(`/forums/discussion/${post.discussionId}/edit`);
    }

    const result = await getDiscussionWithCategory(post.discussionId);

    if (!result || !userCanViewCategory(result.category, req)) {
      setBannerCookie(
        "danger",
        "You do not have permission to edit this post.",
        res
      );
      return res.redirect("/forums");
    }

    const canModerate = userCanModerate(req);
    const isAuthor = getCurrentUserId(req) === post.userId;

    if (!canModerate && !isAuthor) {
      setBannerCookie(
        "danger",
        "You do not have permission to edit this post.",
        res
      );
      return res.redirect(
        `/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}`
      );
    }

    const content = req.body.content || "";
    if (isContentEmpty(content)) {
      setBannerCookie("danger", "Post content cannot be empty.", res);
      return res.redirect(
        `/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}`
      );
    }

    if (!canModerate && !allowUserAction(req, res, "forumEdit", `/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}`)) return;

    try {
      await updatePost(postId, {
        content,
        editorUserId: getCurrentUserId(req),
      });

      const baseUrl = getSiteBaseUrl(req);
      const username = req.session?.user?.username || "Unknown";
      const uuid = req.session?.user?.uuid;
      const contentSnippet = stripHtmlAndTruncate(content);
      sendForumLog(config, {
        action: "edit",
        title: "Reply Edited",
        description: `Reply in **${result.discussion.title || `Discussion #${result.discussion.discussionId}`}**`,
        url: baseUrl ? `${baseUrl}/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}#post-${postId}` : undefined,
        avatarUrl: uuid ? `https://crafthead.net/helm/${uuid}` : undefined,
        fields: [
          ["Edited By", username],
          ["Content", contentSnippet || "—", false],
        ],
      });

      setBannerCookie("success", "Post updated.", res);
    } catch (error) {
      console.error("[FORUMS] Failed to update post", error);
      setBannerCookie(
        "danger",
        "We were unable to update the post.",
        res
      );
    }

    return res.redirect(
      `/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}`
    );
  });

  app.post("/forums/post/:postId/delete", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    if (await hasActiveWebBan(getCurrentUserId(req))) {
      setBannerCookie("danger", "You are currently banned and cannot delete posts.", res);
      return res.redirect("/forums");
    }

    const postId = Number.parseInt(req.params.postId, 10);
    const post = await getPostById(postId);

    if (!post) {
      setBannerCookie("danger", "Post not found.", res);
      return res.redirect("/forums");
    }

    const result = await getDiscussionWithCategory(post.discussionId);

    if (!result || !userCanViewCategory(result.category, req)) {
      setBannerCookie(
        "danger",
        "You do not have permission to delete this post.",
        res
      );
      return res.redirect("/forums");
    }

    if (post.isOriginal) {
      setBannerCookie(
        "danger",
        "The first post in a discussion cannot be deleted individually.",
        res
      );
      return res.redirect(
        `/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}`
      );
    }

    const canModerate = userCanModerate(req);
    const isAuthor = getCurrentUserId(req) === post.userId;

    if (!canModerate && !isAuthor && !userCanDeleteAnyPost(req)) {
      setBannerCookie(
        "danger",
        "You do not have permission to delete this post.",
        res
      );
      return res.redirect(
        `/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}`
      );
    }

    try {
      await deletePost(postId);

      const username = req.session?.user?.username || "Unknown";
      const uuid = req.session?.user?.uuid;
      sendForumLog(config, {
        action: "delete",
        title: "Reply Deleted",
        description: `Reply removed from **${result.discussion.title || `Discussion #${result.discussion.discussionId}`}**`,
        avatarUrl: uuid ? `https://crafthead.net/helm/${uuid}` : undefined,
        fields: [
          ["Deleted By", username],
        ],
      });

      setBannerCookie("success", "Post deleted.", res);
    } catch (error) {
      console.error("[FORUMS] Failed to delete post", error);
      setBannerCookie(
        "danger",
        "We were unable to delete the post.",
        res
      );
    }

    return res.redirect(
      `/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}`
    );
  });

  app.post("/forums/post/:postId/report", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    if (!features.report) {
      res.status(404);
      return res.send({
        success: false,
        message: "Reporting is currently disabled.",
      });
    }

    if (!isLoggedIn(req)) {
      res.status(401);
      return res.send({
        success: false,
        message: "You must be logged in to report forum posts.",
      });
    }

    const postId = Number.parseInt(req.params.postId, 10);
    if (!Number.isFinite(postId) || postId <= 0) {
      res.status(400);
      return res.send({
        success: false,
        message: "Invalid post identifier.",
      });
    }

    const rawReason =
      typeof req.body?.reportReason === "string" ? req.body.reportReason : "";
    const reason = rawReason.trim();

    if (!reason) {
      res.status(400);
      return res.send({
        success: false,
        message: "Please provide a reason for your report.",
      });
    }

    const rawDetails =
      typeof req.body?.reportReasonEvidence === "string"
        ? req.body.reportReasonEvidence
        : "";
    const details = rawDetails.trim();

    if (!allowUserAction(req, res, "forumReport")) return;

    try {
      const post = await getPostById(postId);
      if (!post) {
        res.status(404);
        return res.send({
          success: false,
          message: "Post not found.",
        });
      }

      const info = await getDiscussionWithCategory(post.discussionId);
      if (!info || !info.discussion || !info.category) {
        res.status(404);
        return res.send({
          success: false,
          message: "Discussion not found.",
        });
      }

      if (!userCanViewCategory(info.category, req)) {
        res.status(403);
        return res.send({
          success: false,
          message: "You do not have permission to report this post.",
        });
      }

      const author = post.userId ? await userGetter.byUserId(post.userId) : null;
      if (!author || !author.username) {
        res.status(404);
        return res.send({
          success: false,
          message: "Unable to resolve the post author.",
        });
      }

      const truncatedReason = reason.length > 100 ? reason.slice(0, 100) : reason;
      const permalink = buildPostPermalink(req, info.discussion, post.postId);
      const evidenceParts = [];

      if (permalink) {
        evidenceParts.push(`Forum link: ${permalink}`);
      }

      if (details) {
        evidenceParts.push(details);
      }

      const reporterUsername = req.session?.user?.username;
      if (!reporterUsername) {
        res.status(401);
        return res.send({
          success: false,
          message: "You must be logged in to report forum posts.",
        });
      }

      const reportBody = {
        reporterUser: reporterUsername,
        reportedUser: author.username,
        reportReason: truncatedReason,
        reportReasonEvidence: evidenceParts.join("\n\n") || null,
        reportPlatform: "FORUM",
      };

      const apiResponse = await fetch(
        `${process.env.siteAddress}/api/report/create`,
        {
          method: "POST",
          headers: internalApiHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(reportBody),
        }
      );

      const data = await apiResponse.json().catch(() => null);

      if (!apiResponse.ok || !data?.success) {
        const message =
          data?.message ||
          "Unable to submit your report right now. Please try again later.";

        res.status(apiResponse.status >= 400 ? apiResponse.status : 500);
        return res.send({
          success: false,
          message,
        });
      }

      const uuid = req.session?.user?.uuid;
      sendForumLog(config, {
        action: "report",
        title: "Post Reported",
        description: `A post by **${author?.username || "Unknown"}** was reported`,
        avatarUrl: uuid ? `https://crafthead.net/helm/${uuid}` : undefined,
        fields: [
          ["Reported By", reporterUsername],
          ["Reason", truncatedReason, false],
        ],
      });

      return res.send({
        success: true,
        message:
          data.message || "Thanks for letting us know. Your report has been received.",
      });
    } catch (error) {
      console.error("Failed to submit forum report:", error);
      res.status(500);
      return res.send({
        success: false,
        message: "An unexpected error occurred while submitting your report.",
      });
    }
  });

  app.post("/forums/discussion/:discussionId/publish", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    if (await hasActiveWebBan(getCurrentUserId(req))) {
      setBannerCookie("danger", "You are currently banned and cannot publish discussions.", res);
      return res.redirect("/forums");
    }

    const discussionId = Number.parseInt(req.params.discussionId, 10);
    const result = await getDiscussionWithCategory(discussionId);

    if (!result) {
      setBannerCookie("danger", "Discussion not found.", res);
      return res.redirect("/forums");
    }

    const { discussion, category } = result;
    const userId = getCurrentUserId(req);
    const isAuthor = userId != null && userId === discussion.createdBy;

    if (!isAuthor && !userCanModerate(req)) {
      setBannerCookie("danger", "You do not have permission to publish this discussion.", res);
      return res.redirect("/forums");
    }

    if (discussion.status === "published") {
      setBannerCookie("info", "This discussion is already published.", res);
      return res.redirect(`/forums/discussion/${discussion.discussionId}/${discussion.slug}`);
    }

    try {
      await publishDiscussion(discussionId);

      // Now that it is live, announce it like any freshly posted discussion.
      const baseUrl = getSiteBaseUrl(req);
      const username = req.session?.user?.username || "Unknown";
      const uuid = req.session?.user?.uuid;
      sendForumLog(config, {
        action: "create",
        title: "New Discussion Created",
        description: `**${discussion.title}**`,
        url: baseUrl ? `${baseUrl}/forums/discussion/${discussion.discussionId}/${discussion.slug}` : undefined,
        avatarUrl: uuid ? `https://crafthead.net/helm/${uuid}` : undefined,
        fields: [
          ["Author", username],
          ["Category", category?.name || "Unknown"],
        ],
      });

      setBannerCookie("success", "Your discussion is now live.", res);
    } catch (error) {
      console.error("[FORUMS] Failed to publish discussion", error);
      setBannerCookie("danger", "We were unable to publish the discussion.", res);
    }

    return res.redirect(`/forums/discussion/${discussion.discussionId}/${discussion.slug}`);
  });

  app.post(
    "/forums/discussion/:discussionId/moderate",
    async function (req, res) {
      if (!(await ensureFeature(req, res))) {
        return;
      }

      const discussionId = Number.parseInt(req.params.discussionId, 10);
      const result = await getDiscussionWithCategory(discussionId);

      if (!result) {
        setBannerCookie("danger", "Discussion not found.", res);
        return res.redirect("/forums");
      }

      const action = (req.body.action || "").toLowerCase();

      // Check specific permissions based on action
      let hasPermission = false;
      let permissionMessage = "You do not have permission to perform this action.";

      if (action === "lock" || action === "unlock") {
        hasPermission = userCanLock(req);
        permissionMessage = "You do not have permission to lock or unlock discussions.";
      } else if (action === "sticky" || action === "unsticky") {
        hasPermission = userCanSticky(req);
        permissionMessage = "You do not have permission to pin or unpin discussions.";
      } else if (action === "archive" || action === "unarchive") {
        hasPermission = userCanArchive(req);
        permissionMessage = "You do not have permission to archive or unarchive discussions.";
      }

      if (!hasPermission) {
        setBannerCookie("danger", permissionMessage, res);
        return res.redirect(
          `/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}`
        );
      }

      const updates = {};
      if (action === "lock") updates.isLocked = true;
      if (action === "unlock") updates.isLocked = false;
      if (action === "sticky") updates.isSticky = true;
      if (action === "unsticky") updates.isSticky = false;
      if (action === "archive") updates.isArchived = true;
      if (action === "unarchive") updates.isArchived = false;

      if (!Object.keys(updates).length) {
        setBannerCookie(
          "warning",
          "Unknown moderation action.",
          res
        );
        return res.redirect(
          `/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}`
        );
      }

      try {
        await setDiscussionFlags(discussionId, updates);

        const actionLabels = {
          lock: "Discussion Locked",
          unlock: "Discussion Unlocked",
          sticky: "Discussion Pinned",
          unsticky: "Discussion Unpinned",
          archive: "Discussion Archived",
          unarchive: "Discussion Unarchived",
        };

        const baseUrl = getSiteBaseUrl(req);
        const username = req.session?.user?.username || "Unknown";
        const uuid = req.session?.user?.uuid;
        sendForumLog(config, {
          action,
          title: actionLabels[action] || `Discussion ${action}`,
          description: `**${result.discussion.title || `Discussion #${discussionId}`}**`,
          url: baseUrl ? `${baseUrl}/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}` : undefined,
          avatarUrl: uuid ? `https://crafthead.net/helm/${uuid}` : undefined,
          fields: [
            ["Action By", username],
          ],
        });

        setBannerCookie("success", "Discussion updated.", res);
      } catch (error) {
        console.error("[FORUMS] Failed to update discussion flags", error);
        setBannerCookie(
          "danger",
          "Unable to update the discussion state.",
          res
        );
      }

      return res.redirect(
        `/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}`
      );
    }
  );

  app.post("/forums/discussion/:discussionId/move", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    const discussionId = Number.parseInt(req.params.discussionId, 10);
    const result = await getDiscussionWithCategory(discussionId);

    if (!result) {
      await renderForumsView(app, res, req, "session/notFound", { pageTitle: `404 Not Found` }, config, features);
      return;
    }

    if (!userCanModerate(req)) {
      await renderForumsView(app, res, req, "session/noPermission", { pageTitle: `Access Restricted` }, config, features);
      return;
    }

    const newCategoryId = Number.parseInt(req.body.newCategoryId, 10);
    if (!newCategoryId || newCategoryId === result.discussion.categoryId) {
      setBannerCookie("warning", "Please select a different category.", res);
      return res.redirect(`/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}`);
    }

    try {
      await moveDiscussion(discussionId, newCategoryId);

      const baseUrl = getSiteBaseUrl(req);
      const username = req.session?.user?.username || "Unknown";
      const uuid = req.session?.user?.uuid;
      sendForumLog(config, {
        action: "move",
        title: "Discussion Moved",
        description: `**${result.discussion.title}** moved to a new category`,
        url: baseUrl ? `${baseUrl}/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}` : undefined,
        avatarUrl: uuid ? `https://crafthead.net/helm/${uuid}` : undefined,
        fields: [["Moved By", username]],
      });

      setBannerCookie("success", "Discussion moved to the new category.", res);
    } catch (error) {
      console.error("[FORUMS] Failed to move discussion", error);
      setBannerCookie("danger", "Unable to move the discussion.", res);
    }

    return res.redirect(`/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}`);
  });

  async function handlePollVote(req, res, isChange) {
    if (!(await ensureFeature(req, res))) return;

    if (!isLoggedIn(req)) {
      setBannerCookie("warning", "You must be logged in to vote.", res);
      return res.redirect("/login");
    }

    const userId = getCurrentUserId(req);
    const discussionId = Number.parseInt(req.params.discussionId, 10);
    const result = await getDiscussionWithCategory(discussionId);

    if (!result || !userCanViewCategory(result.category, req) || discussionHiddenFromUser(result.discussion, req)) {
      setBannerCookie("danger", "Discussion not found.", res);
      return res.redirect("/forums");
    }

    const redirectUrl = `/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}`;
    if (!allowUserAction(req, res, "forumVote", redirectUrl)) return;

    const poll = await getPollByDiscussionId(discussionId, userId).catch(() => null);
    if (!poll) {
      setBannerCookie("danger", "Poll not found.", res);
      return res.redirect(redirectUrl);
    }

    let rawOptionIds = req.body.optionId;
    if (!Array.isArray(rawOptionIds)) rawOptionIds = rawOptionIds ? [rawOptionIds] : [];
    const optionIds = rawOptionIds
      .map((id) => Number.parseInt(id, 10))
      .filter((id) => Number.isFinite(id) && id > 0);

    if (!optionIds.length) {
      setBannerCookie("danger", "Please select at least one option.", res);
      return res.redirect(redirectUrl);
    }

    try {
      if (isChange) {
        await changeVote(poll.pollId, userId, optionIds);
        setBannerCookie("success", "Your vote has been updated.", res);
      } else {
        await castVote(poll.pollId, userId, optionIds);
        setBannerCookie("success", "Your vote has been recorded.", res);
      }
    } catch (error) {
      setBannerCookie("danger", error.message || "Failed to record your vote.", res);
    }

    return res.redirect(redirectUrl);
  }

  app.post("/forums/discussion/:discussionId/poll/vote", (req, res) =>
    handlePollVote(req, res, false)
  );
  app.post("/forums/discussion/:discussionId/poll/vote/change", (req, res) =>
    handlePollVote(req, res, true)
  );

  app.post("/forums/discussion/:discussionId/timepoll/respond", async function (req, res) {
    if (!(await ensureFeature(req, res))) return;
    if (!isLoggedIn(req)) {
      setBannerCookie("warning", "You must be logged in to respond.", res);
      return res.redirect("/login");
    }
    const userId = getCurrentUserId(req);
    const discussionId = Number.parseInt(req.params.discussionId, 10);
    const result = await getDiscussionWithCategory(discussionId);
    if (!result || !userCanViewCategory(result.category, req) || discussionHiddenFromUser(result.discussion, req)) {
      setBannerCookie("danger", "Discussion not found.", res);
      return res.redirect("/forums");
    }
    const redirectUrl = `/forums/discussion/${result.discussion.discussionId}/${result.discussion.slug}`;
    if (!allowUserAction(req, res, "forumVote", redirectUrl)) return;
    const timePoll = await getTimePollByDiscussionId(discussionId, userId).catch(() => null);
    if (!timePoll) {
      setBannerCookie("danger", "Poll not found.", res);
      return res.redirect(redirectUrl);
    }
    let marks = [];
    try { marks = JSON.parse(req.body.marks || "[]"); } catch { marks = []; }
    const zone = (req.body.respondentTimeZone || "").trim();
    try {
      await submitAvailability(timePoll.timePollId, userId, zone, marks);
      setBannerCookie("success", "Your availability has been saved.", res);
    } catch (error) {
      setBannerCookie("danger", error.message || "Failed to save your availability.", res);
    }
    return res.redirect(redirectUrl);
  });

  app.get("/forums/post/:postId/revisions", async function (req, res) {
    if (!(await ensureFeature(req, res))) {
      return;
    }

    try {
      const postId = Number.parseInt(req.params.postId, 10);
      const post = await getPostById(postId);

      if (!post) {
        await renderForumsView(
          app,
          res,
          req,
          "session/notFound",
          {
            pageTitle: `404 Not Found`,
          },
          config,
          features
        );
        return;
      }

      const result = await getDiscussionWithCategory(post.discussionId);

      if (!result || !userCanViewCategory(result.category, req)) {
        await renderForumsView(
          app,
          res,
          req,
          "session/notFound",
          {
            pageTitle: `404 Not Found`,
          },
          config,
          features
        );
        return;
      }

      if (!userCanModerate(req)) {
        await renderForumsView(
          app,
          res,
          req,
          "session/noPermission",
          {
            pageTitle: `Access Restricted`,
          },
          config,
          features
        );
        return;
      }

      const revisions = await getPostRevisions(postId);

      const permissions = getUserPermissions(req);
      const categoryTree = await getCategoriesForUser(permissions);

      await renderForumsView(
        app,
        res,
        req,
        "modules/forums/revisions",
        {
          pageTitle: `Post Revisions`,
          categories: categoryTree.tree,
          activeCategory: result.category,
          category: result.category,
          discussion: result.discussion,
          post,
          revisions,
          moment,
        },
        config,
        features
      );
    } catch (error) {
      console.error("[FORUMS] GET /forums/post/:postId/revisions error:", error);
      if (!res.sent) throw error;
    }
    return;
  });
}
