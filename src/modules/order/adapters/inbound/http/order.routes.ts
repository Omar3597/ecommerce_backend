import { Router, type ErrorRequestHandler } from "express";
import { paymentRouter } from "@/modules/payment";
import { orderLimiter, userLimiter } from "@/middlewares/rateLimit";
import AppError from "@/shared/errors/appError";
import { OrderError } from "@/modules/order/core/domain/order.errors";
import { ORDER_ERROR_STATUS } from "./order.contract";
import type { OrderController } from "./order.controller";

/** Turns an OrderError into an AppError for the global error handler. */
const translateOrderErrors: ErrorRequestHandler = (err, _req, _res, next) => {
  if (err instanceof OrderError) {
    return next(new AppError(ORDER_ERROR_STATUS[err.code], err.message));
  }
  next(err);
};

export function createOrderRouter(controller: OrderController): Router {
  const router = Router();

  router
    .route("/")
    .get(userLimiter, controller.getAllOrders)
    .post(orderLimiter, controller.createOrderFromCart);

  router.route("/:orderId").get(userLimiter, controller.getOrderById);

  router.use("/:orderId/payment", paymentRouter);

  router.use(translateOrderErrors);

  return router;
}
