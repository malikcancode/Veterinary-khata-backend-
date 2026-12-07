/**
 * Vercel entry: every request (see the rewrite in vercel.json) runs the
 * Express app. The database connects lazily on the first request.
 */
import { createApp } from "../src/app.js";

export default createApp();
