import { Router } from "@elements/app";
import payroll from "./pages/payroll";

/**
 * Payroll's pages. The app mounts it at the path it passed to configure:
 *
 *   app.route("/payroll/*", payroll.router);
 *
 * @server
 */
export const router: Router = new Router();

router.route("/", payroll);
