// TODO: These proxies authenticate an HTTP round trip from this app back to
// itself, which is why the app has to hold an API credential at all. The
// long-term fix is to call the underlying controller function directly
// in-process and drop the self-call entirely; until then this route depends on
// the `zander-web-internal` client in INTERNAL_API_KEY.
import { postAPIRequest } from "../common.js";

export default function reportRedirectRoute(app, config, lang, features) {
  const baseEndpoint = "/redirect/report";

  app.post(baseEndpoint + "/create", async function (req, res) {
    if (!req.session?.user?.username) {
      return res.redirect(`${process.env.siteAddress}/login`);
    }
    req.body = req.body || {};
    req.body.reporterUser = req.session.user.username;
    // This is the website's form. Left to the browser, any other platform
    // skipped the check that the reported player exists.
    req.body.reportPlatform = "WEB";

    await postAPIRequest(
      `${process.env.siteAddress}/api/report/create`,
      req.body,
      `${process.env.siteAddress}/report`,
      res
    );

    if (!res.sent) {
      return res.redirect(`${process.env.siteAddress}/`);
    }
    return res;
  });
}
