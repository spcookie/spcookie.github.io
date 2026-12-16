import pages from "../lib/stats-pages.json" with { type: "json" };
import { makeHandler } from "../lib/stats-server.js";

export default makeHandler({ pages });
